(()=>{
'use strict';
const $=id=>document.getElementById(id);
const PEER_OPTIONS={host:'0.peerjs.com',port:443,path:'/',secure:true,key:'peerjs',referrerPolicy:'no-referrer',config:{iceServers:[{urls:'stun:stun.l.google.com:19302'}],sdpSemantics:'unified-plan'}};
const MAX_IMAGE_BYTES=15*1024*1024,MAX_QUEUE_IMAGES=100,MAX_QUEUE_BYTES=200*1024*1024;
const state={peer:null,id:null,items:[],index:-1,connections:new Map(),pip:null,zoom:1,ended:false,heartbeatTimers:new Map(),objectUrls:new Set(),reconnectTimer:null,studentRetryTimer:null,studentRetryDelay:3000,studentTarget:null,queuedBytes:0,inFlightBytes:0,everConnected:false,ending:false,pendingEndAcks:new Set(),endTimer:null};
const status=(s,kind='')=>{$('status').textContent=s;$('status').dataset.state=kind;};
// Read both query parameters and invitation values stored in the URL fragment.
const launchParam=name=>{const u=new URL(location.href);return u.searchParams.get(name)||new URLSearchParams(u.hash.slice(1)).get(name);};
const rand=()=> 'dd-'+[...crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,'0')).join('');
const fmt=n=>n<1024*1024?Math.round(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
const send=(c,o)=>{if(c?.open)c.send(JSON.stringify(o));};
function ownUrl(blob){const u=URL.createObjectURL(blob);state.objectUrls.add(u);return u;}
function revokeUrl(u){if(u&&state.objectUrls.has(u)){URL.revokeObjectURL(u);state.objectUrls.delete(u);}}
function updateStatus(){if(state.ended)return;const active=[...state.connections.values()].filter(x=>x.open).length;if(active)status(`${active} student connection${active===1?'':'s'} active`,'connected');else if(state.studentTarget)status('Student disconnected · ask them to reopen their invitation link','offline');else if(state.everConnected)status('Student disconnected · their live questions were cleared','offline');else status('Classroom ready · waiting for students','ready');}
function attach(c){
  if(state.ended){c.close();return;}
  const rx={meta:null,chunks:[],got:0,lastPong:Date.now(),timer:null};state.connections.set(c,{open:false,rx});
  c.on('open',()=>{if(state.ended){c.close();return;}const entry=state.connections.get(c);if(!entry)return;entry.open=true;state.everConnected=true;if(state.studentRetryTimer){clearTimeout(state.studentRetryTimer);state.studentRetryTimer=null;}state.studentRetryDelay=3000;rx.lastPong=Date.now();send(c,{t:'hello',v:3});rx.timer=setInterval(()=>{if(!c.open)return;if(Date.now()-rx.lastPong>18000){status('A student connection timed out','offline');c.close();return;}send(c,{t:'ping',at:Date.now()});},5000);state.heartbeatTimers.set(c,rx.timer);updateStatus();});
  c.on('data',d=>{
    if(state.ended)return;
    if(typeof d==='string'){
      let m;try{m=JSON.parse(d)}catch{return;}
      if(m.t==='ping'){send(c,{t:'pong',at:m.at});return;}
      if(m.t==='pong'){rx.lastPong=Date.now();return;}
      if(m.t==='hello'){updateStatus();return;}
      if(m.t==='session-ended'){state.pendingEndAcks.delete(c);if(state.ending&&!state.pendingEndAcks.size){if(state.endTimer)clearTimeout(state.endTimer);endSession(false);}return;}
      if(m.t==='file-start'){
        if(rx.meta){state.inFlightBytes=Math.max(0,state.inFlightBytes-rx.meta.size);rx.meta=null;rx.chunks=[];rx.got=0;}
        const n=Number(m.size)||0;if(!m.id||n<1||n>MAX_IMAGE_BYTES){send(c,{t:'error',message:'Image is invalid or exceeds 15 MB'});rx.meta=null;rx.chunks=[];rx.got=0;return;}if(state.items.length>=MAX_QUEUE_IMAGES||state.queuedBytes+state.inFlightBytes+n>MAX_QUEUE_BYTES){send(c,{t:'error',message:'Teacher queue is full · ask the teacher to clear old questions'});rx.meta=null;rx.chunks=[];rx.got=0;return;}
        state.inFlightBytes+=n;rx.meta={id:String(m.id),name:String(m.name||'Question').slice(0,160),student:String(m.student||'Student').slice(0,80),size:n,mime:/^image\/(jpeg|png|webp|gif|bmp|avif|heic|heif)$/.test(m.mime)?m.mime:'image/jpeg'};rx.chunks=[];rx.got=0;return;
      }
      if(m.t==='file-end'&&rx.meta){
        if(m.id!==rx.meta.id||rx.got!==rx.meta.size){state.inFlightBytes=Math.max(0,state.inFlightBytes-rx.meta.size);send(c,{t:'error',message:'Image transfer was incomplete'});rx.meta=null;rx.chunks=[];rx.got=0;return;}
        const meta=rx.meta,blob=new Blob(rx.chunks,{type:meta.mime});state.inFlightBytes=Math.max(0,state.inFlightBytes-meta.size);rx.meta=null;rx.chunks=[];rx.got=0;
        if(blob.size!==meta.size){send(c,{t:'error',message:'Image size verification failed'});return;}
        addItem({blob,name:meta.name,student:meta.student,time:new Date(),connection:c});send(c,{t:'received',id:meta.id});return;
      }
      return;
    }
    if(d instanceof ArrayBuffer||ArrayBuffer.isView(d)){
      if(!rx.meta)return;const chunk=d instanceof ArrayBuffer?d:d.buffer.slice(d.byteOffset,d.byteOffset+d.byteLength);rx.got+=chunk.byteLength;
      if(rx.got>rx.meta.size){state.inFlightBytes-=rx.meta.size;send(c,{t:'error',message:'Received data exceeded declared image size'});rx.meta=null;rx.chunks=[];rx.got=0;return;}rx.chunks.push(chunk);
    }
  });
  c.on('close',()=>{const entry=state.connections.get(c);if(entry){entry.open=false;if(entry.rx?.meta)state.inFlightBytes=Math.max(0,state.inFlightBytes-entry.rx.meta.size);if(entry.rx?.timer)clearInterval(entry.rx.timer);state.heartbeatTimers.delete(c);state.connections.delete(c);}removeItemsForConnection(c);updateStatus();if(state.studentTarget&&!state.ended&&!state.ending)scheduleStudentReconnect();});
  c.on('error',()=>{if(!state.ended){status('A student connection reported an error · closing it','offline');try{c.close();}catch{}}});
}

function removeItemsForConnection(c){
  const selected=state.items[state.index];
  const keep=[];
  for(const item of state.items){if(item.connection===c)revokeUrl(item.url);else keep.push(item);}
  if(keep.length===state.items.length)return;
  state.items=keep;state.queuedBytes=keep.reduce((n,item)=>n+item.blob.size,0);
  if(!keep.length){state.index=-1;state.zoom=1;$('stage').replaceChildren();$('questionTitle').textContent='No question selected';$('position').textContent='—';['prev','next','zoomIn','zoomOut','fit','copyImage','pip'].forEach(id=>$(id).disabled=true);}
  else if(selected&&keep.includes(selected))select(keep.indexOf(selected));
  else select(Math.min(Math.max(0,state.index),keep.length-1));
  renderQueue();if(state.pip)renderPip();
}
function addItem(item){item.url=ownUrl(item.blob);state.queuedBytes+=item.blob.size;state.items.push(item);renderQueue();select(state.items.length-1);if(state.pip)renderPip();}
function renderQueue(){
  $('count').textContent=state.items.length;$('items').replaceChildren();
  if(!state.items.length){const p=document.createElement('p');p.className='empty';p.textContent='Waiting for students to submit questions…';$('items').append(p);return;}
  state.items.forEach((it,i)=>{const b=document.createElement('button');b.className='qitem'+(i===state.index?' active':'');b.type='button';const im=document.createElement('img');im.src=it.url;im.alt='Question thumbnail';const d=document.createElement('div');const name=document.createElement('b');name.textContent=it.student;const sub=document.createElement('small');sub.textContent=`Question ${i+1} · ${it.name}`;d.append(name,sub);b.append(im,d);b.onclick=()=>select(i);$('items').append(b);});
}
function select(i){if(!state.items.length)return;state.index=Math.max(0,Math.min(state.items.length-1,i));state.zoom=1;const it=state.items[state.index];$('questionTitle').textContent=it.student+' · '+it.name;$('stage').replaceChildren();const im=new Image();im.src=it.url;im.alt='Submitted question';im.draggable=false;$('stage').append(im);$('position').textContent=`${state.index+1} / ${state.items.length}`;['prev','next','zoomIn','zoomOut','fit','copyImage','pip'].forEach(id=>$(id).disabled=false);$('prev').disabled=state.index===0;$('next').disabled=state.index===state.items.length-1;renderQueue();if(state.pip)renderPip();}
function zoom(n){if(state.index<0)return;state.zoom=Math.max(.5,Math.min(4,state.zoom*n));const im=$('stage').querySelector('img');if(im)im.style.transform=`scale(${state.zoom})`;if(state.pip)renderPip();}
async function copyCurrent(){if(state.index<0)throw Error('No question selected');if(!navigator.clipboard?.write)throw Error('Image clipboard copying is unavailable here');const source=state.items[state.index].blob;let png=source;if(source.type!=='image/png'){const bmp=await createImageBitmap(source);const c=document.createElement('canvas');c.width=bmp.width;c.height=bmp.height;c.getContext('2d').drawImage(bmp,0,0);png=await new Promise(r=>c.toBlob(r,'image/png'));bmp.close?.();}return navigator.clipboard.write([new ClipboardItem({'image/png':png})]);}
function openPip(){
  if(!('documentPictureInPicture'in window)){alert('Interactive Picture-in-Picture is not available in this browser. Use current desktop Chrome or Edge.');return;}
  if(state.pip){state.pip.focus?.();return;}
  window.documentPictureInPicture.requestWindow({width:900,height:620,preferInitialWindowPlacement:true}).then(w=>{
    state.pip=w;w.document.title='DoubtDrop · Question viewer';const link=w.document.createElement('link');link.rel='stylesheet';link.href=new URL('pip.css',location.href).href;w.document.head.append(link);
    const root=w.document.createElement('main');root.id='pipRoot';root.innerHTML='<div class="imageArea" id="imageArea"><span class="empty">Waiting for a question…</span></div><div class="pipCounter" id="pCount">—</div><nav class="pipControls" aria-label="Question controls"><button id="pPrev" class="pipNav" aria-label="Previous question">‹</button><div class="pipZoom"><button id="pMinus" aria-label="Zoom out">−</button><button id="pPlus" aria-label="Zoom in">＋</button></div><button id="pNext" class="pipNav" aria-label="Next question">›</button></nav>';
    w.document.body.append(root);const q=id=>w.document.getElementById(id);q('pPrev').onclick=()=>select(state.index-1);q('pNext').onclick=()=>select(state.index+1);q('pMinus').onclick=()=>zoom(.84);q('pPlus').onclick=()=>zoom(1.19);
    w.addEventListener('keydown',e=>{if(e.key==='ArrowLeft')select(state.index-1);if(e.key==='ArrowRight')select(state.index+1);if(e.key==='+'||e.key==='=')zoom(1.15);if(e.key==='-')zoom(.87);});
    q('imageArea').addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY<0?1.1:.9);},{passive:false});
    w.addEventListener('pagehide',()=>{state.pip=null;});renderPip();
  }).catch(e=>{console.error(e);alert('Could not open the floating viewer: '+e.message);});
}
function renderPip(){const w=state.pip;if(!w||w.closed)return;const area=w.document.getElementById('imageArea');if(!area)return;area.replaceChildren();const counter=w.document.getElementById('pCount');if(state.index<0){counter.textContent='Waiting for questions';area.innerHTML='<span class="empty">The selected question will appear here</span>';w.document.getElementById('pPrev').disabled=true;w.document.getElementById('pNext').disabled=true;w.document.getElementById('pMinus').disabled=true;w.document.getElementById('pPlus').disabled=true;return;}const it=state.items[state.index];counter.textContent=`${state.index+1} / ${state.items.length}`;const im=w.document.createElement('img');im.src=it.url;im.alt='Question';im.draggable=false;im.style.transform=`scale(${state.zoom})`;area.append(im);w.document.getElementById('pPrev').disabled=state.index===0;w.document.getElementById('pNext').disabled=state.index===state.items.length-1;w.document.getElementById('pMinus').disabled=false;w.document.getElementById('pPlus').disabled=false;}
function scheduleStudentReconnect(){
  if(state.ended||state.ending||!state.studentTarget||state.studentRetryTimer)return;
  const wait=state.studentRetryDelay;state.studentRetryDelay=Math.min(30000,Math.round(state.studentRetryDelay*1.8));
  status(`Student room disconnected · retrying in ${Math.round(wait/1000)}s…`,'reconnecting');
  state.studentRetryTimer=setTimeout(()=>{state.studentRetryTimer=null;if(state.ended||state.ending||!state.studentTarget)return;const pending=[...state.connections.keys()].some(c=>c.peer===state.studentTarget);if(pending)return;if(!state.peer?.open){return;}connectStudentRoom();},wait);
}
function connectStudentRoom(){
  if(state.ended||state.ending||!state.studentTarget||!state.peer?.open)return;
  const existing=[...state.connections.keys()].some(c=>c.peer===state.studentTarget);
  if(existing)return;
  status('Connecting to student room…','reconnecting');
  const c=state.peer.connect(state.studentTarget,{reliable:true,serialization:'raw'});attach(c);
}
function makePeer(){return new Promise((resolve,reject)=>{
  if(state.peer){try{state.peer.destroy();}catch{}state.peer=null;}
  state.studentTarget=launchParam('student');
  if(state.studentTarget&&!/^[a-z0-9-]{6,100}$/i.test(state.studentTarget)){status('Invalid student invitation link','offline');$('teacherId').textContent='Invalid invitation';reject(Error('Invalid student ID'));return;}
  status('Contacting the connection service…','reconnecting');$('teacherId').textContent='Generating…';$('studentLink').value='';$('copyId').disabled=true;$('copyLink').disabled=true;$('retryPeer').hidden=true;
  // Let PeerJS allocate the ID through its ID endpoint instead of requesting a client-chosen ID.
  const p=new Peer(PEER_OPTIONS);state.peer=p;let opened=false,settled=false;
  const timer=setTimeout(()=>fail('The connection service did not respond within 15 seconds. Check your internet connection, VPN, firewall or content blocker, then retry.'),15000);
  function fail(message){if(settled)return;settled=true;clearTimeout(timer);if(state.peer===p)state.peer=null;try{p.destroy();}catch{}$('teacherId').textContent='Not connected';$('studentLink').value='';$('copyId').disabled=true;$('copyLink').disabled=true;$('retryPeer').hidden=false;status(message,'offline');reject(Error(message));}
  p.on('open',id=>{if(settled||state.ended)return;opened=true;settled=true;clearTimeout(timer);$('pip').disabled=false;if(state.studentTarget){state.id=state.studentTarget;$('idLabel').textContent='STUDENT ROOM ID';$('linkLabel').textContent='CONNECTION';$('teacherId').textContent=state.studentTarget;$('studentLink').value='Connecting to the student room…';connectStudentRoom();}else{state.id=id;$('teacherId').textContent=id;const u=new URL('student.html',location.href);u.hash=new URLSearchParams({teacher:id}).toString();$('studentLink').value=u.href;$('copyId').disabled=false;$('copyLink').disabled=false;status('Classroom ready · waiting for students','ready');}resolve();});
  p.on('connection',c=>{if(state.ended||state.ending){c.close();return;}attach(c);});
  p.on('error',e=>{if(state.ended)return;const detail=(e.type||'connection error')+(e.message?': '+e.message:'');if(!opened){fail('Could not create classroom ('+detail+'). Check internet access and retry.');return;}if(e.type==='peer-unavailable'&&state.studentTarget){if(state.studentRetryTimer)clearTimeout(state.studentRetryTimer);state.studentRetryTimer=null;state.studentTarget=null;status('Student page is offline or closed · ask them to reopen and send a fresh invitation','offline');return;}status('Connection issue · '+detail,'offline');});
  p.on('disconnected',()=>{if(state.ended)return;if(!opened){fail('The connection service disconnected before a classroom ID was created. Please retry.');return;}status('Signalling interrupted · reconnecting…','reconnecting');if(state.reconnectTimer)clearTimeout(state.reconnectTimer);state.reconnectTimer=setTimeout(()=>{if(!state.ended&&!p.destroyed&&!p.open){try{p.reconnect();}catch{}}},1500);});
  p.on('close',()=>{if(!state.ended){if(!opened)fail('The connection service closed before creating a classroom. Please retry.');else status('Connection service closed · reload to restart','offline');}});
});}
$('copyId').onclick=()=>navigator.clipboard.writeText(state.id||'').then(()=>status('Classroom ID copied','ready')).catch(()=>status('Copy unavailable · select the ID and copy','offline'));
$('copyLink').onclick=()=>navigator.clipboard.writeText($('studentLink').value).then(()=>status('Student link copied','ready')).catch(()=>status('Copy unavailable · select the link and copy','offline'));
$('prev').onclick=()=>select(state.index-1);$('next').onclick=()=>select(state.index+1);$('zoomIn').onclick=()=>zoom(1.18);$('zoomOut').onclick=()=>zoom(.85);$('fit').onclick=()=>{state.zoom=1;const im=$('stage').querySelector('img');if(im)im.style.transform='scale(1)';if(state.pip)renderPip();};$('copyImage').onclick=()=>copyCurrent().then(()=>status('Image copied · paste into your teaching software','ready')).catch(e=>status(e.message,'offline'));$('pip').onclick=openPip;
$('clear').onclick=()=>{state.items.forEach(x=>revokeUrl(x.url));state.items=[];state.queuedBytes=0;state.index=-1;state.zoom=1;renderQueue();$('stage').innerHTML='<p class="empty">New questions will appear here.</p>';$('questionTitle').textContent='No question selected';$('position').textContent='—';['prev','next','zoomIn','zoomOut','fit','copyImage','pip'].forEach(id=>$(id).disabled=true);if(state.pip)renderPip();status('Question queue cleared · connections remain active','ready');};
$('stage').addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();zoom(e.deltaY<0?1.1:.9);}},{passive:false});
function endSession(notifyRemote=false){if(state.ended)return;if(notifyRemote&&!state.ending){state.ending=true;$('endSession').disabled=true;state.pendingEndAcks=new Set([...state.connections.keys()].filter(c=>c.open));for(const c of state.pendingEndAcks)send(c,{t:'session-end'});status('Sending clear notice to connected students…','reconnecting');state.endTimer=setTimeout(()=>endSession(false),1800);if(!state.pendingEndAcks.size){state.endTimer=setTimeout(()=>endSession(false),350);}return;}state.ending=false;if(state.endTimer)clearTimeout(state.endTimer);if(state.studentRetryTimer)clearTimeout(state.studentRetryTimer);state.studentRetryTimer=null;state.pendingEndAcks.clear();state.ended=true;if(state.reconnectTimer)clearTimeout(state.reconnectTimer);for(const [c,t] of state.heartbeatTimers){clearInterval(t);try{c.close();}catch{}}state.heartbeatTimers.clear();for(const c of state.connections.keys()){try{c.close();}catch{}}state.connections.clear();try{state.peer?.destroy();}catch{}state.peer=null;state.items=[];state.queuedBytes=0;state.inFlightBytes=0;state.index=-1;for(const u of [...state.objectUrls])revokeUrl(u);if(state.pip){try{state.pip.close();}catch{}state.pip=null;}$('items').replaceChildren();$('stage').replaceChildren();$('teacherId').textContent='Session ended';$('studentLink').value='';state.id=null;state.studentTarget=null;$('count').textContent='0';$('questionTitle').textContent='Session ended';$('position').textContent='—';$('pip').disabled=true;$('endSession').disabled=true;['prev','next','zoomIn','zoomOut','fit','copyImage','clear','copyId','copyLink'].forEach(id=>$(id).disabled=true);status('Session ended · received images cleared from this page','offline');}
$('retryPeer').onclick=()=>makePeer().catch(()=>{});$('endSession').onclick=()=>endSession(true);window.addEventListener('pagehide',()=>endSession(false),{once:true});window.addEventListener('beforeunload',()=>endSession(false),{once:true});
const q=launchParam('student');if(q){$('teacherId').textContent='Connecting to student room…';}
makePeer().catch(()=>{});
})();
