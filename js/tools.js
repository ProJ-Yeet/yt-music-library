// 🧰 Tools: the userscript's collecting and clean-up tools, run from here.
//
// They need your YouTube session, so they run in a background YouTube tab.
// The userscript sends its dialog over as plain data and this module draws it
// with the site's own look; clicks and typing go back the same way. Only the
// tags and attributes listed below are ever created.
import { work, extensionHere, onLink } from './link.js?v=31';

const COLLECTING = new Set(['newsongs', 'batch', 'channels']);
// [id, label, what it does]; `list` = works on one playlist.
const GROUPS = [
  ['Collect', [
    ['newsongs', '🆕 New songs', 'New uploads from the channels in your Done / Final bookmarks, into New batch for review'],
    ['batch', '📥 Pull batch', 'Everything by the next channels in your Done bookmarks, then moves them to Final'],
    ['channels', '⊞ Collect channels', 'Everything by the channels you name'],
  ]],
  ['Clean up', [
    ['dedupe', '🧹 Dedupe playlists', 'Duplicates across any of your YouTube playlists, also ones outside the library'],
    ['unavailable', '⊘ Unavailable', 'Take deleted, private and blocked videos out of playlists'],
    ['dead', '🪦 Dead videos', 'Videos YouTube deleted that still sit in your playlists'],
    ['history', '📜 History', 'Everything removed or moved, with undo'],
  ]],
  ['One playlist', [
    ['copy', '⧉ Copy playlist', 'Copy it into another playlist', 'list'],
    ['links', '🔗 Add / remove links', 'Paste video links to add to it or remove from it', 'list'],
    ['shorts', '✂ Remove Shorts', 'Shorts and videos under a minute', 'list'],
    ['rmchannel', '🚫 Remove a channel', 'Every video by one channel', 'list'],
  ]],
  ['Bookmarks', [
    ['plbookmark', '📌 Bookmark channels', 'Bookmark every channel found in the playlists you pick'],
    ['bmdupes', '🔖 Bookmark dupes', 'The same channel bookmarked twice in different forms'],
    ['bmsort', '🔤 Sort bookmarks', 'A–Z inside a folder'],
    ['binge', '📺 Binge → Watch later', 'Bookmarked videos into Watch later'],
  ]],
  ['Library', [
    ['sync', '⟳ Sync with YouTube now', 'File the songs you rated here and take deleted ones off YouTube'],
    ['library', '🗂 Library', 'Status, import playlists, check everything for dead songs'],
    ['settings', '⚙ Collector settings', 'Excluded playlists, matching, Shorts, live streams'],
  ]],
];

const TAGS = new Set(['div', 'span', 'button', 'input', 'select', 'option', 'optgroup', 'textarea', 'label', 'a', 'b', 'strong', 'h3', 'img', 'p']);
const ATTRS = new Set(['class', 'title', 'type', 'name', 'placeholder', 'min', 'max', 'step', 'rows', 'alt', 'label', 'value', 'disabled', 'aria-label']);
const FIELD = /^(INPUT|SELECT|TEXTAREA)$/;
const isBox = (el) => el.type === 'checkbox' || el.type === 'radio';

// Draws the userscript's dialog in `root` and reports what you do to `send`.
export class Mirror {
  constructor(root, send) {
    this.root = root;
    this.send = send;
    this.reset();
    root.addEventListener('click', (e) => this.onClick(e));
    for (const type of ['input', 'change']) root.addEventListener(type, (e) => this.onField(e, type));
  }

  reset() {
    this.g = 0;
    this.n = 0; // your clicks and edits so far
    this.nodes = new Map(); // r → element
    this.ids = new WeakMap();
    this.edited = new Map(); // r → n of your last change to that field
    this.root.replaceChildren();
  }

  dialog(m) {
    this.reset();
    this.g = m.g;
    const props = [];
    // The dialog element itself becomes a plain box: this page has its own.
    this.root.append(this.build({ ...m.tree, t: 'div' }, props));
    this.fields(props, 0);
  }

  patch(m) {
    if (m.g !== this.g) return;
    const focus = document.activeElement;
    const props = [];
    for (const op of m.ops) {
      const el = this.nodes.get(op.r);
      if (!el) continue;
      if (op.a) this.attrs(el, op.a);
      if (op.p) props.push([op.r, op.p]);
      if (op.del) for (const r of op.del) { const c = this.nodes.get(r); if (c) c.remove(); }
      if (op.add || op.k) {
        const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        const kids = (op.add || op.k).map((k) => this.build(k, props));
        if (op.add) el.append(...kids); else el.replaceChildren(...kids);
        if (atEnd && el.classList.contains('ycfp-log')) el.scrollTop = el.scrollHeight;
      }
    }
    this.fields(props, m.n);
    // Moving the field you are typing in drops the focus.
    if (focus && focus !== document.activeElement && this.root.contains(focus)) focus.focus();
  }

  // Values last, so a list has its options first. A value older than your own
  // latest change to that field is skipped.
  fields(props, n) {
    for (const [r, p] of props) {
      const el = this.nodes.get(r);
      if (!el || (this.edited.get(r) || 0) > n) continue;
      if ('checked' in p) el.checked = p.checked;
      else if (el.value !== p.value) el.value = p.value;
    }
  }

  build(node, props) {
    if (typeof node === 'string') return document.createTextNode(node);
    let el = this.nodes.get(node.r);
    if (!node.t) return el || document.createTextNode(''); // one we have already
    if (!el) {
      el = document.createElement(TAGS.has(node.t) ? node.t : 'span');
      this.nodes.set(node.r, el);
      this.ids.set(el, node.r);
    }
    this.attrs(el, node.a || {});
    el.replaceChildren(...(node.k || []).map((k) => this.build(k, props)));
    if (node.p) props.push([node.r, node.p]);
    return el;
  }

  attrs(el, a) {
    for (const k of ATTRS) {
      // A field's value is set as a property; as an attribute it is only an option's.
      if (k === 'value' && el.tagName !== 'OPTION') continue;
      if (k in a) { if (el.getAttribute(k) !== a[k]) el.setAttribute(k, a[k]); } else el.removeAttribute(k);
    }
    el.style.cssText = a.style || '';
    if (el.tagName === 'A') {
      if (/^https:\/\//.test(a.href || '')) { el.href = a.href; el.target = '_blank'; el.rel = 'noopener noreferrer'; } else el.removeAttribute('href');
    }
    if (el.tagName === 'IMG' && /^https:\/\/i\.ytimg\.com\//.test(a.src || '')) el.src = a.src;
  }

  onClick(e) {
    const el = e.target.closest('button, input, select, textarea, a[href], label');
    if (el && this.root.contains(el)) {
      if (el.tagName === 'LABEL' || el.tagName === 'A') return; // the browser does the right thing itself
      if (el.tagName === 'BUTTON') this.report(el, { type: 'click', shift: e.shiftKey });
      else if (isBox(el)) this.report(el, { type: 'click', shift: e.shiftKey, checked: el.checked });
      return;
    }
    if (e.target !== this.root && this.ids.has(e.target)) this.report(e.target, { type: 'click', shift: e.shiftKey });
  }

  onField(e, type) {
    const el = e.target;
    if (!FIELD.test(el.tagName) || isBox(el) || el.type === 'file') return;
    this.report(el, { type, value: el.value });
  }

  report(el, what) {
    const r = this.ids.get(el);
    if (!r) return;
    this.n++;
    if (FIELD.test(el.tagName)) this.edited.set(r, this.n);
    this.send({ op: 'event', g: this.g, r, n: this.n, ...what });
  }
}

export function initTools({ $, h, toast, playlists, stagedIds, openDuplicates, play }) {
  let here = false; // the extension answers
  let gotHello = null;
  let running = null; // the tool on show
  let before = new Set(); // the songs waiting for review when it started
  let collected = false; // a collecting tool has finished
  const toTab = (msg, open = false) => work('send', { msg, open }, open ? 40000 : 10000);
  const mirror = new Mirror($('toolBody'), (msg) => toTab(msg).then(
    (r) => { if (!r.delivered) lost(); }, (e) => toast(e.message)));
  const label = (id) => { for (const [, tools] of GROUPS) for (const t of tools) if (t[0] === id) return t[1]; return 'A tool'; };

  function status(text) { $('toolStatus').textContent = text; $('toolStatus').hidden = !text; }
  function lost() {
    running = null;
    paint();
    status('The YouTube tab was closed, so this tool has stopped. Start it again from 🧰 Tools.');
  }
  function paint() {
    $('toolsBtn').classList.toggle('busy', !!running);
    $('toolsBtn').title = running ? `${label(running)} is open: click to show it` : 'Collect new songs, pull batches, clean up, tidy bookmarks';
  }

  // Open (or find) the YouTube tab and wait until the script in it is ready.
  async function connect() {
    const until = Date.now() + 45000;
    while (Date.now() < until) {
      const answer = new Promise((res) => { gotHello = res; });
      await toTab({ op: 'hello' }, true);
      const hello = await Promise.race([answer, new Promise((res) => setTimeout(res, 1500))]);
      if (!hello || !hello.ready) continue;
      if (!hello.signedIn) throw new Error('You are not signed in to YouTube in this browser. Sign in there, then try again.');
      return hello;
    }
    throw new Error('The YouTube tab opened, but the YouTube Channel Playlist Collector script did not answer. Check that Tampermonkey runs it (version 3.68.0 or newer).');
  }

  async function run(tool, args = {}) {
    if (!here) { openMenu(); return; }
    if ($('toolsDlg').open) $('toolsDlg').close();
    if (running && mirror.g) { toast(`${label(running)} is still open. Close it first.`); show(); return; }
    running = tool;
    before = new Set(stagedIds());
    collected = false;
    mirror.reset();
    $('toolNext').hidden = true;
    $('toolTitle').textContent = label(tool);
    status('Opening YouTube in a background tab…');
    show();
    paint();
    try {
      const hello = await connect();
      if (!hello.tools.includes(tool)) throw new Error('The userscript is too old for this tool. Reload the YouTube tab.');
      status('Starting…');
      const r = await toTab({ op: 'run', tool, args });
      if (!r.delivered) lost();
    } catch (e) {
      running = null;
      paint();
      status(e.message);
    }
  }
  function show() { if (!$('toolDlg').open) $('toolDlg').showModal(); }

  onLink((m) => {
    if (m.op === 'hello') { if (gotHello) gotHello(m); }
    else if (m.op === 'dialog') {
      status('');
      mirror.dialog(m);
      $('toolTitle').textContent = ''; // it brings its own
      if (!running) running = 'other'; // left open before this page was reloaded
      paint();
    } else if (m.op === 'patch') mirror.patch(m);
    else if (m.op === 'error') {
      if (!mirror.g) running = null;
      paint();
      status(m.error);
    } else if (m.op === 'closed') {
      // A tool can open the next one's dialog straight after its own closes.
      const g = mirror.g;
      setTimeout(() => {
        if (mirror.g !== g) return;
        mirror.reset();
        running = null;
        paint();
        if ($('toolDlg').open && $('toolNext').hidden) $('toolDlg').close();
      }, 700);
    } else if (m.op === 'done' && COLLECTING.has(m.tool)) {
      collected = true;
      refresh();
    }
  });
  // What was collected arrives with the library's next update.
  const fresh = () => stagedIds().filter((id) => !before.has(id));
  function refresh() {
    const n = collected ? fresh().length : 0;
    $('toolNext').hidden = !n;
    $('toolNextText').textContent = `${n.toLocaleString()} new song${n === 1 ? ' is' : 's are'} in New batch.`;
  }

  // Hiding (or Esc) leaves the tool running; its own × stops it.
  $('toolHide').addEventListener('click', () => $('toolDlg').close());
  $('toolDlg').addEventListener('close', () => {
    if (running) toast(`${label(running)} keeps running. 🧰 Tools brings it back.`);
  });
  $('toolShow').addEventListener('click', () => work('show').catch((e) => toast(e.message)));
  $('toolDupes').addEventListener('click', () => { $('toolDlg').close(); openDuplicates(true); });
  $('toolPlay').addEventListener('click', () => {
    $('toolDlg').close();
    play(fresh());
  });

  function openMenu() {
    const sel = $('toolList');
    const was = sel.value;
    sel.replaceChildren(h('option', { value: '' }, 'Pick a playlist…'),
      ...playlists().map((p) => h('option', { value: p.id }, p.name)));
    sel.value = was;
    $('toolsOff').hidden = here;
    $('toolGroups').replaceChildren(...GROUPS.map(([name, tools]) => h('section', {},
      h('h3', {}, name),
      name === 'One playlist' ? $('toolListRow') : null,
      h('div', { class: 'tool-grid' }, tools.map(([id, text, hint, list]) => h('button', {
        type: 'button', class: 'tool', disabled: !here,
        onclick: () => {
          const pid = list && ($('toolPaste').value.trim() || sel.value);
          if (list && !pid) { toast('Pick a playlist first, or paste its link.'); return; }
          run(id, list ? { list: pid } : {});
        },
      }, h('b', {}, text), h('small', {}, hint)))))));
    $('toolsDlg').showModal();
  }
  $('toolsBtn').addEventListener('click', () => { if (running) show(); else openMenu(); });

  extensionHere().then((ok) => {
    here = ok;
    // Reloaded while a tool was running: pick it up again (never opens a tab).
    if (ok) toTab({ op: 'hello' }).catch(() => {});
  });
  return { run, refresh };
}
