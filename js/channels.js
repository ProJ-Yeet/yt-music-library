// 📺 Channels: the music channels bookmarked in the browser, kept the same
// here and there.
//
// In the browser that has the bookmarks (with the extension) this page works
// on the bookmarks themselves: a change made here is a change to them, and a
// bookmark added, moved or removed in the browser shows here at once. A copy
// goes to the private/bookmarks document, which only the owner can read, so
// the list is there on a phone too. A change made there waits in that document
// (`ops`) and is carried out the next time this site is open in the browser
// with the bookmarks. The bookmarks always win: the copy is only ever written
// from them.
import { bookmarks, extensionHere, onLink } from './link.js?v=31';

export const ROOT = 'Bookmarks Bar/Music/Youtube';
export const INBOX = 'Done'; // Pull batch takes from here…
export const WATCHED = 'Done/Final'; // …and moves here, where New songs watches

// ---------------------------------------------------------------------------
// Pure parts (tested under Node)
// ---------------------------------------------------------------------------
const oneLine = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ');
const lower = (s) => String(s || '').toLowerCase();

// Items { title, url, folder } ↔ one string per folder, which keeps some
// 3,000 bookmarks well inside one document (1 MB, 40,000 index entries).
export function packItems(items) {
  const by = new Map();
  for (const it of items) {
    if (!by.has(it.folder)) by.set(it.folder, []);
    by.get(it.folder).push(`${oneLine(it.title)}\t${oneLine(it.url)}`);
  }
  return [...by].map(([f, lines]) => ({ f, v: lines.join('\n') }));
}
export function unpackItems(folders) {
  return (folders || []).flatMap(({ f, v }) => String(v || '').split('\n').filter(Boolean).map((line) => {
    const [title, url] = line.split('\t');
    return { title, url: url || '', folder: f };
  }));
}

// The bookmark a waiting change is about: same link, same folder.
export const findItem = (items, op) => items.find((it) => it.url === op.url && lower(it.folder) === lower(op.from));

// The list as it will be once the waiting changes are carried out.
export function applyOps(items, ops) {
  let out = items.slice();
  for (const op of ops) {
    if (op.do === 'add') {
      if (!out.some((it) => it.url === op.url && lower(it.folder) === lower(op.to))) out.push({ title: op.title, url: op.url, folder: op.to, waiting: true });
      continue;
    }
    const it = findItem(out, op);
    if (!it) continue;
    if (op.do === 'del') out = out.filter((x) => x !== it);
    else if (op.do === 'move') out = out.map((x) => (x === it ? { ...x, folder: op.to, waiting: true } : x));
  }
  return out;
}
export const sortedOps = (ops) => Object.entries(ops || {}).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));

// "(3) Artist - YouTube" → "Artist"
export const channelName = (title) => String(title || '').replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/i, '').trim();
// Main channel, Topic channel and "… Official" count as one artist.
export const artistKey = (name) => lower(channelName(name).normalize('NFKC')).replace(/\s*-\s*topic$/, '')
  .replace(/[^\p{L}\p{N}]+/gu, '').replace(/(official)?(vevo|music|official)$/u, '');

// "@name", a channel link or a UC… id → the link to bookmark, or null.
export function channelUrl(text) {
  const s = String(text || '').trim();
  if (/^UC[\w-]{22}$/.test(s)) return `https://www.youtube.com/channel/${s}`;
  if (/^@[^\s/?#]+$/.test(s)) return `https://www.youtube.com/${s}`;
  let u;
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  if (!/^((www|m|music)\.)?youtube\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/(@[^/]+|(?:channel|c|user)\/[^/]+)/);
  return m ? `https://www.youtube.com/${m[1]}` : null;
}

// ---------------------------------------------------------------------------
// Sync + dialog
// ---------------------------------------------------------------------------
export function initChannels({ $, h, toast, db, fs, songs, searchLibrary, runTool }) {
  const ref = fs.doc(db, 'private', 'bookmarks');
  let live = false; // this browser has the bookmarks
  let local = []; // … and these are they (with their ids)
  let folders = [INBOX, WATCHED]; // below ROOT; '' is ROOT itself
  let cloud = null; // the private document, or null
  let cloudError = '';
  let error = '';
  let stop = null;
  let removed = null; // the last removal, for Undo
  const picked = new Set(); // keyOf(item)
  let shown = 200;
  const keyOf = (it) => `${it.folder}\n${it.url}`;
  const path = (folder) => (folder ? `${ROOT}/${folder}` : ROOT);

  // ---- the bookmarks of this browser
  let reading = null;
  let again = false;
  function readLocal() {
    if (reading) { again = true; return reading; }
    reading = (async () => {
      do {
        again = false;
        const [tree, all] = await Promise.all([bookmarks('listTree', { path: ROOT, youtubeOnly: true }), bookmarks('listFolders')]);
        local = tree.items;
        const root = `${lower(ROOT)}/`;
        const below = all.paths.filter((p) => lower(p).startsWith(root)).map((p) => p.slice(root.length));
        folders = ['', ...below];
        error = '';
      } while (again);
      live = true;
    })().catch((e) => { error = e.message; }).finally(() => { reading = null; render(); mirrorSoon(); });
    return reading;
  }

  let mirrorTimer = null;
  function mirrorSoon() {
    clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(() => sync().catch((e) => { cloudError = e.code || e.message; render(); }), 1500);
  }
  // One tab at a time: carry out what is waiting, then save the copy.
  function sync() {
    if (!live || error || !stop || cloudError === 'permission-denied') return Promise.resolve();
    const once = async () => {
      const snap = await fs.getDocFromServer(ref);
      const data = snap.exists() ? snap.data() : {};
      const ops = sortedOps(data.ops);
      const failed = [];
      for (const [, op] of ops) {
        try { await carryOut(op); } catch (e) { failed.push(`${channelName(op.title) || op.url}: ${e.message}`); }
      }
      if (ops.length) {
        await readLocal();
        toast(`Bookmarks: ${ops.length - failed.length} change${ops.length - failed.length === 1 ? '' : 's'} from your other devices carried out.`
          + (failed.length ? ` Not done: ${failed.join('; ')}` : ''), 7000);
      }
      if (error) return; // unreadable now: never save that as the list
      const pack = packItems(local);
      const patch = {};
      if (JSON.stringify(pack) !== JSON.stringify((data.folders || []).map(({ f, v }) => ({ f, v })))
        || JSON.stringify(folders) !== JSON.stringify(data.names)) Object.assign(patch, { folders: pack, names: folders, at: Date.now() });
      if (!snap.exists()) { await fs.setDoc(ref, { ...patch, ops: {} }); return; }
      const args = Object.entries(patch).flatMap(([k, v]) => [k, v]);
      for (const [id] of ops) args.push(new fs.FieldPath('ops', id), fs.deleteField());
      if (args.length) await fs.updateDoc(ref, ...args);
    };
    return navigator.locks ? navigator.locks.request('ytml-bookmarks', once) : once();
  }

  async function carryOut(op) {
    if (op.do === 'add') {
      if (local.some((it) => it.url === op.url && lower(it.folder) === lower(op.to))) return;
      const r = await bookmarks('addBookmarks', { destPath: path(op.to), nodes: [{ title: op.title, url: op.url }] });
      if (r.failed.length) throw new Error(r.failed[0].error);
      return;
    }
    const it = findItem(local, op);
    if (!it) throw new Error('no longer there');
    if (op.do === 'move') {
      const r = await bookmarks('moveBookmarks', { ids: [it.id], destPath: path(op.to) });
      if (r.failed.length) throw new Error(r.failed[0].error);
      it.folder = op.to;
    } else if (op.do === 'del') {
      const r = await bookmarks('removeBookmarks', { ids: [it.id] });
      if (r.failed.length) throw new Error(r.failed[0].error);
      removed = [...(removed || []), ...r.removed];
      local = local.filter((x) => x !== it);
    }
  }

  // Changes made here: straight to the bookmarks, or left waiting for them.
  async function change(ops) {
    if (!ops.length) return;
    if (live) {
      if (ops.some((op) => op.do === 'del')) removed = null;
      const failed = [];
      for (const op of ops) { try { await carryOut(op); } catch (e) { failed.push(`${channelName(op.title) || op.url}: ${e.message}`); } }
      picked.clear();
      await readLocal();
      if (failed.length) toast(`Not done: ${failed.join('; ')}`, 7000);
      return;
    }
    if (!cloud) { toast('The bookmarks are not reachable from this device yet.'); return; }
    const now = Date.now();
    const args = ops.flatMap((op, i) => [new fs.FieldPath('ops', `${now.toString(36)}${String(i).padStart(3, '0')}${Math.random().toString(36).slice(2, 6)}`), { ...op, at: now + i }]);
    try {
      await fs.updateDoc(ref, ...args);
      picked.clear();
      toast('Saved. Your bookmarks follow the next time this site is open in the browser that has them.');
    } catch (e) { toast(`Could not save: ${e.code || e.message}`); }
    render();
  }

  const items = () => (live ? local : cloud ? applyOps(unpackItems(cloud.folders), sortedOps(cloud.ops).map(([, op]) => op)) : []);

  // ---- the owner signed in / out
  function start() {
    if (stop) return;
    stop = fs.onSnapshot(ref, (snap) => {
      cloud = snap.exists() ? snap.data() : null;
      cloudError = '';
      if (!live && cloud && cloud.names) folders = cloud.names;
      render();
      if (live && cloud && Object.keys(cloud.ops || {}).length && !snap.metadata.hasPendingWrites) mirrorSoon();
    }, (e) => { cloudError = e.code || e.message; render(); });
    extensionHere().then((ok) => { if (ok && stop) readLocal(); });
  }
  function end() {
    if (stop) stop();
    stop = null;
    live = false;
    local = [];
    cloud = null;
    picked.clear();
    if ($('chanDlg').open) $('chanDlg').close();
  }
  onLink((m) => { if (m.op === 'bookmarks' && live) readLocal(); });

  // ---- the dialog
  const folderName = (f) => (f === '' ? 'Youtube (top)' : f === INBOX ? 'Done · to pull' : f === WATCHED ? 'Done/Final · watched' : f);
  const folderOptions = (first) => [h('option', { value: '-' }, first), ...folders.map((f) => h('option', { value: `/${f}` }, folderName(f)))];

  function statusText() {
    if (error) return `⚠ ${error}`;
    if (live) {
      if (cloudError === 'permission-denied') return '🟢 Live with this browser’s bookmarks. Not shared with your other devices: the database rules don’t allow the private copy yet (see the README).';
      if (cloudError) return `🟢 Live with this browser’s bookmarks. The copy for your other devices could not be saved (${cloudError}).`;
      return '🟢 Live with this browser’s bookmarks, and shared with your other devices.';
    }
    const waiting = cloud ? Object.keys(cloud.ops || {}).length : 0;
    if (cloud) {
      return `☁ Your bookmarks as of ${new Date(cloud.at || 0).toLocaleString()}.`
        + (waiting ? ` ${waiting} change${waiting === 1 ? '' : 's'} waiting for the browser that has them.` : ' Changes here reach them the next time this site is open in that browser.');
    }
    if (cloudError === 'permission-denied') return 'The database rules don’t allow the private copy of your bookmarks yet (see the README).';
    return 'No bookmarks here yet. Open this site once in the browser that has them, with the YCFP Bookmarks Mover extension (1.5.0 or newer).';
  }

  function render() {
    if (!$('chanDlg').open) return;
    $('chanStatus').textContent = statusText();
    const all = items();
    const counts = new Map(); // folder → bookmarks
    for (const it of all) counts.set(it.folder, (counts.get(it.folder) || 0) + 1);
    const list = [...new Set([...folders, ...counts.keys()])];
    const was = $('chanFolder').value || `/${INBOX}`;
    $('chanFolder').replaceChildren(h('option', { value: '*' }, `All folders (${all.length.toLocaleString()})`),
      ...list.map((f) => h('option', { value: `/${f}` }, `${folderName(f)} (${(counts.get(f) || 0).toLocaleString()})`)));
    $('chanFolder').value = was;
    if (!$('chanFolder').value) $('chanFolder').value = '*';

    const inLib = new Map();
    for (const v of songs()) { const k = artistKey(v.a); if (k) inLib.set(k, (inLib.get(k) || 0) + 1); }
    const folder = $('chanFolder').value;
    const q = lower($('chanQ').value.trim());
    const rows = all.filter((it) => (folder === '*' || `/${it.folder}` === folder)
      && (!q || lower(channelName(it.title)).includes(q) || lower(it.url).includes(q)))
      .sort((a, b) => channelName(a.title).localeCompare(channelName(b.title), undefined, { numeric: true }));
    $('chanList').replaceChildren(...rows.slice(0, shown).map((it) => {
      const n = inLib.get(artistKey(it.title)) || 0;
      const name = channelName(it.title) || it.url;
      return h('li', {},
        h('input', { type: 'checkbox', checked: picked.has(keyOf(it)), 'aria-label': `Select ${name}`,
          onchange: (e) => { if (e.currentTarget.checked) picked.add(keyOf(it)); else picked.delete(keyOf(it)); actions(); } }),
        h('a', { class: 'bk-name', href: /^https?:\/\//.test(it.url) ? it.url : null, target: '_blank', rel: 'noopener', title: it.url }, name),
        it.waiting ? h('span', { class: 'muted', title: 'Waiting for the browser that has the bookmarks' }, '⏳') : null,
        folder === '*' ? h('span', { class: 'n' }, folderName(it.folder)) : null,
        n ? h('button', { type: 'button', class: 'linkish plain', title: 'Show these songs',
          onclick: () => { $('chanDlg').close(); searchLibrary(name.replace(/\s*-\s*Topic$/i, '')); } }, `♫ ${n}`) : null);
    }), rows.length > shown ? h('li', {}, h('button', { type: 'button', class: 'btn ghost small', onclick: () => { shown += 400; render(); } }, `Show more (${(rows.length - shown).toLocaleString()} left)`)) : '');
    if (!rows.length) $('chanList').append(h('li', { class: 'muted' }, all.length ? 'Nothing here.' : ''));
    $('chanAll').onclick = () => { for (const it of rows) picked.add(keyOf(it)); render(); };
    actions();
  }
  function actions() {
    const have = new Set(items().map(keyOf));
    for (const k of picked) if (!have.has(k)) picked.delete(k);
    $('chanActions').hidden = !picked.size;
    $('chanPicked').textContent = `${picked.size.toLocaleString()} selected`;
    $('chanUndo').hidden = !(live && removed && removed.length);
    $('chanPull').hidden = !live;
    $('chanBatch').hidden = $('chanNew').hidden = !live;
  }
  const pickedItems = () => items().filter((it) => picked.has(keyOf(it)));

  $('chansBtn').addEventListener('click', () => {
    $('chanMove').replaceChildren(...folderOptions('Move to…'));
    $('chanTo').replaceChildren(...folderOptions('Into which folder?'));
    $('chanTo').value = `/${INBOX}`;
    $('chanDlg').showModal();
    render();
    if (live || error) readLocal();
  });
  $('chanQ').addEventListener('input', () => { shown = 200; render(); });
  $('chanFolder').addEventListener('change', () => { shown = 200; render(); });
  $('chanNone').addEventListener('click', () => { picked.clear(); render(); });
  $('chanMove').addEventListener('change', (e) => {
    const to = e.currentTarget.value.slice(1);
    const go = e.currentTarget.value !== '-';
    e.currentTarget.value = '-';
    if (go) change(pickedItems().filter((it) => it.folder !== to).map((it) => ({ do: 'move', title: it.title, url: it.url, from: it.folder, to })));
  });
  $('chanDel').addEventListener('click', () => {
    const list = pickedItems();
    if (!confirm(`Remove ${list.length === 1 ? `the bookmark "${channelName(list[0].title)}"` : `${list.length} bookmarks`} from your browser too?`)) return;
    change(list.map((it) => ({ do: 'del', title: it.title, url: it.url, from: it.folder })));
  });
  $('chanUndo').addEventListener('click', async () => {
    const nodes = removed;
    removed = null;
    try {
      const r = await bookmarks('createBookmarks', { nodes, fallbackPath: ROOT });
      toast(`${r.created.length} bookmark${r.created.length === 1 ? '' : 's'} put back.`);
    } catch (e) { removed = nodes; toast(e.message); }
    readLocal();
  });
  $('chanPull').addEventListener('click', () => {
    const channels = pickedItems().map((it) => it.url).join('\n');
    $('chanDlg').close();
    runTool('channels', { channels });
  });
  $('chanNew').addEventListener('click', () => { $('chanDlg').close(); runTool('newsongs'); });
  $('chanBatch').addEventListener('click', () => { $('chanDlg').close(); runTool('batch'); });
  $('chanAddForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = channelUrl($('chanUrl').value);
    if (!url) { toast('Paste a channel link or type its @handle.'); return; }
    if ($('chanTo').value === '-') { toast('Pick a folder first.'); return; }
    const there = items().find((it) => channelUrl(it.url) === url);
    if (there) { toast(`Already bookmarked in ${folderName(there.folder)}.`); return; }
    const name = decodeURIComponent(url.split('/').pop()).replace(/^@/, '');
    $('chanUrl').value = '';
    change([{ do: 'add', title: `${name} - YouTube`, url, to: $('chanTo').value.slice(1) }]);
  });

  return { owner: (on) => { $('chansBtn').hidden = !on; if (on) start(); else end(); }, refresh: render };
}
