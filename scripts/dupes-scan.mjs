// The duplicate scan that runs on GitHub (.github/workflows/dupes.yml), so its
// results are ready whenever the site's 🧹 Duplicates is opened. It only reads
// the public library, and writes one JSON file.
//
//   node scripts/dupes-scan.mjs <last result> <new result> [--force]
//
// It looks every few hours but scans only when there is a reason to: a batch
// of new songs, or a week gone by. Without one, no new result is written.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { MODES, findDuplicates } from '../js/dedupe.js';
import { CHUNKS, chunkDocId } from '../js/model.js';
import { firebaseConfig } from '../js/firebase-config.js';

export const BATCH = 100; // this many new songs count as a major batch
const WEEK = 7 * 24 * 60 * 60 * 1000;

// Firestore's REST values → plain ones.
export function plain(v) {
  if ('mapValue' in v) return fields(v.mapValue.fields);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(plain);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('nullValue' in v) return null;
  return Object.values(v)[0];
}
const fields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, plain(v)]));

// The songs the site compares: the living library, then what waits for review.
export function songsOf(meta, chunks) {
  const all = new Map(chunks.flatMap((c) => Object.entries(c || {})));
  const songs = [...all].filter(([, v]) => !v.z && !v.del).map(([id, v]) => ({ id, t: v.t || '', a: v.a || '', d: v.d || 0 }));
  const waiting = new Map();
  for (const st of Object.values(meta.stage || {})) {
    for (const it of (st && st.items) || []) if (!all.has(it.id)) waiting.set(it.id, { id: it.id, t: it.t || '', a: it.a || '', d: it.d || 0 });
  }
  return [...songs, ...waiting.values()];
}

// Why to scan now, or null. `last.ids` are the songs the last scan saw.
export function reason(last, songs, now) {
  if (!last || !Array.isArray(last.ids)) return 'first scan';
  const seen = new Set(last.ids);
  const fresh = songs.filter((v) => !seen.has(v.id)).length;
  if (fresh >= BATCH) return `${fresh} new songs`;
  if (now - last.at >= WEEK) return 'weekly';
  return null;
}

async function readLibrary() {
  const docs = `projects/${firebaseConfig.projectId}/databases/(default)/documents`;
  const names = ['meta', ...Array.from({ length: CHUNKS }, (_, i) => chunkDocId(i))];
  const r = await fetch(`https://firestore.googleapis.com/v1/${docs}:batchGet?key=${firebaseConfig.apiKey}`, {
    method: 'POST', body: JSON.stringify({ documents: names.map((n) => `${docs}/library/${n}`) }),
  });
  if (!r.ok) throw new Error(`reading the library failed: HTTP ${r.status}`);
  const got = new Map((await r.json()).filter((x) => x.found).map((x) => [x.found.name.split('/').pop(), fields(x.found.fields)]));
  // A partial read would look like deleted songs.
  const missing = names.filter((n) => !got.has(n));
  if (missing.length) throw new Error(`the library came back incomplete (${missing.join(', ')})`);
  return { meta: got.get('meta'), chunks: names.slice(1).map((n) => got.get(n).v || {}) };
}

async function main([lastFile, outFile, force]) {
  let last = null;
  try { last = JSON.parse(fs.readFileSync(lastFile, 'utf8')); } catch { /* none yet */ }
  const { meta, chunks } = await readLibrary();
  const songs = songsOf(meta, chunks);
  const now = Date.now();
  const why = force === '--force' ? 'asked for' : reason(last, songs, now);
  if (!why) { console.log(`${songs.length} songs, nothing worth a scan yet.`); return; }
  const groups = {};
  for (const { id } of MODES) groups[id] = findDuplicates(songs, id, meta.nodup || []);
  fs.writeFileSync(outFile, JSON.stringify({ at: now, why, ids: songs.map((v) => v.id), groups }));
  console.log(`Scanned ${songs.length} songs (${why}): ${MODES.map(({ id }) => `${id} ${groups[id].length}`).join(', ')} groups.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
