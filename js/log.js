// 📜 Transfer log: every rating change, add and delete, single or in bulk,
// with undo and redo.
//
// An entry is saved in the same write as the change it describes, so the two
// can't disagree. Entries are only ever added: undoing one adds an "undo"
// entry that points at it. They live in private/log-… documents (only the
// owner can read those): one per hour with something in it, and a big bulk
// change gets documents of its own. The Library Bridge writes the ones made on
// YouTube in the same format (addLog); keep the two in sync.
import { bucketKey, bucketName, parseBucketKey, normTags, withAutoFlairs } from './model.js?v=34';

// ---------------------------------------------------------------------------
// Pure parts (tested under Node)
// ---------------------------------------------------------------------------

// Where a song is, as text: '' = not in the library, '?' = waiting for review,
// otherwise its rating: "4-song-L", with tags as "4-song-L+pop".
export const rateOf = (v) => [bucketKey(v), ...normTags(v.g)].join('+');
export const stateOf = (v) => (!v || v.del ? '' : v.staged ? '?' : rateOf(v));
const bucketOf = (state) => state.split('+')[0];
function parseRate(state) {
  const [key, ...g] = state.split('+');
  return { ...parseBucketKey(key), g };
}
export function stateName(state) {
  if (state === '') return 'Not in library';
  if (state === '?') return 'To review';
  const { g } = parseRate(state);
  return bucketName(bucketOf(state)) + (g.includes('pop') ? ' · Pop' : '');
}

// The record as stored, without what the page adds to it.
export function plain(v) {
  const { id, staged, sp, ...rec } = v;
  return rec;
}
// One song in an entry. rec = the whole record, for the ones that enter or
// leave the library: undo and redo need it to put them back.
export function logItem(v, after, rec = null) {
  const item = [v.id, v.t || '', v.a || '', stateOf(v), after];
  if (rec) item.push(plain(rec));
  return item;
}
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const newEntry = (items) => ({ id: newId(), t: Date.now(), items });

export function kindOf([, , , before, after]) {
  if (after === '') return before === '?' ? 'reject' : 'del';
  if (before === '' || before === '?') return 'add';
  return bucketOf(before) === bucketOf(after) ? 'tag' : 'move';
}
export const entryKind = (e) => kindOf(e.items[0]);
// A song that replaced a dead one is still a single change.
export const isBulk = (e) => e.items.filter((it) => kindOf(it) === entryKind(e)).length > 1;

const OWN_DOC = 20000; // characters; anything longer gets documents of its own
const PART = 1000; // songs in each of those (a document holds 1 MB)
// Entries → what to append where: [{ doc, at, list: [string, …] }].
export function packLog(entries) {
  const docs = new Map();
  const add = (doc, at, s) => {
    if (!docs.has(doc)) docs.set(doc, { doc, at, list: [] });
    docs.get(doc).list.push(s);
  };
  for (const e of entries) {
    const hour = `log-${new Date(e.t).toISOString().slice(0, 13).replace(/\D/g, '')}`;
    const s = JSON.stringify(e);
    if (s.length <= OWN_DOC) { add(hour, Math.floor(e.t / 3600000) * 3600000, s); continue; }
    const of = Math.ceil(e.items.length / PART);
    for (let i = 0; i < of; i++) {
      add(`${hour}-${e.id}-${i}`, e.t, JSON.stringify({ ...e, items: e.items.slice(i * PART, (i + 1) * PART), part: i, parts: of }));
    }
  }
  return [...docs.values()];
}

// The stored strings → entries, newest first, each with `undone` (when, or 0)
// and `past` (its undos and redos). `partial` = some of a bulk change's
// documents are older than what was loaded.
export function readLog(lists) {
  const byId = new Map();
  const steps = [];
  for (const s of lists.flat()) {
    const e = JSON.parse(s);
    if (e.of) { steps.push(e); continue; }
    const had = byId.get(e.id);
    if (!had) byId.set(e.id, { ...e, got: [[e.part || 0, e.items]], undone: 0, past: [] });
    else if (e.parts && !had.got.some(([i]) => i === e.part)) had.got.push([e.part, e.items]);
  }
  for (const e of byId.values()) {
    e.items = e.got.sort((a, b) => a[0] - b[0]).flatMap(([, items]) => items);
    e.partial = !!e.parts && e.got.length < e.parts;
    delete e.got;
  }
  for (const s of steps.sort((a, b) => a.t - b.t)) {
    const e = byId.get(s.of);
    if (!e) continue;
    e.past.push(s);
    e.undone = s.k === 'undo' ? s.t : 0;
  }
  return [...byId.values()].sort((a, b) => b.t - a.t);
}

// Changes the log missed (made in a tab still running the site from before the
// log): songs whose rating no longer fits the playlist they are in, as
// [song, its rating by that playlist]. The ones changed together make one entry.
export function missedEntries(unfiled, entries, since = 0) {
  const logged = new Map();
  for (const e of entries) {
    const t = Math.max(e.t, ...e.past.map((s) => s.t));
    for (const [id] of e.items) logged.set(id, Math.max(t, logged.get(id) || 0));
  }
  const at = new Map();
  for (const [v, was] of unfiled) {
    if (v.u < since || logged.get(v.id) >= v.u) continue;
    const before = was === '?' ? was : [was, ...normTags(v.g)].join('+');
    if (!at.has(v.u)) at.set(v.u, []);
    at.get(v.u).push([v.id, v.t || '', v.a || '', before, rateOf(v), ...(was === '?' ? [plain(v)] : [])]);
  }
  return [...at].map(([t, items]) => ({ ...newEntry(items), t }));
}

// flt: { q, kind, size, from, to, where, state, since, until }; '' or null = any,
// but 'any' for from and to, where '' is "not in the library".
export function itemMatches(it, flt) {
  if (flt.from !== 'any' && bucketOf(it[3]) !== flt.from) return false;
  if (flt.to !== 'any' && bucketOf(it[4]) !== flt.to) return false;
  if (!flt.q) return true;
  const hay = `${it[1]} ${it[2]} ${stateName(it[3])} ${stateName(it[4])}`.toLowerCase();
  return flt.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
export function entryMatches(e, flt) {
  if (flt.kind && entryKind(e) !== flt.kind) return false;
  if (flt.size && isBulk(e) !== (flt.size === 'bulk')) return false;
  if (flt.where && (e.w || 'site') !== flt.where) return false;
  if (flt.state && !!e.undone !== (flt.state === 'undone')) return false;
  if (flt.since && e.t < flt.since) return false;
  if (flt.until && e.t >= flt.until) return false;
  return e.items.some((it) => itemMatches(it, flt));
}

// One song of an entry, put back (dir 'undo') or done again ('redo').
// cur = the song as it is now (undefined = nowhere). Returns one of
//   { done }            it is that way already
//   { no }              can't be done from here
//   { next, conflict }  its new record (null = none); conflict = it was changed
//                       again after this entry
export function planItem(item, cur, dir, now, inReview = () => false) {
  const [, t, a, before, after, rec] = item;
  const [from, target] = dir === 'undo' ? [after, before] : [before, after];
  const here = stateOf(cur);
  if (here === target) return { done: true };
  const same = (x) => (x === '?' ? '' : x);
  const conflict = same(here) !== same(from);
  const mine = cur && !cur.staged; // it has a record
  const out = () => (cur.p && !cur.z ? { ...cur, del: now } : null); // see deleteSongs

  if (target === '?') {
    if (!mine) return { no: true }; // it has left the review playlist
    if (inReview(cur.p)) return { next: null, conflict }; // not filed yet: it is up for review again
    return cur.del ? { no: true } : { next: out(), conflict };
  }
  if (target === '') {
    return { next: mine ? out() : { t, a, d: cur.d || 0, c: 'song', s: 0, f: '', p: cur.sp, x: now, u: now, del: now }, conflict };
  }
  const base = mine ? { ...cur } : rec && { ...rec };
  if (!base) return { no: true };
  const { s, c, f, g } = parseRate(target);
  const next = { ...base, s, c, f: withAutoFlairs(f, base.d), u: now };
  delete next.del;
  if (g.length) next.g = g; else delete next.g;
  // Back in the library without a playlist: the userscript's next sync files it.
  if (!mine && !next.z) { if (cur) next.p = cur.sp; else delete next.p; }
  return { next, conflict };
}

// Undo or redo whole entries on top of `get(id)`. Songs changed again since
// are left alone unless `force`.
export function planLog(entries, dir, get, { now = Date.now(), force = false, inReview } = {}) {
  const order = entries.slice().sort((a, b) => (dir === 'undo' ? b.t - a.t : a.t - b.t));
  const next = new Map();
  const out = { next, steps: [], changed: 0, conflicts: 0, no: 0 };
  for (const e of order) {
    let ok = 0;
    let left = 0;
    for (const it of e.items) {
      const id = it[0];
      const r = planItem(it, next.has(id) ? next.get(id) || undefined : get(id), dir, now, inReview);
      if (r.done) { ok++; continue; }
      if (r.no) { out.no++; left++; continue; }
      if (r.conflict && !force) { out.conflicts++; left++; continue; }
      next.set(id, r.next);
      out.changed++;
      ok++;
    }
    if (ok) out.steps.push({ id: newId(), t: now + out.steps.length, k: dir, of: e.id, ...(left ? { left } : {}) });
  }
  return out;
}

// The fields to write to get from a song's record to the planned one.
export function diffRecord(cur, next, gone) {
  if (!next) return [[null, gone]];
  if (!cur || cur.staged) return [[null, plain(next)]];
  const a = plain(cur);
  const b = plain(next);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => [k, k in b ? b[k] : gone]);
}

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------
const KINDS = { move: '⇄ Moved', add: '＋ Added', del: '🗑 Deleted', reject: '✕ Turned down', tag: '🏷 Tag' };
const DOCS = 100; // documents loaded at a time
const PAGE = 60;

export function initLog({ $, h, toast, db, fs, CAT_BY_ID, byId, inReview, unfiled, writeSongs, starsEl, openMenu, bulkEdit }) {
  let entries = [];
  let want = DOCS;
  let more = false; // there are older documents
  let stop = null;
  let note = '';
  let shown = PAGE;
  let busy = false;
  const ticked = new Set();
  const open = new Map(); // entry id → how many of its songs are listed

  function listen() {
    if (stop) stop();
    const q = fs.query(fs.collection(db, 'private'), fs.orderBy('logAt', 'desc'), fs.limit(want));
    stop = fs.onSnapshot(q, (snap) => {
      entries = readLog(snap.docs.map((d) => d.data().e || []));
      more = snap.size >= want;
      note = '';
      // A bulk change cut in half by the limit: get the rest of it.
      if (more && entries.some((e) => e.partial)) { older(); return; }
      fillBuckets();
      render();
      const missed = missedEntries(unfiled(), entries, more ? entries.at(-1).t : 0);
      if (missed.length) writeSongs([], () => [], missed).catch(() => {}); // tried again next time
    }, (err) => { note = `Could not load the log (${err.code || err.message}).`; render(); });
  }
  function older() { want += DOCS; note = 'Loading…'; render(); listen(); }

  // From / To offer the ratings that occur in the log.
  function fillBuckets() {
    for (const [sel, i, label] of [['logFrom', 3, 'From'], ['logTo', 4, 'To']]) {
      const was = $(sel).value; // '' is "not in library"
      const seen = [...new Set(entries.flatMap((e) => e.items.map((it) => bucketOf(it[i]))))];
      if (was !== 'any' && !seen.includes(was)) seen.push(was);
      seen.sort((a, b) => stateName(b).localeCompare(stateName(a)));
      $(sel).replaceChildren(h('option', { value: 'any' }, `${label}: any`), ...seen.map((b) => h('option', { value: b }, `${label}: ${stateName(b)}`)));
      $(sel).value = was;
    }
  }

  // A date field holds a local day; `add` days later at midnight.
  function day(id, add) {
    if (!$(id).value) return null;
    const [y, m, d] = $(id).value.split('-').map(Number);
    return new Date(y, m - 1, d + add).getTime();
  }
  const filters = () => ({
    q: $('logQ').value.trim(), kind: $('logKind').value, size: $('logSize').value, where: $('logWhere').value, state: $('logState').value,
    from: $('logFrom').value, to: $('logTo').value, since: day('logSince', 0), until: day('logUntil', 1),
  });
  function matching() {
    const flt = filters();
    const out = entries.filter((e) => entryMatches(e, flt));
    if ($('logSort').value === 'old') out.reverse();
    if ($('logSort').value === 'size') out.sort((a, b) => b.items.length - a.items.length);
    return out;
  }

  const when = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: '2-digit', minute: '2-digit' });
  const songs = (n) => `${n.toLocaleString()} song${n === 1 ? '' : 's'}`;

  function rateEl(state) {
    if (state === '' || state === '?') return h('span', { class: 'log-rate muted' }, stateName(state));
    const { s, c, f, g } = parseRate(state);
    const cat = CAT_BY_ID[c];
    return h('span', { class: 'log-rate', title: stateName(state) },
      h('span', { class: 'cat', 'data-c': c }, cat ? cat.short : '?'), h('span', { class: 'dup-stars' }, `${s}★`),
      f.includes('L') ? h('span', { class: 'flair' }, 'Long') : null, f.includes('S') ? h('span', { class: 'flair' }, '2nd') : null,
      g.includes('pop') ? h('span', { class: 'flair tag' }, 'Pop') : null);
  }
  // The ratings a bulk change took songs from (or to), most common first.
  function ratesEl(e, i) {
    const n = new Map();
    for (const it of e.items) n.set(it[i], (n.get(it[i]) || 0) + 1);
    const all = [...n].sort((a, b) => b[1] - a[1]);
    if (all.length === 1) return rateEl(all[0][0]);
    return h('span', { class: 'log-rates', title: all.map(([s, k]) => `${stateName(s)}: ${k.toLocaleString()}`).join('\n') },
      all.slice(0, 2).flatMap(([s, k]) => [rateEl(s), h('span', { class: 'muted' }, `×${k.toLocaleString()}`)]),
      all.length > 2 ? h('span', { class: 'muted' }, `+${all.length - 2} more`) : null);
  }

  function entryEl(e) {
    const bulk = isBulk(e);
    const [, title, chan] = e.items[0];
    const isOpen = open.has(e.id);
    return h('li', { class: `log-row${e.undone ? ' undone' : ''}` },
      h('div', { class: 'log-main' },
        h('input', { type: 'checkbox', checked: ticked.has(e.id), 'aria-label': `Tick ${bulk ? songs(e.items.length) : title}`,
          onchange: (ev) => { if (ev.currentTarget.checked) ticked.add(e.id); else ticked.delete(e.id); actions(); } }),
        h('div', { class: 'ap-text' },
          h('div', { class: 'title', title }, bulk ? `${songs(e.items.length)} in bulk` : title || e.items[0][0]),
          h('div', { class: 'chan' }, [KINDS[entryKind(e)], when(e.t), e.w === 'yt' ? 'on YouTube' : '', bulk ? '' : chan].filter(Boolean).join(' · ')),
          e.past.length ? h('div', { class: 'chan', title: e.past.map((s) => `${s.k === 'undo' ? 'Undone' : 'Redone'} ${when(s.t)}`).join('\n') },
            `${e.undone ? '↩ Undone' : '↪ Redone'} ${when(e.past.at(-1).t)}${e.past.at(-1).left ? `, except ${songs(e.past.at(-1).left)}` : ''}`) : null),
        h('div', { class: 'log-move' }, ratesEl(e, 3), h('span', { class: 'muted', 'aria-label': 'to' }, '→'), ratesEl(e, 4)),
        h('div', { class: 'log-btns' },
          e.undone
            ? h('button', { type: 'button', class: 'btn small', disabled: busy, onclick: () => run([e], 'redo') }, '↪ Redo')
            : h('button', { type: 'button', class: 'btn small', disabled: busy, onclick: () => run([e], 'undo') }, '↩ Undo'),
          h('button', { type: 'button', class: 'btn ghost small', 'aria-expanded': String(isOpen), title: 'See the songs as they are now and change their rating',
            onclick: () => { if (isOpen) open.delete(e.id); else open.set(e.id, PAGE); render(); } }, `✏️ Change ${isOpen ? '▴' : '▾'}`))),
      isOpen ? songsEl(e) : null);
  }

  // The songs of an entry with their rating now, which can be changed here.
  function songsEl(e) {
    const flt = filters();
    const list = e.items.filter((it) => itemMatches(it, flt));
    const n = open.get(e.id);
    const alive = e.items.map((it) => byId(it[0])).filter((v) => v && !v.staged && !v.del && !v.z);
    return h('div', { class: 'log-songs' },
      h('div', { class: 'dlg-row wrap' },
        h('span', { class: 'muted' }, list.length < e.items.length ? `${list.length.toLocaleString()} of ${songs(e.items.length)} match. ` : '', 'Rating now, click to change:'),
        alive.length > 1 ? h('button', { type: 'button', class: 'btn small', onclick: () => { $('logDlg').close(); bulkEdit(alive.map((v) => v.id)); } }, `✏️ Change all ${alive.length.toLocaleString()} together`) : null),
      list.slice(0, n).map((it) => {
        const v = byId(it[0]);
        const cat = v && CAT_BY_ID[v.c];
        return h('div', { class: 'log-song' },
          h('div', { class: 'ap-text' }, h('div', { class: 'title', title: it[1] }, it[1] || it[0]), h('div', { class: 'chan' }, it[2])),
          h('div', { class: 'log-move' }, rateEl(it[3]), h('span', { class: 'muted' }, '→'), rateEl(it[4])),
          !v || v.del || v.z ? h('span', { class: 'muted' }, v && v.z && !v.del ? 'Dead video' : 'Not in library')
            : h('div', { class: 'log-now' },
              h('button', { class: 'cat', 'data-c': v.c, type: 'button', title: 'Change category / flairs', onclick: (ev) => { ev.stopPropagation(); openMenu(v.id, ev.currentTarget); } }, cat ? cat.short : '?'),
              starsEl(v)));
      }),
      list.length > n ? h('button', { type: 'button', class: 'btn ghost small', onclick: () => { open.set(e.id, n + 200); render(); } }, `Show more (${(list.length - n).toLocaleString()} left)`) : null);
  }

  const tickedNow = () => matching().filter((e) => ticked.has(e.id));
  function actions() {
    const list = tickedNow();
    const undo = list.filter((e) => !e.undone).length;
    const redo = list.length - undo;
    $('logUndo').textContent = `↩ Undo ticked (${undo.toLocaleString()})`;
    $('logUndo').disabled = busy || !undo;
    $('logRedo').textContent = `↪ Redo ticked (${redo.toLocaleString()})`;
    $('logRedo').disabled = busy || !redo;
  }
  function render() {
    if (!$('logDlg').open) return;
    const list = matching();
    const total = list.reduce((n, e) => n + e.items.length, 0);
    const back = more && entries.length ? ` Loaded back to ${when(entries.at(-1).t)}.` : '';
    $('logStatus').textContent = note || (entries.length
      ? `${list.length.toLocaleString()} change${list.length === 1 ? '' : 's'}, ${songs(total)}.${back}`
      : 'Nothing logged yet. Changes show up here from now on.');
    $('logList').replaceChildren(...list.slice(0, shown).map(entryEl),
      list.length > shown ? h('li', {}, h('button', { type: 'button', class: 'btn ghost', onclick: () => { shown += PAGE; render(); } }, `Show more (${(list.length - shown).toLocaleString()} left)`))
        : more ? h('li', {}, h('button', { type: 'button', class: 'btn ghost', onclick: older }, 'Load older changes')) : '');
    actions();
  }

  async function run(list, dir) {
    if (busy || !list.length) return;
    const opts = { inReview };
    let plan = planLog(list, dir, byId, opts);
    if (!plan.changed && plan.conflicts) {
      if (!confirm(`${plan.conflicts === 1 ? 'This song was' : `All ${songs(plan.conflicts)} were`} changed again after that. ${dir === 'undo' ? 'Undo' : 'Redo'} this change anyway?`)) return;
      plan = planLog(list, dir, byId, { ...opts, force: true });
    } else if (plan.changed > 1 && !confirm(`${dir === 'undo' ? 'Undo' : 'Redo'} ${list.length === 1 ? 'this change' : `${list.length.toLocaleString()} changes`} (${songs(plan.changed)})?${plan.conflicts ? `\n\n${songs(plan.conflicts)} changed again after that will be left as they are.` : ''}`)) return;
    if (!plan.steps.length) { toast('Nothing left to put back: it is no longer in the review playlist or in the library.', 5000); return; }
    busy = true;
    render();
    try {
      await writeSongs([...plan.next.keys()].map((id) => ({ id })), ({ id }) => diffRecord(byId(id), plan.next.get(id), fs.deleteField()), plan.steps);
      for (const e of list) ticked.delete(e.id);
      const left = plan.conflicts && plan.changed ? ` ${songs(plan.conflicts)} changed again since, left as they are.` : '';
      toast(!plan.changed ? 'It was that way already.' : `${dir === 'undo' ? 'Undone' : 'Redone'}: ${songs(plan.changed)}.${left}${plan.no ? ` ${songs(plan.no)} could not be put back.` : ''}`, left || plan.no ? 6000 : 3200);
    } catch (e) {
      toast(`Could not save: ${e.code || e.message}`);
    }
    busy = false;
    render();
  }

  const refilter = () => { shown = PAGE; render(); };
  let timer = null;
  $('logQ').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(refilter, 180); });
  const picks = ['logKind', 'logSize', 'logFrom', 'logTo', 'logWhere', 'logState', 'logSince', 'logUntil', 'logSort'];
  for (const id of picks) $(id).addEventListener('change', refilter);
  $('logReset').addEventListener('click', () => {
    for (const id of ['logQ', ...picks]) { if ($(id).tagName === 'SELECT') $(id).selectedIndex = 0; else $(id).value = ''; }
    refilter();
  });
  $('logAll').addEventListener('click', () => { for (const e of matching()) ticked.add(e.id); render(); });
  $('logNone').addEventListener('click', () => { ticked.clear(); render(); });
  $('logUndo').addEventListener('click', () => run(tickedNow().filter((e) => !e.undone), 'undo'));
  $('logRedo').addEventListener('click', () => run(tickedNow().filter((e) => e.undone), 'redo'));
  $('logDlg').addEventListener('close', () => { if (stop) stop(); stop = null; document.body.append($('toast')); });
  $('logBtn').addEventListener('click', () => {
    note = entries.length ? '' : 'Loading…';
    shown = PAGE;
    $('logDlg').append($('toast')); // or the dialog covers its messages
    $('logDlg').showModal();
    render();
    listen();
  });
  return { refresh: render };
}
