import { firebaseConfig, FIREBASE_SDK } from './firebase-config.js?v=19';
import {
  CATEGORIES, CAT_BY_ID, FLAIRS, TAGS, normTags, CHUNKS, chunkOf, chunkDocId, withAutoFlairs, normFlairs,
  bucketKey, bucketName, matches, shuffle, shuffleUnheard, filtersToHash, hashToFilters, formatDuration,
  cutPairs, normCuts, flatCuts, makeSorts, unpackViews,
} from './model.js?v=35';
import { Player, UNPLAYABLE } from './player.js?v=29';
import { initTools } from './tools.js?v=31';
import { initChannels } from './channels.js?v=31';
import { initDupes } from './dupes.js?v=32';
import { initLog, logItem, newEntry, packLog, rateOf } from './log.js?v=34';

const [{ initializeApp }, fs, au] = await Promise.all([
  import(`${FIREBASE_SDK}/firebase-app.js`),
  import(`${FIREBASE_SDK}/firebase-firestore.js`),
  import(`${FIREBASE_SDK}/firebase-auth.js`),
]);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}
const LS = { heard: 'ytml-heard-v1', settings: 'ytml-settings-v1', queue: 'ytml-queue-v1', review: 'ytml-review-v1', pos: 'ytml-pos-v1' };
function lsGet(key, dflt) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : dflt; } catch { return dflt; }
}
function lsSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* private mode / full */ }
}
let toastTimer = null;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function ago(ms) {
  const d = Math.floor((Date.now() - ms) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 30) return `${d}d ago`;
  return `${Math.floor(d / 30)}mo ago`;
}
const thumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const ytUrl = (id) => `https://www.youtube.com/watch?v=${id}`;

// ---------------------------------------------------------------------------
// Firebase
// ---------------------------------------------------------------------------
const app = initializeApp(firebaseConfig);
let db;
try {
  db = fs.initializeFirestore(app, {
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
  });
} catch {
  db = fs.getFirestore(app);
}
// Local persistence keeps the session in localStorage, where the companion
// userscript (on this page only) can pick it up to write ratings from YouTube.
const auth = au.initializeAuth(app, {
  persistence: [au.browserLocalPersistence],
  popupRedirectResolver: au.browserPopupRedirectResolver,
});
const metaRef = fs.doc(db, 'library', 'meta');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const chunkMaps = Array(CHUNKS).fill(null);
let byId = new Map();
let lib = [];
let meta = {};
let plToBucket = new Map();
let user = null;
let isOwner = false;
let heard = lsGet(LS.heard, {});
const settings = Object.assign({ cooldownDays: 7, volume: 100, thumbOnly: false, skipCuts: true }, lsGet(LS.settings, {}));
const randomKey = new Map();

// Opened without a link: come back to the filters the last queue was started from.
let queue = lsGet(LS.queue, null);
if (!location.hash && queue && queue.hash && !queue.closed) history.replaceState(null, '', '#' + queue.hash);
const initial = hashToFilters(location.hash);
const filters = initial.filters;
let sortMode = initial.params.get('sort') || 'added';

// ---------------------------------------------------------------------------
// Data subscriptions (real time)
// ---------------------------------------------------------------------------
let rebuildTimer = null;
function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(rebuild, 60);
}
function rebuild() {
  byId = new Map();
  for (const m of chunkMaps) {
    if (!m) continue;
    for (const [id, r] of Object.entries(m)) byId.set(id, { id, ...r });
  }
  lib = [...byId.values()];
  for (const v of lib) if (!randomKey.has(v.id)) randomKey.set(v.id, Math.random());
  // Songs waiting in the review playlists (published by the userscript):
  // playable and ratable, but not part of the library (or the grid) yet.
  staged = {};
  for (const [key, st] of Object.entries(meta.stage || {})) {
    staged[key] = [];
    for (const it of (st && st.items) || []) {
      if (byId.has(it.id)) continue; // rated already (or a dead record: left alone)
      byId.set(it.id, { id: it.id, t: it.t || '', a: it.a || '', d: it.d || 0, c: '', s: 0, f: '', staged: key, sp: st.pl });
      staged[key].push(it.id);
    }
  }
  updateStageUi();
  render({ keep: true });
  refreshQueueList();
  renderNpRate();
  renderCuts();
  if ($('approveDlg').open) renderApprove();
  if ($('bulkDlg').open) renderBulk();
  if (selecting) updateSelBar();
  dupes.refresh();
  channels.refresh();
  tools.refresh();
  transfers.refresh();
  restoreQueue();
}

function setLive(fromServer) {
  const dot = $('liveDot');
  dot.classList.toggle('on', fromServer);
  dot.title = fromServer ? 'Live: changes appear instantly' : 'Offline copy';
}

let metaJson = '';
let staged = {}; // stage key → ids still to review
fs.onSnapshot(metaRef, { includeMetadataChanges: true }, (snap) => {
  setLive(!snap.metadata.fromCache);
  const json = JSON.stringify(snap.exists() ? snap.data() : {});
  if (json === metaJson) return;
  metaJson = json;
  meta = JSON.parse(json);
  plToBucket = new Map();
  for (const [key, lists] of Object.entries(meta.buckets || {})) {
    for (const pl of lists || []) plToBucket.set(pl.id, key);
  }
  claimOwner();
  updateOwner();
  scheduleRebuild(); // the review playlists live in meta.stage
}, (err) => showNotice(`Could not load the library (${err.code || err.message}).`));

for (let i = 0; i < CHUNKS; i++) {
  fs.onSnapshot(fs.doc(db, 'library', chunkDocId(i)), (snap) => {
    chunkMaps[i] = snap.exists() ? (snap.data().v || {}) : {};
    scheduleRebuild();
  }, (err) => showNotice(`Could not load part of the library (${err.code || err.message}).`));
}

// ---------------------------------------------------------------------------
// Owner / auth
// ---------------------------------------------------------------------------
au.onAuthStateChanged(auth, (u) => {
  user = u;
  $('signInBtn').textContent = u ? 'Sign out' : 'Sign in';
  claimOwner();
  updateOwner();
});

let claiming = false;
async function claimOwner() {
  // The first sign-in by the account the security rules allow records its
  // uid as owner. Anyone else's attempt is rejected by the rules.
  if (!user || meta.ownerUid || claiming) return;
  claiming = true;
  try {
    await fs.setDoc(metaRef, { ownerUid: user.uid }, { merge: true });
  } catch { /* not the owner */ }
  claiming = false;
}

function updateOwner() {
  const was = isOwner;
  isOwner = !!(user && meta.ownerUid && meta.ownerUid === user.uid);
  $('ownerBadge').hidden = !isOwner;
  if (user && meta.ownerUid && !isOwner) $('signInBtn').title = 'Signed in (view only)';
  if (was !== isOwner) {
    render({ keep: true });
    channels.owner(isOwner);
    for (const id of ['toolsBtn', 'dupesBtn', 'logBtn']) $(id).hidden = !isOwner;
  }
  updateStageUi();
  renderCuts();
}

// ♻ Replacements / 🆕 New batch / 📱 Music Find: play a review playlist; rating a song adds it.
const STAGE_BTN = { rep: ['stageRepBtn', '♻ Replacements'], batch: ['stageBatchBtn', '🆕 New batch'], find: ['stageFindBtn', '📱 Music Find'] };
function updateStageUi() {
  for (const [key, [btn, label]] of Object.entries(STAGE_BTN)) {
    const n = (staged[key] || []).length;
    $(btn).hidden = !isOwner || !n;
    // More can wait in the YouTube playlist than are published at a time.
    const total = ((meta.stage || {})[key] || {}).total || 0;
    $(btn).textContent = `${label} (${n.toLocaleString()}${total > n ? ` of ${total.toLocaleString()}` : ''})`;
  }
}
for (const [key, [btn]] of Object.entries(STAGE_BTN)) {
  $(btn).addEventListener('click', () => startQueue((staged[key] || []).slice(), `stage-${key}`));
}

$('signInBtn').addEventListener('click', async () => {
  try {
    if (user) await au.signOut(auth);
    else await au.signInWithPopup(auth, new au.GoogleAuthProvider());
  } catch (e) {
    if (e && e.code !== 'auth/popup-closed-by-user') toast(`Sign-in failed: ${e.code || e.message}`);
  }
});

async function updateVideo(id, patch) {
  const v = byId.get(id);
  if (!v || !isOwner) return;
  if (v.staged) return addStaged(v, patch);
  // Setting a rating during a review run (even to the same value) counts as judged: tick it.
  if (review && !v.r && (review.listened[id] || review.ids.includes(id))) {
    apTicks.set(id, true);
    noteListened(id, 'heard');
    review.listened[id].rated = true; // only songs you rated start ticked
    saveReview();
    if ($('approveDlg').open) renderApprove();
  }
  const next = { ...v, ...patch };
  next.f = withAutoFlairs(normFlairs(next.f), next.d);
  const pairs = [];
  for (const k of ['c', 's', 'f']) {
    if (next[k] !== v[k]) pairs.push([k, next[k]]);
  }
  next.g = normTags(next.g);
  if (next.g.join() !== normTags(v.g).join()) pairs.push(['g', next.g.length ? next.g : fs.deleteField()]);
  if (!pairs.length) return;
  pairs.push(['u', Date.now()]);
  try {
    await writeSongs([v], () => pairs, [newEntry([logItem(v, rateOf(next))])]);
  } catch (e) {
    toast(`Could not save: ${e.code || e.message}`);
  }
}

// A song from a review playlist, rated for the first time: it joins the
// library with p = that playlist, so the userscript's next sync files it into
// its rating's playlist and takes it out of the review playlist. A dead song
// it was staged to replace (z.rep) is dropped from the dead list.
async function addStaged(v, patch) {
  const now = Date.now();
  const d = v.d || Math.round((player.yt && player.id === v.id && player.yt.getDuration && player.yt.getDuration()) || 0);
  const rec = { t: v.t, a: v.a, d, c: patch.c || 'song', s: patch.s || 3, f: withAutoFlairs(normFlairs(patch.f), d), x: now, u: now, p: v.sp };
  const g = normTags(patch.g);
  if (g.length) rec.g = g;
  try {
    const replaced = lib.filter((x) => x.z && x.z.rep === v.id);
    await writeSongs([v, ...replaced], (x) => [[null, x === v ? rec : fs.deleteField()]],
      [newEntry([logItem(v, rateOf(rec), rec), ...replaced.map((x) => logItem(x, '', x))])]);
    toast(`Added to the library as ${'★'.repeat(rec.s)} ${CAT_BY_ID[rec.c].name}${replaced.length ? ' (replaces a dead song)' : ''}.`);
  } catch (e) {
    toast(`Could not save: ${e.code || e.message}`);
  }
}

// Many songs in one write: one update per chunk document. fieldsOf(v) gives
// [[field, value], …]; field null means the whole record (to delete it).
// `entries` go into the transfer log in the same write (see js/log.js).
async function writeSongs(songs, fieldsOf, entries = []) {
  const byChunk = new Map();
  for (const v of songs) {
    const pairs = fieldsOf(v);
    if (!pairs.length) continue;
    const k = chunkDocId(chunkOf(v.id));
    if (!byChunk.has(k)) byChunk.set(k, []);
    for (const [f, val] of pairs) byChunk.get(k).push(f ? new fs.FieldPath('v', v.id, f) : new fs.FieldPath('v', v.id), val);
  }
  if (!byChunk.size && !entries.length) return;
  const batch = fs.writeBatch(db);
  for (const [k, args] of byChunk) batch.update(fs.doc(db, 'library', k), ...args);
  for (const { doc, at, list: add } of packLog(entries)) batch.set(fs.doc(db, 'private', doc), { logAt: at, e: fs.arrayUnion(...add) }, { merge: true });
  await batch.commit();
}

// Delete songs from the library. One still in a YouTube playlist is marked
// (v.del) and hidden at once; the userscript takes it out of that playlist on
// its next sync and then drops the record. Dead songs are out of their
// playlist already, so their record goes straight away. A song still waiting
// for review gets a record just to say so, and leaves the review playlist the
// same way.
async function deleteSongs(ids) {
  const songs = ids.map((id) => byId.get(id)).filter((v) => v && !v.del);
  if (!songs.length || !isOwner) return false;
  const onYt = songs.filter((v) => (v.p || v.staged) && !v.z).length;
  const what = songs.length === 1 ? `"${songs[0].t || songs[0].id}"` : `${songs.length.toLocaleString()} songs`;
  const yt = !onYt ? '' : songs.length === 1
    ? '\n\nIt is also taken out of its YouTube playlist next time YouTube is open with the userscript.'
    : `\n\n${onYt === songs.length ? 'They are' : `${onYt.toLocaleString()} of them are`} also taken out of their YouTube playlists next time YouTube is open with the userscript.`;
  if (!confirm(`Delete ${what} from ${songs.every((v) => v.staged) ? 'the songs to review' : 'the library'}?${yt}`)) return false;
  const now = Date.now();
  try {
    await writeSongs(songs, (v) => (v.staged ? [[null, { t: v.t, a: v.a, d: v.d, c: 'song', s: 0, f: '', p: v.sp, x: now, u: now, del: now }]]
      : v.p && !v.z ? [['del', now]] : [[null, fs.deleteField()]]),
    [newEntry(songs.map((v) => logItem(v, '', v.staged ? null : v)))]);
    for (const v of songs) selected.delete(v.id);
    toast(`Deleted ${what}.`);
    return true;
  } catch (e) {
    toast(`Could not delete: ${e.code || e.message}`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Filter panel
// ---------------------------------------------------------------------------
function buildFilterPanel() {
  const cats = $('catChips');
  cats.replaceChildren(...CATEGORIES.flatMap((c, i) => [
    i === 0 || CATEGORIES[i - 1].group !== c.group ? h('div', { class: 'chip-group' }, c.group) : null,
    h('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(filters.cats.has(c.id)), title: c.hint,
      dataset: { cat: c.id },
      onclick: (e) => { toggle(filters.cats, c.id); e.currentTarget.setAttribute('aria-pressed', String(filters.cats.has(c.id))); changed(); },
    }, h('span', { class: 'cat', 'data-c': c.id }, c.short), c.name, h('span', { class: 'n' }))]).filter(Boolean));

  const stars = $('starChips');
  stars.replaceChildren(...[5, 4, 3, 2, 1].map((n) => h('button', {
    class: 'chip star-chip', type: 'button', 'aria-pressed': String(filters.stars.has(n)), dataset: { star: n },
    onclick: (e) => { toggle(filters.stars, n); e.currentTarget.setAttribute('aria-pressed', String(filters.stars.has(n))); changed(); },
  }, '★'.repeat(n), h('span', { class: 'n' }))));

  seg($('longSeg'), 'long');
  seg($('secSeg'), 'secondary');
  seg($('popSeg'), 'pop');
  seg($('revSeg'), 'reviewed');

  $('q').value = filters.q;
  $('minMin').value = filters.minMin ?? '';
  $('maxMin').value = filters.maxMin ?? '';
  $('sort').value = sortMode;
  $('deadBtn').setAttribute('aria-pressed', String(filters.dead === 'only'));
}
$('deadBtn').addEventListener('click', () => {
  filters.dead = filters.dead === 'only' ? 'hide' : 'only';
  $('deadBtn').setAttribute('aria-pressed', String(filters.dead === 'only'));
  changed();
});
function seg(el, key) {
  const opts = [['any', 'Any'], ['only', 'Only'], ['no', 'Hide']];
  el.replaceChildren(...opts.map(([val, label]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(filters[key] === val),
    onclick: () => {
      filters[key] = val;
      for (const b of el.children) b.setAttribute('aria-checked', String(b.textContent === label));
      changed();
    },
  }, label)));
}
function toggle(set, v) { if (set.has(v)) set.delete(v); else set.add(v); }

let qTimer = null;
$('q').addEventListener('input', () => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { filters.q = $('q').value.trim(); changed(); }, 180);
});
for (const id of ['minMin', 'maxMin']) {
  $(id).addEventListener('change', () => {
    const v = $(id).value.trim();
    filters[id] = v === '' ? null : Math.max(0, Number(v));
    changed();
  });
}
$('sort').addEventListener('change', () => { sortMode = $('sort').value; changed(); });
$('resetBtn').addEventListener('click', () => {
  filters.cats.clear(); filters.stars.clear();
  filters.long = 'any'; filters.secondary = 'any'; filters.pop = 'any';
  filters.minMin = null; filters.maxMin = null; filters.q = '';
  filters.dead = 'hide';
  filters.reviewed = 'any';
  buildFilterPanel();
  changed();
});
$('filtersToggle').addEventListener('click', () => $('filters').classList.toggle('open'));

function changed() {
  history.replaceState(null, '', '#' + filtersToHash(filters, { sort: sortMode !== 'added' ? sortMode : '' }));
  render();
}

function updateCounts() {
  const cat = {};
  const star = {};
  const noCat = { ...filters, cats: null };
  const noStar = { ...filters, stars: null };
  for (const v of lib) {
    if (matches(v, noCat)) cat[v.c] = (cat[v.c] || 0) + 1;
    if (matches(v, noStar)) star[v.s] = (star[v.s] || 0) + 1;
  }
  for (const b of $('catChips').querySelectorAll('[data-cat]')) b.querySelector('.n').textContent = (cat[b.dataset.cat] || 0).toLocaleString();
  for (const b of $('starChips').children) b.querySelector('.n').textContent = (star[b.dataset.star] || 0).toLocaleString();
  $('deadN').textContent = lib.reduce((n, v) => n + (v.z && !v.del ? 1 : 0), 0).toLocaleString();
  const alive = lib.filter((v) => !v.z && !v.del);
  $('revCount').textContent = `(${alive.filter((v) => v.r).length.toLocaleString()} of ${alive.length.toLocaleString()})`;
}

// ---------------------------------------------------------------------------
// List + grid
// ---------------------------------------------------------------------------
// View counts (library/views) are only loaded once you sort by them.
let views = null;
const byViews = () => sortMode.startsWith('views');
async function loadViews() {
  views = new Map();
  try {
    const snap = await fs.getDoc(fs.doc(db, 'library', 'views'));
    views = unpackViews(snap.exists() ? snap.data().v : {});
  } catch (e) {
    views = null; // the next sort by views tries again
    toast(`Could not load the view counts: ${e.code || e.message}`);
    return;
  }
  const alive = lib.filter((v) => !v.z && !v.del);
  const known = alive.filter((v) => views.has(v.id)).length;
  if (known < alive.length * 0.95) {
    toast(`View counts are in for ${known.toLocaleString()} of ${alive.length.toLocaleString()} songs so far; the rest are at the end.`
      + (isOwner ? ' To get them all now: 🧰 Tools → 🗂 Library → 🪦 Check all for dead songs.' : ''), 9000);
  }
  if (byViews()) render({ keep: true });
}
const viewsText = (id) => (byViews() && views && views.has(id)
  ? `${views.get(id).toLocaleString('en', { notation: 'compact' })} view${views.get(id) === 1 ? '' : 's'}` : '');

let list = [];
let rendered = 0;
const PAGE = 120;

function computeList() {
  const sorts = makeSorts({ heard, views: views || undefined, random: randomKey });
  const sort = filters.dead === 'only'
    ? (a, b) => (b.z.at || 0) - (a.z.at || 0) // newest death first
    : sorts[sortMode] || sorts.added;
  return lib.filter((v) => matches(v, filters)).sort(sort);
}

function render({ keep = false } = {}) {
  if (byViews() && !views && lib.length) loadViews();
  list = computeList();
  const count = keep ? Math.max(rendered, PAGE) : PAGE;
  rendered = 0;
  $('grid').replaceChildren();
  const deadView = filters.dead === 'only';
  for (const id of ['playBtn', 'shuffleBtn', 'unheardBtn', 'ytBtn', 'sortBox']) $(id).hidden = deadView;
  $('copyDeadBtn').hidden = !deadView;
  $('revSection').hidden = !isOwner;
  $('reviewBtn').hidden = !isOwner || deadView;
  $('bulkBtn').hidden = !isOwner || deadView;
  updateReviewUi();
  updateSelBar();
  if (!list.length) {
    $('grid').append(h('div', { class: 'empty' }, deadView
      ? 'No dead videos on record.'
      : lib.length ? 'Nothing matches these filters.' : 'The library is empty for now.'));
  }
  renderMore(count);
  updateSummary();
  updateCounts();
}

function renderMore(n = PAGE) {
  const end = Math.min(list.length, rendered + n);
  const frag = document.createDocumentFragment();
  for (let i = rendered; i < end; i++) frag.append(card(list[i]));
  $('grid').append(frag);
  rendered = end;
}
new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting) && rendered < list.length) renderMore();
}, { rootMargin: '800px' }).observe($('sentinel'));

function updateSummary() {
  const secs = list.reduce((t, v) => t + (v.d || 0), 0);
  const hours = Math.round(secs / 360) / 10;
  const now = Date.now();
  const cool = settings.cooldownDays * 86400000;
  const fresh = list.reduce((n, v) => n + (!heard[v.id] || now - heard[v.id] >= cool ? 1 : 0), 0);
  $('summary').replaceChildren(
    `${list.length.toLocaleString()} videos`,
    h('small', {}, `${hours.toLocaleString()} h · ${fresh.toLocaleString()} not heard in ${settings.cooldownDays} days`),
  );
}

function starsEl(v) {
  const wrap = h('div', { class: 'stars', 'aria-label': `${v.s} stars` });
  for (let n = 1; n <= 5; n++) {
    if (isOwner) {
      wrap.append(h('button', {
        type: 'button', class: n <= v.s ? '' : 'off', title: `${n} star${n > 1 ? 's' : ''}`,
        onclick: () => updateVideo(v.id, { s: n }),
      }, '★'));
    } else {
      wrap.append(h('span', { class: n <= v.s ? '' : 'off' }, '★'));
    }
  }
  return wrap;
}

// A video that looks dead to whoever is browsing (blank thumbnail, or the
// player refuses it) is reported once. Anyone may file a report; the owner's
// userscript checks each one from the owner's country before acting on it.
const reported = new Set();
function reportDead(id, why) {
  const v = byId.get(id);
  if (!v || v.z || reported.has(id)) return;
  reported.add(id);
  // Fails quietly when this video is already reported (the rules allow a
  // report to be created, never changed).
  fs.setDoc(fs.doc(db, 'reports', id), { why, at: fs.serverTimestamp() }).catch(() => {});
}
// YouTube answers a missing video's thumbnail with a 120×90 placeholder.
const checkThumb = (id) => (e) => { if (e.currentTarget.naturalWidth === 120) reportDead(id, 'thumb'); };

// Dead songs: where they were, and a search for another upload.
function playlistName(pid, fallback = '') {
  for (const chain of Object.values(meta.buckets || {})) for (const p of chain || []) if (p.id === pid) return p.name;
  return fallback || pid || '';
}
const searchUrl = (v) => `https://www.youtube.com/results?search_query=${encodeURIComponent(`${v.t || ''} ${v.a || ''}`.trim())}`;
const dayStr = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
function deadInfo(v) {
  const z = v.z || {};
  return h('div', { class: 'deadinfo' },
    h('div', {}, `🪦 ${dayStr(z.at)} · ${z.why || 'unavailable'}`, z.rep ? h('span', { title: 'A replacement waits in ♻ Replacements' }, ' · ♻ replacement staged') : null),
    h('div', {}, `was in ${playlistName(z.pl, z.pn) || '?'} · `,
      h('a', { href: searchUrl(v), target: '_blank', rel: 'noopener' }, 'find another upload ↗'), ' · ',
      h('a', { href: ytUrl(v.id), target: '_blank', rel: 'noopener' }, 'old link'),
      isOwner ? [' · ', h('button', { type: 'button', class: 'linkish', onclick: () => deleteSongs([v.id]) }, 'delete record')] : null));
}
$('copyDeadBtn').addEventListener('click', async () => {
  const text = list.map((v) => [dayStr(v.z.at), v.z.why || 'unavailable', playlistName(v.z.pl, v.z.pn),
    v.t || '', v.a || '', ytUrl(v.id)].join(' | ')).join('\n');
  const head = `Dead videos in the Music Library (${list.length}) — date | reason | playlist | title | channel | old link\n`;
  try { await navigator.clipboard.writeText(head + text); toast(`Copied ${list.length} dead videos.`); }
  catch { prompt('Copy the report:', head + text); }
});

function card(v) {
  if (v.z) return deadCard(v);
  const cat = CAT_BY_ID[v.c];
  const f = v.f || '';
  const catEl = isOwner
    ? h('button', { class: 'cat', 'data-c': v.c, type: 'button', title: `${cat ? cat.name : v.c}: change category / flairs`,
      onclick: (e) => { e.stopPropagation(); openMenu(v.id, e.currentTarget); } }, cat ? cat.short : '?')
    : h('span', { class: 'cat', 'data-c': v.c, title: cat ? cat.name : v.c }, cat ? cat.short : '?');
  const pending = isOwner && v.p && plToBucket.size && plToBucket.get(v.p) !== bucketKey(v);
  const playing = queue && queue.ids[queue.i] === v.id;
  const cls = 'card' + (playing ? ' playing' : '') + (selecting ? ' sel-on' : '') + (selecting && selected.has(v.id) ? ' selected' : '');
  return h('article', { class: cls, dataset: { id: v.id },
    onclick: (e) => { if (selecting && !e.target.closest('button, a')) toggleSelect(v.id, e.shiftKey); } },
    h('div', { class: 'thumb', onclick: () => { if (!selecting) playFromList(v.id); }, title: selecting ? 'Select (shift-click: a range)' : 'Play from here' },
      selecting ? h('span', { class: 'pick', 'aria-hidden': 'true' }, '✓') : null,
      h('img', { src: thumb(v.id), alt: '', loading: 'lazy', decoding: 'async', onload: checkThumb(v.id) }),
      catEl,
      pending ? h('span', { class: 'pending', title: `Moves to "${bucketName(bucketKey(v))}" next time YouTube is open with the userscript` }, '⟳') : null,
      h('span', { class: 'flairs' }, FLAIRS.filter((x) => f.includes(x.id)).map((x) => h('span', { class: 'flair', title: x.name }, x.id === 'L' ? 'Long' : '2nd')),
        TAGS.filter((t) => (v.g || []).includes(t.id)).map((t) => h('span', { class: 'flair tag', title: t.hint }, t.name))),
      heard[v.id] ? h('span', { class: 'heard' }, `heard ${ago(heard[v.id])}`) : null,
      h('span', { class: 'dur' }, formatDuration(v.d)),
    ),
    starsEl(v),
    h('div', { class: 'meta' },
      h('div', { class: 'title', title: v.t }, v.t || v.id),
      h('div', { class: 'chan' }, [viewsText(v.id), v.a].filter(Boolean).join(' · ')),
    ),
  );
}

function deadCard(v) {
  const cat = CAT_BY_ID[v.c];
  return h('article', { class: 'card dead', dataset: { id: v.id } },
    h('a', { class: 'thumb', href: searchUrl(v), target: '_blank', rel: 'noopener', title: 'Search YouTube for another upload' },
      h('img', { src: thumb(v.id), alt: '', loading: 'lazy', decoding: 'async' }),
      h('span', { class: 'cat', 'data-c': v.c, title: cat ? cat.name : v.c }, cat ? cat.short : '?'),
      h('span', { class: 'dur' }, formatDuration(v.d)),
    ),
    h('div', { class: 'stars', 'aria-label': `${v.s} stars` },
      [1, 2, 3, 4, 5].map((n) => h('span', { class: n <= v.s ? '' : 'off' }, '★'))),
    h('div', { class: 'meta' },
      h('div', { class: 'title', title: v.t }, v.t || v.id),
      h('div', { class: 'chan' }, v.a || ''),
      deadInfo(v),
    ),
  );
}

function patchCards(id) {
  const v = byId.get(id);
  for (const el of document.querySelectorAll(`.card[data-id="${CSS.escape(id)}"]`)) {
    if (v) el.replaceWith(card(v));
  }
}

// ---------------------------------------------------------------------------
// Owner edit menu
// ---------------------------------------------------------------------------
const menu = $('menu');
function openMenu(id, anchor) {
  const v = byId.get(id);
  if (!v) return;
  const f = v.f || '';
  const longAuto = (v.d || 0) > 15 * 60;
  menu.replaceChildren(
    h('h4', {}, 'Category'),
    h('div', { class: 'cat-grid' }, CATEGORIES.map((c) => h('button', {
      type: 'button', 'aria-pressed': String(v.c === c.id), title: `${c.group}: ${c.hint}`,
      onclick: () => { updateVideo(id, { c: c.id }); closeMenu(); },
    }, h('span', { class: 'cat', 'data-c': c.id }, c.short), c.name))),
    h('h4', {}, 'Flairs'),
    h('div', { class: 'flair-row' }, FLAIRS.map((fl) => h('button', {
      type: 'button', 'aria-pressed': String(f.includes(fl.id)),
      disabled: fl.id === 'L' && longAuto,
      title: fl.id === 'L' && longAuto ? 'Over 15 minutes, so always Long' : fl.hint,
      onclick: () => {
        const nf = f.includes(fl.id) ? f.replace(fl.id, '') : f + fl.id;
        updateVideo(id, { f: nf });
        closeMenu();
      },
    }, fl.name)), TAGS.map((t) => {
      const on = (v.g || []).includes(t.id);
      return h('button', {
        type: 'button', 'aria-pressed': String(on), title: t.hint,
        onclick: () => { updateVideo(id, { g: on ? (v.g || []).filter((x) => x !== t.id) : [...(v.g || []), t.id] }); closeMenu(); },
      }, t.name);
    })),
    h('div', { class: 'menu-foot' },
      h('a', { href: ytUrl(id), target: '_blank', rel: 'noopener' }, 'Open on YouTube ↗'),
      h('button', { type: 'button', class: 'menu-del', onclick: () => { closeMenu(); deleteSongs([id]); } }, '🗑 Delete from library')),
  );
  // Inside an open dialog the menu must live in it, or the dialog covers it.
  const host = document.querySelector('dialog[open]') || document.body;
  if (menu.parentElement !== host) host.append(menu);
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  const hgt = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  menu.style.top = `${r.bottom + hgt + 8 < innerHeight ? r.bottom + 6 : Math.max(8, r.top - hgt - 6)}px`;
}
function closeMenu() { menu.hidden = true; }
document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });
addEventListener('scroll', closeMenu, { passive: true });

// ---------------------------------------------------------------------------
// Player + queue
// ---------------------------------------------------------------------------
let heardLogged = false;
const unplayable = new Set();

const player = new Player($('ytmount'), {
  onTick: (t, dur) => {
    showProgress(t, dur);
    if (dur > 0 && dur !== curDur) { curDur = dur; renderCuts(); }
    showCutHead(t);
    savePos(t);
    // Only while it plays: a song waiting to resume at 3:20 already reports that time.
    if (!heardLogged && player.isPlaying() && (t >= 30 || (dur > 0 && t >= dur * 0.5))) markHeard();
  },
  onEnded: () => { markHeard(); next(); },
  onError: (code) => {
    const id = queue && queue.ids[queue.i];
    if (UNPLAYABLE.has(code) && id) {
      unplayable.add(id);
      reportDead(id, `e${code}`);
      if (moveToEnd(id)) {
        toast('This one can’t play here right now, moved it to the end of the list.');
      } else {
        if (queue.mode === 'review') noteListened(id, 'unplayable');
        toast('This one can’t play outside YouTube, skipping. (Open it on YouTube from its card menu.)');
      }
      setTimeout(next, 1200);
    }
  },
  onState: (s) => onPlayerState(s),
  // Spinning at 0:00 with no error: try the song once more in a fresh player, then move on.
  onStuck: () => {
    if (userPaused) return;
    if (stuckTries++ === 0) { toast('Stuck loading, retrying…'); player.rebuild(); }
    else if (++stuckSongs >= 3) { toast('Several songs in a row would not start. Press ⏯ to try again.'); userPaused = true; }
    else {
      const id = queue && queue.ids[queue.i];
      toast(id && moveToEnd(id) ? 'Still stuck, moved it to the end of the list.' : 'Still stuck, skipping to the next song.');
      next();
    }
  },
});
// The Approve dialog's own player: same volume as the main one.
const apPlayer = new Player($('apMount'));
// A song that will not play goes to the end of the queue, once per queue, so
// it gets another try later. Returns false when it already had that try.
let movedToEnd = new Set();
function moveToEnd(id) {
  if (!queue || movedToEnd.has(id) || queue.ids[queue.i] !== id) return false;
  movedToEnd.add(id);
  if (queue.mode === 'review' && review) {
    requeueReview([id]); // the run keeps its order; the song comes round again at the end
  } else {
    queue.ids.splice(queue.i, 1);
    queue.ids.push(id);
    queue.i--; // next() steps onto the song that slid into this spot
    saveQueue();
  }
  return true;
}
let stuckTries = 0;
let stuckSongs = 0; // in a row; a song that really plays resets it

// Volume lives outside the embed: YouTube's own slider is tiny and only shows on hover.
// Two sets of controls, one volume: the player bar's and the Approve dialog's.
const VOL_CONTROLS = [['volRange', 'muteBtn'], ['apVolRange', 'apMuteBtn']];
let volBeforeMute = settings.volume || 100;
function setVolume(v) {
  settings.volume = v;
  if (v > 0) volBeforeMute = v;
  player.setVolume(v);
  apPlayer.setVolume(v);
  for (const [range, mute] of VOL_CONTROLS) {
    $(range).value = v;
    $(range).style.setProperty('--fill', `${v}%`);
    $(mute).textContent = v === 0 ? '🔇' : v < 50 ? '🔉' : '🔊';
  }
  lsSet(LS.settings, settings);
}
setVolume(settings.volume);
for (const [range, mute] of VOL_CONTROLS) {
  $(range).addEventListener('input', (e) => setVolume(Number(e.target.value)));
  $(range).addEventListener('wheel', (e) => {
    e.preventDefault();
    setVolume(Math.max(0, Math.min(100, settings.volume + (e.deltaY < 0 ? 5 : -5))));
  }, { passive: false });
  $(mute).addEventListener('click', () => setVolume(settings.volume === 0 ? volBeforeMute : 0));
}

// Own progress bar and play/pause state, so they show even when the thumbnail covers YouTube's.
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
let seeking = false;
function showProgress(t, dur) {
  $('seekCur').textContent = clock(t);
  $('seekDur').textContent = clock(dur);
  if (seeking) return;
  const f = dur > 0 ? (t / dur) * 1000 : 0;
  $('seekRange').value = f;
  $('seekRange').style.setProperty('--fill', `${f / 10}%`);
}
$('seekRange').addEventListener('input', (e) => {
  seeking = true;
  $('seekRange').style.setProperty('--fill', `${e.target.value / 10}%`);
});
$('seekRange').addEventListener('change', (e) => {
  seeking = false;
  player.seekFraction(Number(e.target.value) / 1000);
});
function showPlaying(on) {
  $('ppBtn').textContent = on ? '⏸' : '▶';
  $('npPaused').hidden = on || !settings.thumbOnly;
}

// Thumbnail-only: a picture covers the video; the embed keeps playing underneath.
function applyThumbOnly() {
  $('npThumb').hidden = !settings.thumbOnly;
  $('thumbOnly').checked = settings.thumbOnly;
  showPlaying(player.isPlaying());
}
applyThumbOnly();
$('npThumb').addEventListener('click', () => togglePlay());
$('skipCuts').checked = settings.skipCuts;
$('skipCuts').addEventListener('change', (e) => {
  settings.skipCuts = e.target.checked;
  lsSet(LS.settings, settings);
  renderCuts();
});
$('thumbOnly').addEventListener('change', (e) => {
  settings.thumbOnly = e.target.checked;
  lsSet(LS.settings, settings);
  applyThumbOnly();
});

// ---------------------------------------------------------------------------
// Playing on with the screen off / in another app (phones)
//
// Phones pause a page's video when it goes to the background. Two things
// push back: a silent audio loop on this page (it keeps the page counted as
// "playing audio", so it is not frozen, and it puts play/pause/next on the
// lock screen), and a keep-alive that restarts the song when it was paused
// while hidden and not by you. Some browsers still stop it (iOS Safari);
// Brave's "background play" setting covers those cases.
// ---------------------------------------------------------------------------
let userPaused = false;
let revivals = [];
let silent = null;
function silentAudio() {
  if (silent) return silent;
  // 1 s of 8 kHz 8-bit mono silence as a WAV.
  const n = 8000;
  const buf = new Uint8Array(44 + n);
  const dv = new DataView(buf.buffer);
  const str = (o, s) => [...s].forEach((c, i) => buf[o + i] = c.charCodeAt(0));
  str(0, 'RIFF'); dv.setUint32(4, 36 + n, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
  str(36, 'data'); dv.setUint32(40, n, true); buf.fill(128, 44);
  silent = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
  silent.loop = true;
  return silent;
}
function keepAwake(on) {
  const a = silentAudio();
  if (on) a.play().catch(() => {}); else a.pause();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}
function onPlayerState(s) {
  showPlaying(s === 1 || s === 3);
  if (s === 1) { userPaused = false; stuckSongs = 0; keepAwake(true); return; }
  if (s !== 2) return;
  if (!document.hidden) { userPaused = true; keepAwake(false); return; } // paused on the page: that was you
  if (userPaused) return;
  // Paused by the phone while in the background: play on (a few times a minute at most).
  const now = Date.now();
  revivals = revivals.filter((t) => now - t < 60000);
  if (revivals.length >= 6) return;
  revivals.push(now);
  setTimeout(() => { if (!userPaused) player.resume(); }, 400);
}
function togglePlay() {
  if (player.isPlaying()) { userPaused = true; player.pause(); keepAwake(false); }
  else { userPaused = false; player.resume(); keepAwake(true); }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && queue && !$('dock').hidden && !userPaused) {
    setTimeout(() => { if (!userPaused && !player.isPlaying()) player.resume(); }, 800);
  }
});
if ('mediaSession' in navigator) {
  const on = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch { /* unsupported */ } };
  on('play', () => { userPaused = false; player.resume(); keepAwake(true); });
  on('pause', () => { userPaused = true; player.pause(); keepAwake(false); });
  on('nexttrack', () => next());
  on('previoustrack', () => prev());
}
function setNowPlayingMeta(v) {
  if (!('mediaSession' in navigator) || !v) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: v.t || v.id, artist: v.a || '', album: 'Music Library',
      artwork: [{ src: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, sizes: '480x360', type: 'image/jpeg' }],
    });
  } catch { /* older browser */ }
}

function markHeard() {
  const id = queue && queue.ids[queue.i];
  if (!id || heardLogged) return;
  heardLogged = true;
  heard[id] = Date.now();
  lsSet(LS.heard, heard);
  if (queue.mode === 'review') noteListened(id, 'heard');
  patchCards(id);
  updateSummary();
}

const MODE_LABEL = { play: 'In order', shuffle: 'Shuffled', unheard: 'Shuffle unheard', pick: 'From your pick', review: '🎧 Review run',
  'stage-rep': '♻ Replacements', 'stage-batch': '🆕 New batch', 'stage-find': '📱 Music Find' };
function startQueue(ids, mode, i = 0) {
  if (!ids.length) { toast('Nothing to play with these filters.'); return; }
  queue = { ids, i, mode, hash: filtersToHash(filters, { sort: sortMode !== 'added' ? sortMode : '' }) };
  movedToEnd = new Set();
  saveQueue();
  playCurrent();
}
function saveQueue() { lsSet(LS.queue, queue); }

// Where in the song you are, every few seconds, so a reopened tab resumes there.
let posSavedAt = 0;
function savePos(t) {
  const id = queue && queue.ids[queue.i];
  if (!id || $('dock').hidden || Date.now() - posSavedAt < 4000) return;
  posSavedAt = Date.now();
  lsSet(LS.pos, { id, t: Math.floor(t) });
}

// Reopened tab: the last queue comes back on the song you were at, paused
// (browsers do not let a page start sound by itself). ▶ carries on.
let restored = false;
function restoreQueue() {
  if (restored || !queue || queue.closed) return;
  const id = queue.ids[queue.i];
  if (!id || !byId.has(id)) return; // wait until its record has loaded
  restored = true;
  const pos = lsGet(LS.pos, null);
  playCurrent({ cue: true, start: pos && pos.id === id ? pos.t : 0 });
  toast(`Picked up where you left off (${MODE_LABEL[queue.mode] || 'queue'}). Press ▶ to carry on.`, 5000);
}

let reviewPlaying = null; // the review song on now, to requeue if left before it counts as heard
function playCurrent({ cue = false, start = 0 } = {}) {
  const id = queue && queue.ids[queue.i];
  if (!id) return;
  restored = true; // a queue is on: nothing to bring back any more
  if (queue.mode === 'review' && review && reviewPlaying && reviewPlaying !== id &&
      !review.listened[reviewPlaying] && !reviewDone(reviewPlaying) &&
      queue.ids.lastIndexOf(reviewPlaying) <= queue.i) {
    requeueReview([reviewPlaying]); // skipped: it comes round again later in the run
  }
  reviewPlaying = queue.mode === 'review' ? id : null;
  $('dock').hidden = false;
  document.body.style.setProperty('--dock-h', `${$('dock').offsetHeight}px`);
  heardLogged = false;
  userPaused = cue;
  stuckTries = 0;
  const v = byId.get(id);
  curDur = 0;
  // A cut from the very start: begin where it ends.
  const cuts = songCuts(v);
  player.setCuts(cuts);
  const intro = cuts.find(([a, b]) => a === 0 && start < b);
  if (intro) start = intro[1];
  if (cue) { player.cue(id, start); showPlaying(false); } else { player.play(id, start); keepAwake(true); }
  $('npTitle').textContent = v ? v.t : id;
  $('npThumb').src = `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  setNowPlayingMeta(v || { id });
  const cat = v && CAT_BY_ID[v.c];
  $('npMeta').textContent = v ? `${v.a || ''} · ${cat ? cat.name : ''} · ${'★'.repeat(v.s || 0)} · ${formatDuration(v.d)}` : '';
  $('modeLabel').textContent = `${MODE_LABEL[queue.mode] || ''} · ${queue.i + 1} / ${queue.ids.length}`;
  document.title = `${v ? v.t : id} · Music Library`;
  if (queue.mode === 'review' && review) review.i = queue.i; // noted as "heard" once enough of it has played
  renderNpRate();
  renderCuts();
  for (const el of document.querySelectorAll('.card.playing')) el.classList.remove('playing');
  for (const el of document.querySelectorAll(`.card[data-id="${CSS.escape(id)}"]`)) el.classList.add('playing');
  refreshQueueList();
}
function next() {
  if (!queue) return;
  let i = queue.i + 1;
  // A review run plays each song once: skip ones approved or dead meanwhile.
  if (queue.mode === 'review') {
    while (i < queue.ids.length && (reviewDone(queue.ids[i]) || queue.ids[i] === queue.ids[queue.i])) i++;
  }
  if (i < queue.ids.length) { queue.i = i; saveQueue(); playCurrent(); }
  else toast(queue.mode === 'review' ? 'End of the review run. Approve what you heard with ✅.' : 'End of the list.');
}
function prev() {
  if (!queue || queue.i === 0) return;
  queue.i--; saveQueue(); playCurrent();
}
function refreshQueueList() {
  const ol = $('queueList');
  if (ol.hidden || !queue) return;
  const start = queue.i;
  ol.replaceChildren(...queue.ids.slice(start, start + 50).map((id, k) => {
    const v = byId.get(id);
    return h('li', { class: k === 0 ? 'cur' : '', onclick: () => { queue.i = start + k; saveQueue(); playCurrent(); } },
      h('span', { class: 'qn' }, `${start + k + 1}.`), v ? `${v.t} — ${v.a || ''}` : id);
  }));
}

function playFromList(id) {
  const ids = list.map((v) => v.id);
  startQueue(ids, 'pick', Math.max(0, ids.indexOf(id)));
}
$('playBtn').addEventListener('click', () => startQueue(list.map((v) => v.id), 'play'));
$('shuffleBtn').addEventListener('click', () => startQueue(shuffle(list.map((v) => v.id)), 'shuffle'));
$('unheardBtn').addEventListener('click', () => {
  const { order, fresh } = shuffleUnheard(list.map((v) => v.id), heard, { cooldownDays: settings.cooldownDays });
  if (!fresh) toast(`Everything here was heard in the last ${settings.cooldownDays}+ days; playing the longest-ago first.`);
  startQueue(order, 'unheard');
});
$('ytBtn').addEventListener('click', () => {
  const ids = (queue && !$('dock').hidden ? queue.ids.slice(queue.i) : list.map((v) => v.id)).slice(0, 50);
  if (!ids.length) return;
  window.open(`https://www.youtube.com/watch_videos?video_ids=${ids.join(',')}`, '_blank', 'noopener');
});
$('shareBtn').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#${filtersToHash(filters, { sort: sortMode !== 'added' ? sortMode : '' })}`;
  try { await navigator.clipboard.writeText(url); toast('Link copied. Anyone with it sees these filters.'); }
  catch { prompt('Copy this link:', url); }
});

// ---------------------------------------------------------------------------
// Review run (owner): the chosen songs shuffled once, each played once, kept
// in this browser. Whatever has played waits in "listened" until approved;
// approving writes v.r (the date) to the library, which ends its review.
// ---------------------------------------------------------------------------
let review = lsGet(LS.review, null); // { ids, i, listened: { id: { k, t } } }
const saveReview = () => lsSet(LS.review, review);
const apTicks = new Map(); // id → ticked in the Approve dialog
// Tick / untick, kept in the saved run so it survives a reload.
function setTick(id, on) {
  apTicks.set(id, on);
  if (review && review.listened[id]) review.listened[id].rated = on;
}
// Put songs back at the end of the run, to hear them again later.
function requeueReview(ids) {
  for (const id of ids) { delete review.listened[id]; apTicks.delete(id); review.ids.push(id); }
  if (queue && queue.mode === 'review') { queue.ids = review.ids.slice(); saveQueue(); }
  saveReview();
}
// Older versions saved skipped songs as "skipped"; send those back into the run.
if (review) {
  const skipped = Object.keys(review.listened).filter((id) => review.listened[id].k === 'skipped');
  if (skipped.length) requeueReview(skipped);
}
const reviewDone = (id) => { const v = byId.get(id); return !v || !!v.r || !!v.z || !!v.del; };
function reviewLeft() {
  if (!review) return 0;
  let n = 0;
  for (let k = review.i; k < review.ids.length; k++) if (!reviewDone(review.ids[k]) && !review.listened[review.ids[k]]) n++;
  return n;
}
function noteListened(id, k) {
  if (!review || !isOwner) return;
  const rank = { skipped: 0, unplayable: 1, heard: 2 };
  const old = review.listened[id];
  if (old && rank[old.k] >= rank[k]) return;
  review.listened[id] = { k, t: Date.now() };
  saveReview();
  updateReviewUi();
}
function pendingApprovals() {
  if (!review) return [];
  return Object.entries(review.listened)
    .filter(([id, x]) => x.k !== 'skipped' && byId.has(id) && !reviewDone(id))
    .sort((a, b) => b[1].t - a[1].t);
}
function updateReviewUi() {
  if (!isOwner) { $('approveBtn').hidden = true; return; }
  const n = pendingApprovals().length;
  $('approveBtn').hidden = !n;
  $('approveBtn').textContent = `✅ Approve (${n})`;
  const left = reviewLeft();
  $('reviewBtn').textContent = review && left ? `🎧 Continue review (${left.toLocaleString()} left)` : '🎧 Review run';
}

$('reviewBtn').addEventListener('click', () => {
  if (review && reviewLeft() && confirm(`Continue your review run? ${reviewLeft().toLocaleString()} songs are left.\n\nOK = continue, Cancel = start a new run from the songs shown now.`)) {
    startQueue(review.ids, 'review', Math.max(0, review.i));
    return;
  }
  const ids = shuffle(list.filter((v) => !v.r && !v.z).map((v) => v.id));
  if (!ids.length) { toast('Every song shown here is already approved.'); return; }
  // Songs heard but not approved yet stay waiting for approval.
  review = { ids, i: 0, listened: review ? Object.fromEntries(pendingApprovals()) : {}, startedAt: Date.now() };
  saveReview();
  startQueue(ids, 'review', 0);
  toast(`Review run: ${ids.length.toLocaleString()} songs, shuffled, each played once.`);
});

// The playing song's rating, editable while it plays (owner).
function renderNpRate() {
  const box = $('npRate');
  const id = queue && queue.ids[queue.i];
  const v = id && byId.get(id);
  if (!isOwner || !v) { box.hidden = true; return; }
  // Every category, the current one highlighted: one click changes it.
  // One box per group (Vocal / Instrumental / Misc), tags in a fourth box.
  const box4 = (name, kids) => h('div', { class: 'np-box', dataset: { box: name } }, kids);
  const grid = h('div', { class: 'np-grid' }, ['Vocal', 'Instrumental', 'Misc'].map((g) => box4(g,
    CATEGORIES.filter((c) => c.group === g).map((c) => h('button', {
      type: 'button', class: 'np-cat', 'aria-pressed': String(v.c === c.id), title: `${c.group}: ${c.hint}`,
      onclick: () => { if (v.c !== c.id) updateVideo(v.id, { c: c.id }); },
    }, h('span', { class: 'cat', 'data-c': c.id }, c.short), c.name)))));
  // Flairs and tags as toggles, highlighted when on (same rules as the menu).
  const f = v.f || '';
  const longAuto = (v.d || 0) > 15 * 60;
  if (!v.staged) grid.append(box4('Tags', [
    ...FLAIRS.map((fl) => h('button', {
      type: 'button', class: 'np-cat', 'aria-pressed': String(f.includes(fl.id) || (fl.id === 'L' && longAuto)), disabled: fl.id === 'L' && longAuto,
      title: fl.id === 'L' && longAuto ? 'Over 15 minutes, so always Long' : fl.hint,
      onclick: () => updateVideo(v.id, { f: f.includes(fl.id) ? f.replace(fl.id, '') : f + fl.id }),
    }, fl.name)),
    ...TAGS.map((t) => {
      const on = (v.g || []).includes(t.id);
      return h('button', { type: 'button', class: 'np-cat', 'aria-pressed': String(on), title: t.hint,
        onclick: () => updateVideo(v.id, { g: on ? (v.g || []).filter((x) => x !== t.id) : [...(v.g || []), t.id] }) }, t.name);
    })]));
  const cats = h('div', { class: 'np-cats' }, grid);
  const more = h('button', { class: 'np-approve', type: 'button', title: 'Open on YouTube, delete',
    onclick: (e) => { e.stopPropagation(); openMenu(v.id, e.currentTarget); } }, '⋯');
  if (v.staged) {
    const dead = lib.find((x) => x.z && x.z.rep === v.id);
    box.replaceChildren(
      starsEl(v),
      h('button', { class: 'np-approve', type: 'button', title: 'Not for the library: take it out of the review playlist',
        onclick: async () => { if (await deleteSongs([v.id])) next(); } }, '✕ Not this one'),
      h('span', { class: 'np-flairs' }, dead ? `replaces "${dead.t}" · ` : '', 'not in the library yet: pick a category or stars'),
      more, cats);
    box.hidden = false;
    return;
  }
  box.replaceChildren(...[
    starsEl(v),
    h('button', { class: v.r ? 'np-ok np-approve on' : 'np-approve', type: 'button', 'aria-pressed': String(!!v.r),
      title: v.r ? `Approved ${dayStr(v.r)}. Click to unapprove.` : 'Approve this rating as it is',
      onclick: () => setApproved(v.id, !v.r) }, v.r ? '✓ Approved' : '✅ Approve'),
    more, cats,
  ]);
  box.hidden = false;
}
// One-click approve / unapprove of a single song (the playing one).
async function setApproved(id, on) {
  if (!isOwner || !byId.has(id)) return;
  try {
    await fs.updateDoc(fs.doc(db, 'library', chunkDocId(chunkOf(id))),
      new fs.FieldPath('v', id, 'r'), on ? Date.now() : fs.deleteField());
    if (on && review && review.listened[id]) { delete review.listened[id]; apTicks.delete(id); saveReview(); }
    updateReviewUi();
  } catch (e) {
    toast(`Could not save: ${e.code || e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Cut parts (v.k): stretches of a song the player skips, for everyone. The
// owner marks them in the ✂ editor under the seek bar: drag from its left
// edge to cut the intro, from its right edge to cut the ending, or across
// the middle to cut a part out. A cut's edges drag to adjust it, its middle
// moves it. Or press ✂ Split at the spots you want and click the piece
// between them (or before the first / after the last) to cut it. Each
// change is saved as soon as you let go.
// ---------------------------------------------------------------------------
let curDur = 0; // the playing song's length as the player reports it
let cutOpen = false;
let cutDrag = null; // the drag in progress
let splits = { id: null, ts: [] }; // ✂ Split marks on the playing song (not saved)
const clockD = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
function playingSong() {
  const id = queue && queue.ids[queue.i];
  return (id && byId.get(id)) || null;
}
function durOf(v) { return curDur || (v && v.d) || 0; }
function songSplits(v) { return v && splits.id === v.id ? splits.ts : []; }
// The pieces the split marks divide the song into: [[start, end], …].
function splitPieces(v) {
  const b = [0, ...songSplits(v), durOf(v)];
  return b.slice(1).map((e, k) => [b[k], e]);
}
function songCuts(v) { return v ? normCuts(cutPairs(v.k), durOf(v)) : []; }
const pct = (t, dur) => `${Math.max(0, Math.min(100, (t / dur) * 100))}%`;

function renderCuts() {
  const v = playingSong();
  const dur = durOf(v);
  const cuts = cutDrag ? cutDrag.draft : songCuts(v);
  if (!cutDrag) player.setCuts(cuts);
  player.cutMode = cutDrag ? 'off' : cutOpen ? 'edit' : settings.skipCuts ? 'skip' : 'off';
  // Marks on the seek bar, for everyone.
  $('seekCuts').replaceChildren(...(dur > 0 ? cuts : []).map(([a, b]) =>
    h('span', { style: `left:${pct(a, dur)};width:calc(${pct(b - a, dur)})` })));
  // The editor, for the owner.
  const can = isOwner && !!v && !v.staged;
  $('cutBtn').hidden = !can;
  $('cutBtn').setAttribute('aria-pressed', String(cutOpen && can));
  $('cutBtn').textContent = cuts.length ? `✂ Cuts (${cuts.length})` : '✂ Cut';
  const show = cutOpen && can;
  if ($('cutEditor').hidden === show) {
    $('cutEditor').hidden = !show;
    document.body.style.setProperty('--dock-h', `${$('dock').offsetHeight}px`);
  }
  if (!show) return;
  const sp = dur > 0 ? songSplits(v) : [];
  $('cutBar').classList.toggle('has-splits', sp.length > 0);
  $('cutBar').replaceChildren(
    ...(sp.length ? splitPieces(v) : []).map(([a, b]) =>
      h('div', { class: 'cut-piece', style: `left:${pct(a, dur)};width:${pct(b - a, dur)}`, title: `Click to cut ${clockD(a)} – ${clockD(b)}` })),
    ...(dur > 0 ? cuts : []).map(([a, b], i) =>
    h('div', { class: 'cut-seg', dataset: { i }, style: `left:${pct(a, dur)};width:${pct(b - a, dur)}`, title: `${clockD(a)} – ${clockD(b)}` },
      h('span', { class: 'cut-h', dataset: { edge: 'a' } }), h('span', { class: 'cut-h', dataset: { edge: 'b' } }))),
    ...sp.map((t) => h('div', { class: 'cut-split', style: `left:${pct(t, dur)}` })),
    h('div', { id: 'cutHead', class: 'cut-head' }));
  showCutHead();
  if (cutDrag) return; // the list and totals follow once you let go
  const cut = cuts.reduce((n, [a, b]) => n + b - a, 0);
  $('cutList').replaceChildren(
    dur > 0 ? h('span', { class: 'muted' }, cuts.length ? `Plays ${clock(dur - cut)} of ${clock(dur)}` : 'Nothing cut yet') : 'Loading…',
    ...cuts.map((c, i) => h('span', { class: 'cut-chip' },
      h('button', { type: 'button', class: 'linkish plain', title: 'Hear this cut', onclick: () => previewCut(c) },
        `${clockD(c[0])} – ${c[1] >= dur ? 'end' : clockD(c[1])}`),
      h('button', { type: 'button', class: 'linkish', title: 'Remove this cut',
        onclick: () => saveCuts(v.id, cuts.filter((_, k) => k !== i)) }, '✕'))),
    sp.length ? h('span', { class: 'cut-chip' }, `${sp.length} split${sp.length > 1 ? 's' : ''}: click a piece to cut it`,
      h('button', { type: 'button', class: 'linkish', title: 'Remove the split marks',
        onclick: () => { splits = { id: null, ts: [] }; renderCuts(); } }, '✕')) : '');
}
function showCutHead(t) {
  const el = $('cutHead');
  const dur = durOf(playingSong());
  if (!el || !(dur > 0)) return;
  if (t == null) t = player.yt && player.yt.getCurrentTime ? player.yt.getCurrentTime() || 0 : 0;
  el.style.left = pct(t, dur);
}
// Play into a cut so you hear the join: a couple of seconds before it, or
// from its end when it starts at 0:00.
function previewCut([a, b]) {
  player.seekTo(a === 0 ? b : a - 2);
  if (!player.isPlaying()) { userPaused = false; player.resume(); }
}
async function saveCuts(id, cuts) {
  const v = byId.get(id);
  if (!v || !isOwner || v.staged) return;
  const flat = flatCuts(normCuts(cuts, durOf(v)));
  if (flat.join() === (v.k || []).join()) { renderCuts(); return; }
  v.k = flat; // shown straight away; the snapshot confirms it
  renderCuts();
  try {
    await fs.updateDoc(fs.doc(db, 'library', chunkDocId(chunkOf(id))),
      new fs.FieldPath('v', id, 'k'), flat.length ? flat : fs.deleteField());
  } catch (e) {
    toast(`Could not save the cut: ${e.code || e.message}`);
  }
}

$('cutBtn').addEventListener('click', () => { cutOpen = !cutOpen; renderCuts(); });
$('splitBtn').addEventListener('click', () => {
  const v = playingSong();
  const dur = durOf(v);
  if (!v || !(dur > 0) || !player.yt || !player.yt.getCurrentTime) return;
  const t = Math.round((player.yt.getCurrentTime() || 0) * 10) / 10;
  if (splits.id !== v.id) splits = { id: v.id, ts: [] };
  if (t < 0.5 || t > dur - 0.5 || splits.ts.some((x) => Math.abs(x - t) < 0.5)) return;
  splits.ts = [...splits.ts, t].sort((a, b) => a - b);
  renderCuts();
});
$('cutBar').addEventListener('pointerdown', (e) => {
  const v = playingSong();
  const dur = durOf(v);
  if (!v || !(dur > 0) || e.button !== 0 || !isOwner) return;
  e.preventDefault();
  const bar = $('cutBar');
  bar.setPointerCapture(e.pointerId);
  const rect = bar.getBoundingClientRect();
  const tAt = (x) => Math.max(0, Math.min(dur, ((x - rect.left) / rect.width) * dur));
  const cuts = songCuts(v);
  const seg = e.target.closest('.cut-seg');
  const i = seg ? Number(seg.dataset.i) : -1;
  let t0 = tAt(e.clientX);
  const tClick = t0;
  // Grabbing the bar's very edge starts the cut exactly at 0:00 or the end.
  if (!seg && e.clientX - rect.left < 14) t0 = 0;
  else if (!seg && rect.right - e.clientX < 14) t0 = dur;
  cutDrag = { id: v.id, dur, tAt, cuts, i, t0, x0: e.clientX, tClick, moved: false, kind: e.target.dataset.edge || (i >= 0 ? 'move' : 'new'), draft: cuts, seekAt: 0 };
  renderCuts();
});
$('cutBar').addEventListener('pointermove', (e) => {
  const d = cutDrag;
  if (!d) return;
  if (Math.abs(e.clientX - d.x0) > 3) d.moved = true;
  if (!d.moved) return;
  const t = d.tAt(e.clientX);
  const list = d.cuts.slice();
  let at = t; // where the player goes, so you hear the spot you are on
  if (d.kind === 'new') list.push([d.t0, t]);
  else if (d.kind === 'a') list[d.i] = [t, d.cuts[d.i][1]];
  else if (d.kind === 'b') list[d.i] = [d.cuts[d.i][0], t];
  else {
    const [a, b] = d.cuts[d.i];
    const start = Math.max(0, Math.min(d.dur - (b - a), a + t - d.t0));
    list[d.i] = [start, start + b - a];
    at = start;
  }
  d.edited = list[d.kind === 'new' ? list.length - 1 : d.i];
  d.draft = normCuts(list, d.dur);
  renderCuts();
  $('cutInfo').textContent = clockD(at);
  if (Date.now() - d.seekAt > 150) { d.seekAt = Date.now(); player.seekTo(at); showCutHead(at); }
});
function endCutDrag(e) {
  const d = cutDrag;
  if (!d) return;
  cutDrag = null;
  $('cutInfo').textContent = '';
  if (!d.moved) {
    // A click: on a cut, hear it; on a split piece, cut it; elsewhere, jump there.
    const v = byId.get(d.id);
    const piece = d.i < 0 && songSplits(v).length && splitPieces(v).find(([a, b]) => d.tClick >= a && d.tClick < b);
    if (d.i >= 0) previewCut(d.cuts[d.i]);
    else if (piece) {
      saveCuts(d.id, [...d.cuts, piece]);
      const c = songCuts(byId.get(d.id)).find(([a, b]) => piece[0] >= a && piece[1] <= b);
      if (c) previewCut(c);
    } else player.seekTo(d.t0);
    renderCuts();
    return;
  }
  if (e.type === 'pointercancel') { renderCuts(); return; }
  saveCuts(d.id, d.draft);
  // Hear the join of the cut you just made or changed.
  const mid = (Math.min(...d.edited) + Math.max(...d.edited)) / 2;
  const c = d.draft.find(([a, b]) => mid >= a && mid <= b);
  if (c) previewCut(c);
}
$('cutBar').addEventListener('pointerup', endCutDrag);
$('cutBar').addEventListener('pointercancel', endCutDrag);

// Approve dialog
function renderApprove() {
  const items = pendingApprovals();
  for (const [id, x] of items) if (!apTicks.has(id)) apTicks.set(id, !!x.rated);
  const note = { unplayable: 'could not play here', heard: '' };
  const shown = $('apHideTicked').checked ? items.filter(([id]) => !apTicks.get(id)) : items;
  $('apList').replaceChildren(...shown.map(([id, x]) => {
    const v = byId.get(id);
    const cat = CAT_BY_ID[v.c];
    const box = h('input', { type: 'checkbox', checked: apTicks.get(id) || null,
      onchange: (e) => { setTick(id, e.currentTarget.checked); saveReview(); if ($('apHideTicked').checked) renderApprove(); else countApprove(); } });
    const on = apPreviewId === id;
    return h('li', { class: on ? 'previewing' : '' },
      box,
      h('button', { class: 'ap-play', type: 'button', 'aria-pressed': String(on),
        title: on ? 'Stop' : 'Play it again here', onclick: () => apPreview(on ? null : id) }, on ? '■' : '▶'),
      h('img', { src: thumb(id), alt: '', loading: 'lazy' }),
      h('div', { class: 'ap-text' },
        h('div', { class: 'title', title: v.t }, v.t || id),
        h('div', { class: 'chan' }, [v.a || '', note[x.k] ? ` · ${note[x.k]}` : ''].join(''))),
      h('button', { class: 'cat', 'data-c': v.c, type: 'button', title: 'Change category / flairs',
        onclick: (e) => { e.stopPropagation(); openMenu(id, e.currentTarget); } }, cat ? cat.short : '?'),
      starsEl(v));
  }));
  countApprove();
}
function countApprove() {
  const items = pendingApprovals();
  const n = items.filter(([id]) => apTicks.get(id)).length;
  $('apCount').textContent = `${n} of ${items.length} ticked`;
  $('apGo').textContent = `Approve ticked (${n})`;
  $('apGo').disabled = !n;
}
// Listen to a song again from the Approve dialog. One embed above the list,
// so a re-render (after a rating change) does not restart it.
let apPreviewId = null;
function apPreview(id) {
  apPreviewId = id;
  const v = id && byId.get(id);
  $('apPreview').hidden = !v;
  if (v) {
    if (player.isPlaying()) { userPaused = true; player.pause(); keepAwake(false); }
    apPlayer.play(id);
    $('apPreviewTitle').textContent = `${v.t || id} — ${v.a || ''}`;
  } else {
    apPlayer.stop();
  }
  renderApprove();
}
$('apPreviewStop').addEventListener('click', () => apPreview(null));
$('approveDlg').addEventListener('close', () => { if (apPreviewId) apPreview(null); });
$('approveBtn').addEventListener('click', () => { renderApprove(); $('approveDlg').showModal(); });
$('apHideTicked').addEventListener('change', renderApprove);
$('apAll').addEventListener('click', () => { for (const [id] of pendingApprovals()) setTick(id, true); saveReview(); renderApprove(); });
$('apNone').addEventListener('click', () => { for (const [id] of pendingApprovals()) setTick(id, false); saveReview(); renderApprove(); });
$('apBack').addEventListener('click', () => {
  const back = pendingApprovals().filter(([id]) => !apTicks.get(id)).map(([id]) => id);
  if (!back.length) { toast('Nothing unticked.'); return; }
  requeueReview(back);
  renderApprove();
  updateReviewUi();
  toast(`${back.length} song${back.length === 1 ? '' : 's'} will come round again later in the run.`);
});
$('apGo').addEventListener('click', async () => {
  const ids = pendingApprovals().map(([id]) => id).filter((id) => apTicks.get(id));
  if (!ids.length || !isOwner) return;
  $('apGo').disabled = true;
  const now = Date.now();
  const byChunk = new Map();
  for (const id of ids) {
    const c = chunkDocId(chunkOf(id));
    if (!byChunk.has(c)) byChunk.set(c, []);
    byChunk.get(c).push(id);
  }
  try {
    const batch = fs.writeBatch(db);
    for (const [c, part] of byChunk) {
      batch.update(fs.doc(db, 'library', c), ...part.flatMap((id) => [new fs.FieldPath('v', id, 'r'), now]));
    }
    await batch.commit();
    for (const id of ids) { delete review.listened[id]; apTicks.delete(id); }
    saveReview();
    toast(`Approved ${ids.length} song${ids.length === 1 ? '' : 's'}.`);
    renderApprove();
    updateReviewUi();
    if (!pendingApprovals().length) $('approveDlg').close();
  } catch (e) {
    toast(`Could not save: ${e.code || e.message}`);
  }
  countApprove();
});

// ---------------------------------------------------------------------------
// Bulk edit (owner). "✏️ Bulk edit" turns on selecting: click cards (shift-click
// for a range), "Select all shown" takes every song the filters match, and
// "By channel…" adds whole channels. The selection survives filter changes,
// so criteria can be combined. Then change stars / category / flairs, approve
// or delete them all at once. Approvals are kept by edits.
// ---------------------------------------------------------------------------
let selecting = false;
const selected = new Set();
let lastPicked = null;
const selSongs = () => [...selected].map((id) => byId.get(id)).filter((v) => v && !v.z && !v.del);

function setSelecting(on) {
  selecting = on;
  if (!on) { selected.clear(); lastPicked = null; }
  $('bulkBtn').setAttribute('aria-pressed', String(on));
  render({ keep: true });
  updateSelBar();
}
function paintSel(id) {
  for (const el of document.querySelectorAll(`.card[data-id="${CSS.escape(id)}"]`)) el.classList.toggle('selected', selected.has(id));
}
function toggleSelect(id, range) {
  const on = !selected.has(id);
  let ids = [id];
  if (range && lastPicked) {
    const a = list.findIndex((v) => v.id === lastPicked);
    const b = list.findIndex((v) => v.id === id);
    if (a >= 0 && b >= 0) ids = list.slice(Math.min(a, b), Math.max(a, b) + 1).map((v) => v.id);
  }
  for (const x of ids) { if (on) selected.add(x); else selected.delete(x); paintSel(x); }
  lastPicked = id;
  updateSelBar();
}

$('bkStars').replaceChildren(h('option', { value: '' }, 'no change'), ...[5, 4, 3, 2, 1].map((n) => h('option', { value: n }, '★'.repeat(n))));
$('bkCat').replaceChildren(h('option', { value: '' }, 'no change'), ...CATEGORIES.map((c) => h('option', { value: c.id }, c.name)));
$('bkFlairs').replaceChildren(...FLAIRS.map((fl) => h('label', { class: 'field-inline', title: fl.hint }, fl.name,
  h('select', { id: `bkF${fl.id}`, onchange: () => updateSelBar() },
    h('option', { value: '' }, 'no change'), h('option', { value: 'add' }, 'add'), h('option', { value: 'remove' }, 'remove')))),
  ...TAGS.map((t) => h('label', { class: 'field-inline', title: t.hint }, t.name,
    h('select', { id: `bkT${t.id}`, onchange: () => updateSelBar() },
      h('option', { value: '' }, 'no change'), h('option', { value: 'add' }, 'add'), h('option', { value: 'remove' }, 'remove')))));

// The fields a song's edit would change ([] when it already matches).
function bulkPatch(v, now) {
  const s = Number($('bkStars').value) || 0;
  const c = $('bkCat').value;
  const pairs = [];
  if (s && v.s !== s) pairs.push(['s', s]);
  if (c && v.c !== c) pairs.push(['c', c]);
  let f = normFlairs(v.f);
  for (const fl of FLAIRS) {
    const op = $(`bkF${fl.id}`).value;
    if (op === 'add') f += fl.id;
    if (op === 'remove') f = f.replace(fl.id, '');
  }
  f = withAutoFlairs(f, v.d); // Long stays on anything over 15 minutes
  if (f !== normFlairs(v.f)) pairs.push(['f', f]);
  let g = normTags(v.g);
  for (const t of TAGS) {
    const op = $(`bkT${t.id}`).value;
    if (op === 'add') g = normTags([...g, t.id]);
    if (op === 'remove') g = g.filter((x) => x !== t.id);
  }
  if (g.join() !== normTags(v.g).join()) pairs.push(['g', g.length ? g : fs.deleteField()]);
  if (pairs.length) pairs.push(['u', now]);
  return pairs;
}

function updateSelBar() {
  const bar = $('selBar');
  bar.hidden = !(selecting && isOwner && filters.dead !== 'only');
  if (bar.hidden) return;
  const songs = selSongs();
  const shownIds = new Set(list.map((v) => v.id));
  const hidden = songs.filter((v) => !shownIds.has(v.id)).length;
  const stars = {};
  for (const v of songs) stars[v.s] = (stars[v.s] || 0) + 1;
  const mix = Object.keys(stars).sort().reverse().map((k) => `${k}★ ${stars[k].toLocaleString()}`).join(', ');
  $('selCount').textContent = `${songs.length.toLocaleString()} selected` + (songs.length ? ` (${mix})` : '');
  $('selHidden').textContent = hidden ? `${hidden.toLocaleString()} of them not shown with these filters` : '';
  $('selAll').textContent = `Select all shown (${list.length.toLocaleString()})`;
  const n = songs.filter((v) => bulkPatch(v, 0).length).length;
  $('bkGo').textContent = `Change ${n.toLocaleString()}`;
  $('bkGo').disabled = !n;
  const toApprove = songs.filter((v) => !v.r).length;
  $('selApprove').textContent = `✅ Approve ${toApprove.toLocaleString()}`;
  $('selApprove').disabled = !toApprove;
  const toUnreview = songs.filter((v) => v.r).length;
  $('selUnreview').textContent = `↺ Unreview ${toUnreview.toLocaleString()}`;
  $('selUnreview').disabled = !toUnreview;
  $('selDelete').textContent = `🗑 Delete ${songs.length.toLocaleString()}`;
  $('selDelete').disabled = !songs.length;
}

$('bulkBtn').addEventListener('click', () => setSelecting(!selecting));
$('selDone').addEventListener('click', () => setSelecting(false));
$('selAll').addEventListener('click', () => { for (const v of list) { selected.add(v.id); paintSel(v.id); } updateSelBar(); });
$('selNone').addEventListener('click', () => { const was = [...selected]; selected.clear(); for (const id of was) paintSel(id); updateSelBar(); });
for (const id of ['bkStars', 'bkCat']) $(id).addEventListener('change', updateSelBar);
$('bkGo').addEventListener('click', async () => {
  const now = Date.now();
  const songs = selSongs().filter((v) => bulkPatch(v, now).length);
  if (!songs.length || !isOwner) return;
  const parts = [$('bkStars').value && '★'.repeat(Number($('bkStars').value)), $('bkCat').value && CAT_BY_ID[$('bkCat').value].name,
    ...FLAIRS.map((fl) => $(`bkF${fl.id}`).value && `${$(`bkF${fl.id}`).value} ${fl.name}`),
    ...TAGS.map((t) => $(`bkT${t.id}`).value && `${$(`bkT${t.id}`).value} ${t.name}`)].filter(Boolean);
  if (!confirm(`Change ${songs.length.toLocaleString()} songs: ${parts.join(', ')}? Approvals are kept.`)) return;
  $('bkGo').disabled = true;
  try {
    await writeSongs(songs, (v) => bulkPatch(v, now),
      [newEntry(songs.map((v) => logItem(v, rateOf({ ...v, ...Object.fromEntries(bulkPatch(v, now)) }))))]);
    $('selNone').click(); // done with these; after a failed save they stay selected, to try again
    toast(`Changed ${songs.length.toLocaleString()} songs.`);
  } catch (e) {
    toast(`Could not save: ${e.code || e.message}`);
  }
  updateSelBar();
});
$('selUnreview').addEventListener('click', async () => {
  const songs = selSongs().filter((v) => v.r);
  if (!songs.length || !isOwner) return;
  if (!confirm(`Mark ${songs.length.toLocaleString()} songs as not reviewed? Their ratings stay; only the approval is cleared.`)) return;
  try {
    await writeSongs(songs, () => [['r', fs.deleteField()]]);
    updateReviewUi();
    toast(`${songs.length.toLocaleString()} songs marked not reviewed.`);
  } catch (e) {
    toast(`Could not save: ${e.code || e.message}`);
  }
  updateSelBar();
});
$('selApprove').addEventListener('click', async () => {
  const songs = selSongs().filter((v) => !v.r);
  if (!songs.length || !isOwner) return;
  if (!confirm(`Approve the ratings of ${songs.length.toLocaleString()} songs as they are?`)) return;
  const now = Date.now();
  try {
    await writeSongs(songs, () => [['r', now]]);
    if (review) { for (const v of songs) { delete review.listened[v.id]; apTicks.delete(v.id); } saveReview(); }
    updateReviewUi();
    toast(`Approved ${songs.length.toLocaleString()} songs.`);
  } catch (e) {
    toast(`Could not save: ${e.code || e.message}`);
  }
});
$('selDelete').addEventListener('click', async () => {
  if (await deleteSongs(selSongs().map((v) => v.id))) updateSelBar();
});

// "By channel…": tick channels among the songs shown now, add their songs to the selection.
const bkPicked = new Set();
const bulkSongs = () => list.filter((v) => !v.z && bkPicked.has(v.a || ''));
function renderBulk() {
  const counts = new Map();
  for (const v of list) if (!v.z) counts.set(v.a || '', (counts.get(v.a || '') || 0) + 1);
  const q = $('bkQ').value.trim().toLowerCase();
  const rows = [...counts]
    .filter(([a]) => bkPicked.has(a) || !q || a.toLowerCase().includes(q))
    .sort((x, y) => bkPicked.has(y[0]) - bkPicked.has(x[0]) || y[1] - x[1] || x[0].localeCompare(y[0]))
    .slice(0, 300);
  $('bkList').replaceChildren(...rows.map(([a, n]) => h('li', {}, h('label', {},
    h('input', { type: 'checkbox', checked: bkPicked.has(a) || null,
      onchange: (e) => { if (e.currentTarget.checked) bkPicked.add(a); else bkPicked.delete(a); countBulk(); } }),
    h('span', { class: 'bk-name', title: a }, a || '(no channel)'),
    h('span', { class: 'n' }, n.toLocaleString())))));
  countBulk();
}
function countBulk() {
  const n = bulkSongs().length;
  $('bkCount').textContent = bkPicked.size
    ? `${bkPicked.size} channel${bkPicked.size === 1 ? '' : 's'} · ${n.toLocaleString()} songs`
    : 'No channel ticked.';
  $('bkPick').textContent = `Select ${n.toLocaleString()} song${n === 1 ? '' : 's'}`;
  $('bkPick').disabled = !n;
}
$('selChan').addEventListener('click', () => { $('bkQ').value = ''; renderBulk(); $('bulkDlg').showModal(); });
$('bkQ').addEventListener('input', renderBulk);
$('bkClear').addEventListener('click', () => { bkPicked.clear(); renderBulk(); });
$('bkPick').addEventListener('click', () => {
  for (const v of bulkSongs()) { selected.add(v.id); paintSel(v.id); }
  bkPicked.clear();
  $('bulkDlg').close();
  updateSelBar();
});

$('prevBtn').addEventListener('click', prev);
$('nextBtn').addEventListener('click', () => next());
$('ppBtn').addEventListener('click', togglePlay);
$('queueBtn').addEventListener('click', () => {
  $('queueList').hidden = !$('queueList').hidden;
  refreshQueueList();
  document.body.style.setProperty('--dock-h', `${$('dock').offsetHeight}px`);
});
$('closeDock').addEventListener('click', () => {
  $('dock').hidden = true;
  if (queue) { queue.closed = true; saveQueue(); } // closed on purpose: not brought back next time
  document.body.style.setProperty('--dock-h', '0px');
  player.stop();
  userPaused = true;
  keepAwake(false);
  for (const el of document.querySelectorAll('.card.playing')) el.classList.remove('playing');
});

// Keyboard: space play/pause, arrows next/prev, ctrl+arrows seek, 0-9 jump.
document.addEventListener('keydown', (e) => {
  if ($('dock').hidden) return;
  const tag = (document.activeElement && document.activeElement.tagName) || '';
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) || e.altKey || e.metaKey) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); if (e.ctrlKey) player.seekBy(5); else next(); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); if (e.ctrlKey) player.seekBy(-5); else prev(); }
  else if (/^Digit\d$/.test(e.code) && !e.ctrlKey) player.seekFraction(Number(e.code.slice(5)) / 10);
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
$('settingsBtn').addEventListener('click', () => {
  $('cooldown').value = settings.cooldownDays;
  $('heardStats').textContent = `You have heard ${Object.keys(heard).length.toLocaleString()} songs on this device.`;
  $('settingsDlg').showModal();
});
$('cooldown').addEventListener('change', () => {
  settings.cooldownDays = Math.max(0, Math.min(365, Number($('cooldown').value) || 0));
  lsSet(LS.settings, settings);
  updateSummary();
});
$('clearHeard').addEventListener('click', () => {
  if (!confirm('Forget every song you have heard on this device?')) return;
  heard = {};
  lsSet(LS.heard, heard);
  $('heardStats').textContent = 'Listening history cleared.';
  render({ keep: true });
});

function showNotice(msg) {
  const n = $('notice');
  n.textContent = msg;
  n.hidden = false;
}

// ---------------------------------------------------------------------------
// Owner tools: 🧰 Tools, 🧹 Duplicates, 📺 Channels, 📜 Log (each in its own file)
// ---------------------------------------------------------------------------
const aliveSongs = () => lib.filter((v) => !v.z && !v.del);
const stagedIds = () => Object.values(staged).flat();
const dupes = initDupes({
  $, h, toast, thumb, formatDuration, CAT_BY_ID, deleteSongs,
  songs: () => [...aliveSongs(), ...stagedIds().map((id) => byId.get(id))],
  byId: (id) => byId.get(id),
  nodup: () => meta.nodup || [],
  markNodup: (pairs) => fs.updateDoc(metaRef, { nodup: fs.arrayUnion(...pairs) }),
  volume: () => settings.volume,
});
const tools = initTools({
  $, h, toast,
  playlists: () => [...Object.values(meta.buckets || {}).flat(), ...Object.values(meta.stage || {}).map((s) => ({ id: s.pl, name: s.name }))]
    .filter((p) => p && p.id).sort((a, b) => b.name.localeCompare(a.name)),
  stagedIds,
  openDuplicates: dupes.open,
  play: (ids) => startQueue(ids, 'stage-batch'),
});
const channels = initChannels({
  $, h, toast, db, fs, runTool: tools.run, songs: aliveSongs,
  searchLibrary: (name) => {
    $('resetBtn').click();
    filters.q = name;
    $('q').value = name;
    changed();
  },
});
const inReview = (pl) => Object.values(meta.stage || {}).some((s) => s && s.pl === pl);
const transfers = initLog({
  $, h, toast, db, fs, CAT_BY_ID, writeSongs, starsEl, openMenu,
  byId: (id) => byId.get(id),
  inReview,
  unfiled: () => (chunkMaps.every(Boolean) ? aliveSongs() : [])
    .map((v) => [v, inReview(v.p) ? '?' : plToBucket.get(v.p)]).filter(([v, was]) => v.u && was && was !== bucketKey(v)),
  bulkEdit: (ids) => {
    selected.clear();
    for (const id of ids) selected.add(id);
    setSelecting(true);
    scrollTo(0, 0);
  },
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
buildFilterPanel();
render();

// Local testing hook: lets a dev console load sample rows without Firestore.
if (['localhost', '127.0.0.1'].includes(location.hostname)) {
  window.__ytml = { chunkMaps, scheduleRebuild, setOwner: (on) => { isOwner = on; render({ keep: true }); channels.owner(on); for (const id of ['toolsBtn', 'dupesBtn', 'logBtn']) $(id).hidden = !on; },
    setMeta: (m) => { meta = m; scheduleRebuild(); } };
}
