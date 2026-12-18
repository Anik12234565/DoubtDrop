# DoubtDrop — Classroom Doubt Exchange

A static student/teacher web app suitable for GitHub Pages. Students can choose many images or import a ZIP, select any thumbnail, crop it, submit all prepared questions, and review confirmed submissions in a session-only history. Teachers receive a live queue and can open a full-window interactive Picture-in-Picture viewer.

## Two connection directions

### Teacher creates the classroom
1. Teacher opens `teacher.html` and shares the generated student link or classroom ID. The link carries its peer ID in a URL fragment (`#teacher=...`), not the query string.
2. Students open the link, choose images or import a ZIP, optionally crop any images, and submit the batch.
3. Teacher receives questions in a live queue and can open the floating viewer.

### Student invites the teacher
1. Student opens `student.html` and generates a student invitation link.
2. Student sends the link to the teacher.
3. Teacher opens the invitation; their teacher board connects to that student's browser. The peer ID is in the URL fragment (`#student=...`), not the query string, so it is not sent as part of the GitHub Pages HTTP page request.

Both relevant browser pages must stay open during the live session. Closing the original messaging/meeting app after the recipient has opened the DoubtDrop link does not end DoubtDrop's separate browser connection.

## Student image workflow

- Multiple image files can be chosen together, or imported from a ZIP archive.
- Every selected image appears in a thumbnail grid. Select any thumbnail to edit it; drag over the image and apply the crop. Other images remain in the batch.
- Submit all remaining images as one batch. The student sees the images confirmed by the teacher under **Submitted this session**.
- The sent history is only held in the active page's memory. It is not written to local storage, IndexedDB, Cache Storage or an application database. It disappears when the session ends or the page is closed.
- ZIP archives are extracted in the student's browser; the ZIP itself is not transmitted.

Prototype limits: ZIP up to 25 MB, 50 images per student session, 15 MB per image, 120 MB total student image data in the active session, up to 100 images in the teacher queue and 200 MB queued/in-flight image data, and 60 MB total extracted ZIP image data. ZIP64 and password-protected archives are not supported. Common JPEG, PNG, WebP, GIF, BMP, AVIF and HEIC/HEIF extensions are recognized; actual decoding depends on browser support.

## Connection lifecycle and cleanup

- Both sides display live connection state. A remote close event changes the status to disconnected. A heartbeat detects a dead or stalled data channel and closes it after a timeout; signalling reconnection is attempted. If a student joined a teacher's classroom link, or a teacher opened a student's invitation link, the known peer ID is retried automatically with backoff while the page remains open.
- A disconnected student keeps their unsent drafts and confirmed sent history in the current page so they can review/retry. Automatic attempts stop when the signalling service reports that the invited peer ID is no longer available (typically because the other page ended); the user can rejoin using a fresh/open invitation. When that student's connection closes, the teacher removes that connection's received images from the teacher queue and revokes their object URLs.
- **Disconnect** closes the student's live data connection and stops automatic retry, but leaves the student's current-page drafts and sent history available for manual reconnection/review.
- **End & clear** on the student page destroys its peer and clears drafts/history. **End & clear** on the teacher page sends a clear notice to connected students, waits briefly for confirmation, then destroys the peer, closes connections, stops timers, revokes object URLs and clears the teacher queue.
- Local cleanup also runs on page navigation/close (`pagehide` and `beforeunload`). If a browser or operating system process is forcibly killed, JavaScript cleanup handlers and remote clear notices are not guaranteed to run; the other side detects a closed/stalled channel through PeerJS or the heartbeat timeout. The browser reclaims page memory when its process is destroyed. This is not a forensic secure-erasure guarantee for RAM, swap, crash dumps or OS-managed artifacts.
- No service worker, background worker, local file write, persistent browser storage, analytics, or image upload endpoint is included. Closing either browser page ends its local session; browser-managed memory is reclaimed, and the app revokes its object URLs and stops its timers and peer connection when page lifecycle events are delivered.

## Privacy boundary — important

DoubtDrop does **not** write submitted image bytes to GitHub Pages or to an application database. ZIP extraction and image preparation are local. To deliver a question, however, the selected image bytes must leave the student's device and reach the teacher's device; that is the purpose of submission. WebRTC data channels are encrypted in transit by the browser, but this does not make the recipient unable to save or screenshot an image. The teacher's optional **Copy image** action explicitly writes the selected image to the operating-system clipboard; DoubtDrop cannot reliably erase an OS clipboard or clipboard history after the copy.

Connection setup currently uses the public PeerJS signalling service at `0.peerjs.com`. Invitation peer IDs are placed in URL fragments (`#teacher=...` or `#student=...`), not query strings, so the browser does not send the ID as part of the GitHub Pages HTTP request. The PeerJS client is configured with `no-referrer` for signalling requests. The signalling service necessarily receives connection-related metadata (for example peer IDs and network connection details). Anyone holding an invitation link can attempt to connect, so share links privately. The app explicitly overrides PeerJS options to use STUN only, and the bundled PeerJS default ICE configuration has also been patched to remove its built-in TURN server entries. Thus image bytes are not sent through a third-party TURN relay. Direct WebRTC connectivity may fail on restrictive networks; in that situation the app reports the interruption rather than relaying or uploading the image elsewhere. The STUN provider and PeerJS signalling service can still observe connection metadata such as network addresses and ICE candidates. Therefore it is inaccurate to promise that absolutely no information leaves the device: signalling metadata leaves during connection setup, and submitted image data leaves to the intended peer.

For a deployment that must avoid third-party signalling and STUN metadata, operate your own PeerServer and STUN service and update `PEER_OPTIONS` in both JavaScript files. Removing STUN entirely limits reliable use to networks where host candidates can connect (typically the same LAN). GitHub Pages alone cannot host those services because it only serves static files.

## Teacher viewer

- Click **Open floating viewer** once. Browsers do not permit a page to force-open Document Picture-in-Picture without a user gesture.
- The question image fills the PiP window and automatically fits without distortion. Previous and next controls sit at the bottom corners; zoom minus and plus are centred. Mouse-wheel zoom and left/right keyboard navigation are also available. The image is resized to fit the available viewer area without stretching its aspect ratio.
- Current desktop Chromium browsers are the intended environment. Browser support varies; if Document PiP is unavailable, use the normal teacher page viewer.

## Deploy on GitHub Pages

1. Upload the complete `doubtdrop/` folder to your GitHub repository (or place its contents at the repository root).
2. Enable GitHub Pages in **Settings → Pages**, selecting the branch and folder you uploaded.
3. Open `https://YOUR-USER.github.io/YOUR-REPO/doubtdrop/` (or the repository root URL if the app files are at the root).
4. Use the HTTPS URL for both teacher and student pages.

## Files

- `index.html`: role selection and privacy summary
- `teacher.html` / `teacher.js`: teacher room, student-invite receiver, queue, connection lifecycle, viewer and PiP
- `student.html` / `student.js`: student join/host modes, image grid, crop editor, ZIP import, batch transfer and session-only sent history
- `classroom.css`, `teacher.css`, `student.css`, `pip.css`: styling
- `vendor/peerjs.min.js`: bundled PeerJS 1.5.4 browser client; its default ICE configuration was patched to remove TURN server entries
- `vendor/PEERJS-LICENSE.txt`: PeerJS MIT licence and modification note


### Teacher startup correction (v4)

The teacher script reads the optional student invitation from both the query string and the URL fragment. The `launchParam` helper is defined in `teacher.js` before startup, so the teacher page can initialize correctly in both modes: creating a new classroom, or opening a student's invitation link. Earlier packages omitted this helper from `teacher.js`, causing a `ReferenceError` before PeerJS initialization; replace the deployed app files with this package rather than copying only one script. The teacher page loads `teacher.js?v=4` to avoid reusing a stale cached script after deployment.

### Connection ID generation troubleshooting
The app now asks PeerJS to allocate peer IDs through its ID endpoint, rather than requesting a client-chosen ID. Both teacher and student pages show a 15-second connection-service timeout and a Retry connection button if ID allocation fails. This requires access to `0.peerjs.com` over HTTPS/WebSocket; browser extensions, VPNs, school firewalls or network filters can block it.
