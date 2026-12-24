// The link to this browser: the "YCFP Bookmarks Mover" extension (v1.5.0+)
// answers bookmark requests (tag ycfpBmx) and carries messages to and from a
// background YouTube tab where the userscript runs (tag ycfpWork). Without the
// extension (a phone, another browser) every request fails after its timeout.

let seq = 0;
function request(tag, msg, timeoutMs) {
  return new Promise((resolve, reject) => {
    const reqId = `site${++seq}-${Date.now()}`;
    const done = () => { clearTimeout(timer); removeEventListener('message', onMsg); };
    const onMsg = (ev) => {
      const d = ev.data;
      if (ev.source !== window || !d || d[tag] !== 'result' || d.reqId !== reqId) return;
      done();
      if (d.ok) resolve(d); else reject(new Error(d.error || 'extension error'));
    };
    const timer = setTimeout(() => { done(); reject(new Error('The YCFP Bookmarks Mover extension did not answer.')); }, timeoutMs);
    addEventListener('message', onMsg);
    postMessage({ ...msg, reqId }, location.origin);
  });
}
export const bookmarks = (op, args = {}, timeoutMs = 30000) => request('ycfpBmx', { ...args, ycfpBmx: op }, timeoutMs);
export const work = (op, args = {}, timeoutMs = 30000) => request('ycfpWork', { ...args, ycfpWork: op }, timeoutMs);

// Is the extension here (and new enough to know the website)? Asked once.
let present = null;
export function extensionHere() {
  if (!present) present = work('ping', {}, 2500).then(() => true, () => false);
  return present;
}

// Messages from the YouTube tab, and { op: 'bookmarks' } when bookmarks change.
export function onLink(fn) {
  addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source === window && d && d.ycfpWork === 'event' && d.msg) fn(d.msg);
  });
}
