// Duplicate finder: the userscript's matching (channel-full-playlist.user.js,
// "Playlist deduplicator"), on library records. Pure functions, run in
// dedupe-worker.js; keep the rules the same in both places.

export const MODES = [
  { id: 'exact', name: 'Same title + length', hint: 'No guessing' },
  { id: 'fuzzy', name: 'Similar versions', hint: 'Official / lyric / audio variants, lengths within 15 s' },
  { id: 'length', name: 'Similar title, same length', hint: 'Re-uploads: lengths within 2 s' },
];
const SAME_LEN = 2;
const FUZZY_LEN = 15;
const CUTOFF = 0.8;
const CUTOFF_OTHER_ARTIST = 0.92; // a different channel needs a much better match
const SUBSTR_MAX_GROWTH = 1.4;
const MAX_GROUP = 5;
const COMMON_FRAC = 0.6;
const BLANK = '\u0000';
const TOPIC = /\s*-\s*Topic$/i;
const TYPE_BEAT = /\btype\s*beat\b/i;
const DASH_SPLIT = /\s+[-\u2013\u2014]\s+|\s*--+\s*/;
const RELEASE_TAIL = /\b(ep|lp|album|single|mixtape|soundtrack|ost)$/;

const DECORATIONS = [
  /\bofficial\s*(music\s*)?(video|audio|visuali[sz]er)\b/g,
  /\bmusic\s*video\b/g,
  /\blyric(s)?(\s*video)?\b/g,
  /\bvisuali[sz]er\b/g,
  /\baudio\s*only\b/g,
  /\bofficial\b/g,
  /\bremaster(ed)?(\s*\d{4})?\b/g,
  /\bfull\s*(song|version)\b/g,
  /\b(hd|hq|4k)\b/g,
  /\bm\/v\b/g,
];

// Renditions: an instrumental, live or remixed one is a different track.
const VERSIONS = [
  ['instrumental', /\binstrumental\b|\boff\s*vocal\b|\bkaraoke\b/],
  ['acoustic', /\bacoustic\b/],
  ['live', /\(live\b|\[live\b|\blive\s+(at|from|in|on|@|session|version|performance|concert|acoustic)\b|[-–]\s*live\b|\blive\s*\d{4}\b/],
  ['remix', /\bremix\b|\bbootleg\b|\bvip\s*(mix)?\b|\bflip\b|\bre[-\s]?edit\b/],
  ['sped', /\bsped\s*up\b|\bspeed\s*up\b|\bnightcore\b/],
  ['slowed', /\bslowed\b|\bslow(ed)?\s*[+&]?\s*reverb\b/],
  ['cover', /\bcover\b/],
  ['piano', /\bpiano\s*(version)?\b/],
  ['8d', /\b8d\b/],
  ['demo', /\bdemo\b/],
  ['extended', /\bextended\s*(mix|version)?\b/],
  ['radio', /\bradio\s*edit\b/],
  ['tiktok', /\btiktok\b/],
];

export const normTitle = (s) => (s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const pairKey = (a, b) => (a < b ? `${a} ${b}` : `${b} ${a}`);
const artistKey = (a) => normTitle(String(a || '').replace(TOPIC, ''));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function versionKey(title) {
  const t = normTitle(title);
  return VERSIONS.filter(([, re]) => re.test(t)).map(([tag]) => tag).join(',') + (TYPE_BEAT.test(title) ? '|beat' : '');
}

export function titleVariants(title, artist, keepBrackets) {
  const clean = (s) => {
    s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // Café = Cafe
    // ( ) and [ ] hold decorations; { } holds song names on some channels.
    s = keepBrackets ? s.replace(/[([)\]]/g, ' ') : s.replace(/[([][^)\]]*[)\]]/g, ' ');
    for (const re of DECORATIONS) s = s.replace(re, ' ');
    return s.replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  };
  // A type beat is known by its quoted name; the rest is boilerplate.
  if (TYPE_BEAT.test(title)) {
    const q = String(title).match(/["“”«»「『]([^"“”«»」』]+)["“”«»」』]/);
    const name = q ? clean(normTitle(q[1])) : '';
    if (name) return [name];
  }
  let parts = normTitle(title).split(DASH_SPLIT);
  if (parts.length >= 3 && RELEASE_TAIL.test(clean(parts[parts.length - 1]))) parts = parts.slice(0, -1);
  const full = clean(parts.join(' - '));
  const variants = full ? [full] : [];
  // Without the artist's own words, "Artist - Song" and the Topic upload "Song" agree.
  const art = artist ? clean(artistKey(artist)) : '';
  if (art && full) {
    const words = art.split(' ').filter((w) => w.length > 1);
    if (words.length) {
      const bare = full.replace(new RegExp(`\\b(?:${words.map(escapeRe).join('|')})\\b`, 'g'), ' ').replace(/\s+/g, ' ').trim();
      if (bare && bare !== full) variants.unshift(bare);
    }
  }
  if (parts.length > 1) {
    const after = clean(parts[parts.length - 1]);
    if (after && !variants.includes(after) && after !== art) variants.push(after);
  }
  return variants;
}

// A title with its letter pairs, sorted, so that comparing two is one merge.
function gram(s) {
  const g = new Uint32Array(Math.max(0, s.length - 1));
  for (let i = 0; i < g.length; i++) g[i] = s.charCodeAt(i) * 65536 + s.charCodeAt(i + 1);
  return { s, g: g.sort() };
}
// Sørensen–Dice on letter pairs; one title inside the other counts 0.9.
function dice(a, b) {
  if (!a.s || !b.s) return 0;
  if (a.s === b.s) return 1;
  const la = a.s.length;
  const lb = b.s.length;
  if (la >= 6 && lb >= 6 && Math.max(la, lb) <= SUBSTR_MAX_GROWTH * Math.min(la, lb)
    && (a.s.includes(b.s) || b.s.includes(a.s))) return 0.9;
  const na = a.g.length;
  const nb = b.g.length;
  if (!na || !nb) return 0;
  // Too different in length to reach the cut-off: skip the work.
  if (2 * Math.min(na, nb) < CUTOFF * (na + nb)) return 0;
  let i = 0;
  let j = 0;
  let same = 0;
  while (i < na && j < nb) {
    if (a.g[i] === b.g[j]) { same++; i++; j++; } else if (a.g[i] < b.g[j]) i++; else j++;
  }
  return (2 * same) / (na + nb);
}
export const similarity = (a, b) => dice(gram(a), gram(b));

function similar(A, B, cutoff) {
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < B.length; j++) {
      if (i > 0 && j > 0) continue; // two after-the-dash parts: often both the artist
      if (dice(A[i], B[j]) >= cutoff) return true;
    }
  }
  return false;
}

// "Idea 7" and "Idea 12" are different tracks; "No. 5" and "No. 5, Op. 67" may be one.
const numbersOf = (variants) => new Set((variants.join(' ').match(/\b\d+\b/g) || []).map(Number));
function numbersClash(a, b) {
  if (!a.size || !b.size) return false;
  return ![...a].every((n) => b.has(n)) && ![...b].every((n) => a.has(n));
}

// Two titles that match share at least two thirds of the longer one's letter
// pairs (both by the 0.8 cut-off and by the "inside the other" rule). So with
// every title's pairs in one common order, rarest first, they must share one
// within the first third or so. Only songs that do are compared, which turns
// a minute of work on the whole library into a second or two.
const MIN_SHARE = 0.66;
function rareKeys(info) {
  const tokens = (gr) => {
    const out = [];
    let n = 0;
    for (let i = 0; i < gr.g.length; i++) {
      n = i && gr.g[i] === gr.g[i - 1] ? n + 1 : 0;
      out.push(gr.g[i] + n * 4294967296); // a repeated pair counts separately
    }
    return out;
  };
  const freq = new Map();
  const all = info.map((x) => x.grams.map(tokens));
  for (const song of all) for (const list of song) for (const t of list) freq.set(t, (freq.get(t) || 0) + 1);
  return all.map((song, i) => {
    const keys = new Set();
    song.forEach((list, v) => {
      if (!list.length) { keys.add(`=${info[i].grams[v].s}`); return; } // one letter: only an equal title
      list.sort((a, b) => freq.get(a) - freq.get(b) || a - b);
      for (const t of list.slice(0, list.length - Math.ceil(MIN_SHARE * list.length) + 1)) keys.add(t);
    });
    return keys;
  });
}

// songs: [{ id, t, a, d }]. nodup: pair keys marked "not duplicates".
// Returns groups of ids, biggest first.
export function findDuplicates(songs, mode = 'exact', nodup = [], onProgress = () => {}) {
  const apart = new Map(); // id → ids it must never share a group with
  for (const k of nodup) {
    const [a, b] = k.split(' ');
    if (!apart.has(a)) apart.set(a, new Set());
    if (!apart.has(b)) apart.set(b, new Set());
    apart.get(a).add(b);
    apart.get(b).add(a);
  }
  const parent = songs.map((_, i) => i);
  const members = songs.map((_, i) => [i]);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  // Groups grow through a third song, so the marks are checked for the whole group.
  const union = (x, y) => {
    let a = find(x);
    let b = find(y);
    if (a === b) return;
    if (members[a].length < members[b].length) [a, b] = [b, a];
    if (apart.size) {
      for (const i of members[b]) {
        const no = apart.get(songs[i].id);
        if (no && members[a].some((k) => no.has(songs[k].id))) return;
      }
    }
    parent[b] = a;
    members[a].push(...members[b]);
    members[b] = [];
  };

  const byTitle = new Map();
  songs.forEach((v, i) => {
    if (!(v.d > 0)) return;
    const k = normTitle(v.t);
    if (byTitle.has(k)) byTitle.get(k).push(i); else byTitle.set(k, [i]);
  });
  for (const arr of byTitle.values()) {
    arr.sort((a, b) => songs[a].d - songs[b].d);
    for (let i = 1; i < arr.length; i++) if (songs[arr[i]].d - songs[arr[i - 1]].d <= SAME_LEN) union(arr[i - 1], arr[i]);
  }

  let info = null;
  if (mode !== 'exact') {
    const tol = mode === 'length' ? SAME_LEN : FUZZY_LEN;
    info = songs.map((v) => {
      const variants = titleVariants(v.t, v.a);
      return { variants, grams: variants.map(gram), ver: versionKey(v.t || ''), art: artistKey(v.a), nums: numbersOf(variants) };
    });
    const order = songs.map((_, i) => i).filter((i) => songs[i].d > 0).sort((a, b) => songs[a].d - songs[b].d);
    const keys = rareKeys(info);
    const having = new Map(); // key → songs with it, shortest first
    const seen = new Int32Array(songs.length).fill(-1);
    for (let x = 0; x < order.length; x++) {
      if (x % 500 === 0) onProgress(x / order.length);
      const i = order[x];
      const A = info[i];
      for (const k of keys[i]) {
        const list = having.get(k);
        if (!list) { having.set(k, [i]); continue; }
        for (let y = list.length - 1; y >= 0; y--) {
          const j = list[y];
          if (songs[j].d < songs[i].d - tol) break; // the rest are shorter still
          if (seen[j] === x) continue;
          seen[j] = x;
          const B = info[j];
          if (A.ver !== B.ver) continue;
          if (!similar(A.grams, B.grams, A.art && B.art && A.art !== B.art ? CUTOFF_OTHER_ARTIST : CUTOFF)) continue;
          if (numbersClash(A.nums, B.nums)) continue;
          union(i, j);
        }
        list.push(i);
      }
    }
  }

  let groups = members.filter((m) => m.length > 1);
  if (info) groups = groups.flatMap((g) => splitGroup(g, songs, info, apart, 0)).filter((g) => g.length > 1);
  return groups.sort((a, b) => b.length - a.length).map((g) => g.map((i) => songs[i].id));
}

// A big group is usually unrelated songs sharing a phrase. Drop the words most
// of it shares and keep together only what still matches.
function splitGroup(group, songs, info, apart, depth) {
  if (group.length <= MAX_GROUP) return [group];
  const count = new Map();
  for (const i of group) for (const w of new Set((info[i].variants[0] || '').split(' ').filter(Boolean))) count.set(w, (count.get(w) || 0) + 1);
  const need = Math.max(2, Math.ceil(COMMON_FRAC * group.length));
  const common = new Set([...count].filter(([, c]) => c >= need).map(([w]) => w));
  if (!common.size) return [group];
  const drop = (s) => s.split(' ').filter((w) => w && !common.has(w)).join(' ');
  const left = group.map((i) => gram(drop(info[i].variants[0] || '')
    || drop(titleVariants(songs[i].t, songs[i].a, true)[0] || '') || BLANK));
  const parts = [];
  const partOf = group.map(() => null);
  for (let x = 0; x < group.length; x++) {
    const i = group[x];
    partOf[x] = [x];
    parts.push(partOf[x]);
    for (let y = 0; y < x; y++) {
      const j = group[y];
      if (partOf[x] === partOf[y] || info[i].ver !== info[j].ver || numbersClash(info[i].nums, info[j].nums)) continue;
      if (Math.abs(songs[i].d - songs[j].d) > FUZZY_LEN) continue;
      const cutoff = info[i].art && info[j].art && info[i].art !== info[j].art ? CUTOFF_OTHER_ARTIST : CUTOFF;
      if (dice(left[x], left[y]) < cutoff) continue;
      const into = partOf[y];
      const from = partOf[x];
      if (from.some((a) => into.some((b) => (apart.get(songs[group[a]].id) || new Set()).has(songs[group[b]].id)))) continue;
      for (const k of from) { into.push(k); partOf[k] = into; }
      parts.splice(parts.indexOf(from), 1);
    }
  }
  const out = parts.map((p) => p.map((k) => group[k]));
  if (out.length > 1 && depth < 3) return out.flatMap((g) => splitGroup(g, songs, info, apart, depth + 1));
  return out;
}

// Which copy to keep: in the library before one still waiting for review, then
// approved, then most stars, then one with cuts, then the one you have had longest.
export function keepFirst(a, b) {
  return (!!a.staged - !!b.staged) || (!!b.r - !!a.r) || ((b.s || 0) - (a.s || 0))
    || ((b.k || []).length - (a.k || []).length) || ((a.x || 0) - (b.x || 0));
}

export const manyArtists = (songs) => new Set(songs.map((v) => artistKey(v.a)).filter(Boolean)).size > 1;
