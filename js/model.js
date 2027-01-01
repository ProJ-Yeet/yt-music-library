// Library data model shared by the site (and mirrored in the userscript).
// Pure functions only, so it runs under Node for the tests.

export const CATEGORIES = [
  { id: 'song', group: 'Vocal', name: 'Song', short: 'S', hint: 'Normal songs' },
  { id: 'slow', group: 'Vocal', name: 'Slow', short: 'Sl', hint: 'Slow tempo songs' },
  { id: 'soft', group: 'Vocal', name: 'Soft', short: 'So', hint: 'Soothing songs without a beat' },
  { id: 'acoustic', group: 'Vocal', name: 'Acoustic', short: 'A', hint: 'Songs with acoustic instruments, like guitar or piano' },
  { id: 'music', group: 'Instrumental', name: 'Music', short: 'M', hint: 'Instrumental' },
  { id: 'relax', group: 'Instrumental', name: 'Relax', short: 'R', hint: 'Instrumental BGM' },
  { id: 'lofi', group: 'Instrumental', name: 'Lofi', short: 'Lo', hint: 'Instrumental BGM with beats' },
  { id: 'electric', group: 'Instrumental', name: 'Electric', short: 'E', hint: 'EDM' },
  { id: 'epic', group: 'Instrumental', name: 'Epic', short: 'Ep', hint: 'Epic music' },
  { id: 'minecraft', group: 'Misc', name: 'Minecraft', short: 'Mc', hint: 'Minecraft parodies' },
  { id: 'hololive', group: 'Misc', name: 'Hololive', short: 'H', hint: 'Hololive (and other VTuber) originals and covers' },
  { id: 'vocaloid', group: 'Misc', name: 'Vocaloid', short: 'V', hint: 'Vocaloid originals and covers' },
  { id: 'classical', group: 'Misc', name: 'Classical', short: 'C', hint: 'Classical music' },
  { id: 'rock', group: 'Misc', name: 'Rock', short: 'Ro', hint: 'Heavy electric guitars' },
];
export const CAT_BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

// Tags (v.g, an array of tag ids) show and filter like flairs, but unlike
// flairs they do not decide the YouTube playlist.
export const TAGS = [
  { id: 'pop', name: 'Pop', hint: 'Really popular pop songs' },
];
export function normTags(g) {
  const set = new Set(Array.isArray(g) ? g : []);
  return TAGS.map((t) => t.id).filter((id) => set.has(id));
}

// Flairs are single letters stored together in `f`, always sorted.
export const FLAIRS = [
  { id: 'L', name: 'Long', hint: 'Longer than 15 minutes' },
  { id: 'S', name: 'Secondary', hint: 'Has parts most listeners might not enjoy: an acquired taste' },
];
export const LONG_SECONDS = 15 * 60;

// The library lives in CHUNKS documents library/c00..c31, each holding a
// map v: { videoId: record }, plus library/meta. Grouping keeps a full load
// at ~33 document reads instead of one per video.
export const CHUNKS = 32;
export function chunkOf(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  return h % CHUNKS;
}
export const chunkDocId = (i) => 'c' + String(i).padStart(2, '0');

export function normFlairs(f) {
  return [...new Set(String(f || '').split(''))]
    .filter((x) => FLAIRS.some((fl) => fl.id === x))
    .sort()
    .join('');
}

// Long is automatic past 15 minutes; it is never removed automatically.
export function withAutoFlairs(f, durationSec) {
  return normFlairs((f || '') + (durationSec > LONG_SECONDS ? 'L' : ''));
}

// Stars + category + flairs decide which YouTube playlist a video lives in.
export function bucketKey(v) {
  const f = normFlairs(v.f);
  return `${v.s}-${v.c}${f ? '-' + f : ''}`;
}
export function parseBucketKey(key) {
  const [s, c, f = ''] = String(key).split('-');
  return { s: Number(s), c, f };
}
export function bucketName(key) {
  const { s, c, f } = parseBucketKey(key);
  const cat = CAT_BY_ID[c] ? CAT_BY_ID[c].name : c;
  const fl = FLAIRS.filter((x) => f.includes(x.id)).map((x) => ` · ${x.name}`).join('');
  return `${s}★ ${cat}${fl}`;
}

// ---------------------------------------------------------------------------
// Cut parts (v.k): stretches of a video the player skips. Stored flat as
// [start, end, start, end, …] in seconds (Firestore has no arrays of arrays);
// in code they are [[start, end], …], sorted and never overlapping.
// ---------------------------------------------------------------------------
const CUT_SNAP = 1; // a cut within a second of either end runs all the way to it
const CUT_MIN = 0.5;

export function cutPairs(k) {
  const out = [];
  if (!Array.isArray(k)) return out;
  for (let i = 0; i + 1 < k.length; i += 2) {
    const a = Number(k[i]);
    const b = Number(k[i + 1]);
    if (Number.isFinite(a) && Number.isFinite(b)) out.push([a, b]);
  }
  return out;
}

// Ordered, snapped to the ends, rounded to 0.1 s, merged where they touch;
// slivers under half a second are dropped. dur 0 = length not known yet.
export function normCuts(pairs, dur = 0) {
  const r = (x) => Math.round(x * 10) / 10;
  const list = pairs.map(([a, b]) => {
    let lo = Math.max(0, Math.min(a, b));
    let hi = Math.max(a, b);
    if (lo < CUT_SNAP) lo = 0;
    if (dur > 0) {
      hi = Math.min(hi, dur);
      if (hi > dur - CUT_SNAP) hi = dur;
    }
    return [r(lo), r(hi)];
  }).filter(([a, b]) => b - a >= CUT_MIN).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const c of list) {
    const last = out[out.length - 1];
    if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]);
    else out.push(c);
  }
  return out;
}

export const flatCuts = (pairs) => pairs.flat();

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

// filters: { cats:Set, stars:Set, long:'any'|'only'|'no', secondary:'any'|'only'|'no',
//            minMin:number|null, maxMin:number|null, q:string }
export function matches(v, flt) {
  // v.del: deleted on the website, waiting for the userscript to take it off YouTube.
  if (v.del) return false;
  // Dead songs (v.z) are kept on record but only shown in the Dead videos view.
  if (flt.dead === 'only' ? !v.z : v.z) return false;
  // v.r: when the owner approved this song's rating in a review run.
  if (flt.reviewed === 'only' && !v.r) return false;
  if (flt.reviewed === 'no' && v.r) return false;
  if (flt.cats && flt.cats.size && !flt.cats.has(v.c)) return false;
  const pop = (v.g || []).includes('pop');
  if (flt.pop === 'only' && !pop) return false;
  if (flt.pop === 'no' && pop) return false;
  if (flt.stars && flt.stars.size && !flt.stars.has(v.s)) return false;
  const f = v.f || '';
  if (flt.long === 'only' && !f.includes('L')) return false;
  if (flt.long === 'no' && f.includes('L')) return false;
  if (flt.secondary === 'only' && !f.includes('S')) return false;
  if (flt.secondary === 'no' && f.includes('S')) return false;
  if (flt.minMin != null && (v.d || 0) < flt.minMin * 60) return false;
  if (flt.maxMin != null && (v.d || 0) > flt.maxMin * 60) return false;
  if (flt.q) {
    const hay = `${v.t || ''} ${v.a || ''}`.toLowerCase();
    for (const word of flt.q.toLowerCase().split(/\s+/).filter(Boolean)) {
      if (!hay.includes(word)) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Sorting
// ---------------------------------------------------------------------------

// Sort name → compare function. heard: { id: time }, views: Map(id → count),
// random: Map(id → number). Songs without the value sorted on (never heard, no
// view count yet) come last in both directions; ties go newest added first.
export function makeSorts({ heard = {}, views = new Map(), random = new Map() } = {}) {
  const added = (a, b) => (b.x || 0) - (a.x || 0);
  const by = (get, dir) => (a, b) => {
    const x = get(a);
    const y = get(b);
    if (x == null || y == null) return (x == null) - (y == null) || added(a, b);
    return dir * (x - y) || added(a, b);
  };
  const title = (a, b) => (a.t || '').localeCompare(b.t || '');
  const channel = (a, b) => (a.a || '').localeCompare(b.a || '');
  return {
    added,
    'added-old': (a, b) => added(b, a),
    heard: by((v) => heard[v.id], -1),
    'heard-old': by((v) => heard[v.id], 1),
    views: by((v) => views.get(v.id), -1),
    'views-low': by((v) => views.get(v.id), 1),
    stars: by((v) => v.s, -1),
    'stars-low': by((v) => v.s, 1),
    title,
    'title-za': (a, b) => title(b, a),
    channel: (a, b) => channel(a, b) || title(a, b),
    'channel-za': (a, b) => channel(b, a) || title(a, b),
    long: (a, b) => (b.d || 0) - (a.d || 0),
    short: (a, b) => (a.d || 0) - (b.d || 0),
    random: (a, b) => random.get(a.id) - random.get(b.id),
  };
}

// library/views, written by the userscript: { playlistId: 'videoId:count,…' }.
// A song that changed playlist can be in two of them for a while: the higher
// (newer) count wins.
export function unpackViews(lists) {
  const out = new Map();
  for (const s of Object.values(lists || {})) {
    for (const [, id, n] of String(s).matchAll(/([\w-]{11}):(\d+)/g)) out.set(id, Math.max(out.get(id) || 0, Number(n)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shuffles
// ---------------------------------------------------------------------------

export function shuffle(ids, rng = Math.random) {
  const a = ids.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Stable 0..1 number per (video, time heard). Songs heard together in one
// session get different cool-downs from it, so they do not all come back on
// the same day as a batch.
export function jitter(id, heardAt) {
  let h = 2166136261 >>> 0;
  const s = id + ':' + heardAt;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return (h % 100000) / 100000;
}

const DAY = 24 * 60 * 60 * 1000;

// "Shuffle unheard": nothing heard within its cool-down plays until the
// fresh songs run out. Never-heard songs weigh 1. Once a song's cool-down
// (cooldownDays, stretched by up to +50% per song) has passed, its weight
// climbs from 0.15 back to 1 over the next two cool-downs. Order is a
// weighted random permutation (Efraimidis–Spirakis: key = u^(1/w)), so
// heavier songs tend to come first but nothing is fixed.
// Songs still cooling down go last, longest-ago first.
export function shuffleUnheard(ids, heard, { now = Date.now(), cooldownDays = 7, rng = Math.random } = {}) {
  const ready = [];
  const cooling = [];
  const cool = Math.max(0, cooldownDays) * DAY;
  for (const id of ids) {
    const at = heard[id];
    if (!at) {
      ready.push({ id, key: rng() });
      continue;
    }
    const myCool = cool * (1 + 0.5 * jitter(id, at));
    const age = now - at;
    if (age < myCool) {
      cooling.push({ id, at });
      continue;
    }
    const w = cool > 0 ? 0.15 + 0.85 * Math.min(1, (age - myCool) / (2 * cool)) : 1;
    ready.push({ id, key: Math.pow(rng(), 1 / w) });
  }
  ready.sort((a, b) => b.key - a.key);
  cooling.sort((a, b) => a.at - b.at);
  return { order: ready.map((x) => x.id).concat(cooling.map((x) => x.id)), fresh: ready.length };
}

// ---------------------------------------------------------------------------
// Share links: filters <-> URL hash
// ---------------------------------------------------------------------------

export function filtersToHash(flt, extra = {}) {
  const p = new URLSearchParams();
  if (flt.cats && flt.cats.size) p.set('c', [...flt.cats].join(','));
  if (flt.pop && flt.pop !== 'any') p.set('pop', flt.pop);
  if (flt.stars && flt.stars.size) p.set('s', [...flt.stars].sort().join(','));
  if (flt.long && flt.long !== 'any') p.set('long', flt.long);
  if (flt.secondary && flt.secondary !== 'any') p.set('sec', flt.secondary);
  if (flt.minMin != null) p.set('min', String(flt.minMin));
  if (flt.maxMin != null) p.set('max', String(flt.maxMin));
  if (flt.q) p.set('q', flt.q);
  if (flt.dead === 'only') p.set('dead', 'only');
  if (flt.reviewed && flt.reviewed !== 'any') p.set('rev', flt.reviewed);
  for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') p.set(k, String(v));
  return p.toString();
}

export function hashToFilters(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const num = (k) => (p.has(k) && p.get(k) !== '' && !isNaN(Number(p.get(k))) ? Number(p.get(k)) : null);
  return {
    filters: {
      cats: new Set((p.get('c') || '').split(',').filter((c) => CAT_BY_ID[c])),
      pop: ['only', 'no'].includes(p.get('pop')) ? p.get('pop') : 'any',
      stars: new Set((p.get('s') || '').split(',').map(Number).filter((n) => n >= 1 && n <= 5)),
      long: ['only', 'no'].includes(p.get('long')) ? p.get('long') : 'any',
      secondary: ['only', 'no'].includes(p.get('sec')) ? p.get('sec') : 'any',
      minMin: num('min'),
      maxMin: num('max'),
      q: p.get('q') || '',
      dead: p.get('dead') === 'only' ? 'only' : 'hide',
      reviewed: ['only', 'no'].includes(p.get('rev')) ? p.get('rev') : 'any',
    },
    params: p,
  };
}

export function formatDuration(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
