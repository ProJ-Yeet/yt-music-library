import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateOf, stateOf, stateName, logItem, newEntry, kindOf, isBulk, packLog, readLog, entryMatches, itemMatches, planLog, diffRecord, missedEntries } from '../js/log.js';

const GONE = Symbol('deleteField');
const REVIEW = 'PLreview';
const inReview = (p) => p === REVIEW;
const song = (id, s, c, more = {}) => ({ id, t: `Title ${id}`, a: 'Artist', d: 200, s, c, f: '', p: `PL${s}${c}`, x: 1, u: 1, ...more });
const ANY = { from: 'any', to: 'any' };

// A tiny library: apply() does what the site does with a plan.
function world(...songs) {
  const recs = new Map(songs.map((v) => [v.id, v]));
  const review = new Map();
  const log = [];
  const get = (id) => recs.get(id) || review.get(id);
  const write = (id, pairs) => {
    for (const [k, val] of pairs) {
      if (k === null) { if (val === GONE) recs.delete(id); else recs.set(id, { id, ...val }); continue; }
      const v = { ...recs.get(id) };
      if (val === GONE) delete v[k]; else v[k] = val;
      recs.set(id, v);
    }
  };
  return {
    recs, review, get, write,
    add(entry) { log.push(entry); return entry; },
    entries: () => readLog(packLog(log).map((d) => d.list)),
    apply(entries, dir, opts = {}) {
      const plan = planLog(entries, dir, get, { inReview, ...opts });
      const writes = [...plan.next].map(([id, next]) => [id, diffRecord(get(id), next, GONE)]);
      for (const [id, pairs] of writes) write(id, pairs);
      log.push(...plan.steps);
      return { ...plan, writes };
    },
  };
}
const rate = (w, id, patch) => {
  const v = w.get(id);
  const e = w.add(newEntry([logItem(v, rateOf({ ...v, ...patch }))]));
  w.write(id, Object.entries(patch));
  return e;
};

test('states and their names', () => {
  assert.equal(stateOf(song('a', 4, 'song', { f: 'L', g: ['pop'] })), '4-song-L+pop');
  assert.equal(stateName('4-song-L+pop'), '4★ Song · Long · Pop');
  assert.equal(stateOf(undefined), '');
  assert.equal(stateOf(song('a', 4, 'song', { del: 5 })), '');
  assert.equal(stateOf({ id: 'a', staged: 'batch', c: '', s: 0 }), '?');
  assert.deepEqual([['3-song', '4-song'], ['?', '4-song'], ['4-song', ''], ['?', ''], ['4-song', '4-song+pop']].map(([b, a]) => kindOf(['x', '', '', b, a])),
    ['move', 'add', 'del', 'reject', 'tag']);
});

test('undo and redo a rating change; only the rating is written', () => {
  const w = world(song('a', 3, 'song', { r: 9, k: [0, 5] }));
  rate(w, 'a', { s: 4, c: 'relax' });
  const { writes } = w.apply(w.entries(), 'undo');
  assert.deepEqual(writes[0][1].map(([k]) => k).sort(), ['c', 's', 'u']);
  assert.equal(stateOf(w.get('a')), '3-song');
  assert.deepEqual([w.get('a').r, w.get('a').k], [9, [0, 5]]);
  assert.ok(w.entries()[0].undone);
  w.apply(w.entries(), 'redo');
  assert.equal(stateOf(w.get('a')), '4-relax');
  assert.equal(w.entries()[0].undone, 0);
  assert.equal(w.entries()[0].past.length, 2);
});

test('tags come and go with undo', () => {
  const w = world(song('a', 4, 'song'));
  rate(w, 'a', { g: ['pop'] });
  w.apply(w.entries(), 'undo');
  assert.equal('g' in w.get('a'), false);
  w.apply(w.entries(), 'redo');
  assert.deepEqual(w.get('a').g, ['pop']);
});

test('songs changed again since are left alone unless forced', () => {
  const w = world(song('a', 3, 'song'), song('b', 3, 'song'));
  const bulk = w.add(newEntry(['a', 'b'].map((id) => logItem(w.get(id), '4-song'))));
  for (const id of ['a', 'b']) w.write(id, [['s', 4]]);
  bulk.t -= 10;
  rate(w, 'b', { s: 5 });
  const first = w.entries().find((e) => e.id === bulk.id);
  assert.equal(isBulk(first), true);
  const r = w.apply([first], 'undo');
  assert.deepEqual([r.changed, r.conflicts, r.steps[0].left], [1, 1, 1]);
  assert.deepEqual([stateOf(w.get('a')), stateOf(w.get('b'))], ['3-song', '5-song']);
  w.apply([first], 'undo', { force: true });
  assert.equal(stateOf(w.get('b')), '3-song');
});

test('undoing several changes to one song goes back to before the first', () => {
  const w = world(song('a', 2, 'song'));
  rate(w, 'a', { s: 3 }).t -= 20;
  rate(w, 'a', { s: 4 }).t -= 10;
  rate(w, 'a', { c: 'slow' });
  const r = w.apply(w.entries(), 'undo');
  assert.equal(r.conflicts, 0);
  assert.equal(stateOf(w.get('a')), '2-song');
  w.apply(w.entries(), 'redo');
  assert.equal(stateOf(w.get('a')), '4-slow');
});

test('a delete is undone before and after YouTube caught up', () => {
  const w = world(song('a', 4, 'song', { r: 7 }));
  w.add(newEntry([logItem(w.get('a'), '', w.get('a'))]));
  w.write('a', [['del', 5]]);
  w.apply(w.entries(), 'undo');
  assert.equal('del' in w.get('a'), false);
  assert.equal(w.get('a').p, 'PL4song'); // it never left its playlist
  w.apply(w.entries(), 'redo');
  assert.ok(w.get('a').del);
  w.recs.delete('a'); // the userscript took it off YouTube
  w.apply(w.entries(), 'undo');
  assert.deepEqual([stateOf(w.get('a')), w.get('a').r, 'p' in w.get('a')], ['4-song', 7, false]); // the next sync files it
});

test('undoing an add sends it back to review, or takes it out once it was filed', () => {
  const w = world();
  w.review.set('a', { id: 'a', t: 'T', a: 'A', d: 100, c: '', s: 0, f: '', staged: 'batch', sp: REVIEW });
  const rec = { t: 'T', a: 'A', d: 100, c: 'song', s: 4, f: '', x: 2, u: 2, p: REVIEW };
  const dead = song('z', 4, 'song', { z: { at: 1, rep: 'a' } });
  w.recs.set('z', dead);
  w.add(newEntry([logItem(w.get('a'), rateOf(rec), rec), logItem(dead, '', dead)]));
  w.write('a', [[null, rec]]);
  w.recs.delete('z');
  assert.equal(isBulk(w.entries()[0]), false);
  w.apply(w.entries(), 'undo');
  assert.equal(stateOf(w.get('a')), '?');
  assert.deepEqual(w.get('z'), { ...dead, u: w.get('z').u }); // the dead song it replaced is back on record
  w.apply(w.entries(), 'redo');
  assert.equal(stateOf(w.get('a')), '4-song');
  assert.equal(w.get('a').p, REVIEW);
  w.write('a', [['p', 'PL4song']]); // filed on YouTube
  w.review.delete('a');
  w.apply(w.entries(), 'undo');
  assert.ok(w.get('a').del);
  w.apply(w.entries(), 'redo'); // not a conflict: it is as the undo left it
  assert.equal(stateOf(w.get('a')), '4-song');
});

test('a song turned down can come back only while it is still in the review playlist', () => {
  const w = world();
  w.review.set('a', { id: 'a', t: 'T', a: 'A', d: 100, c: '', s: 0, f: '', staged: 'batch', sp: REVIEW });
  w.add(newEntry([logItem(w.get('a'), '')]));
  w.write('a', [[null, { t: 'T', a: 'A', d: 100, c: 'song', s: 0, f: '', p: REVIEW, del: 5 }]]);
  w.apply(w.entries(), 'undo');
  assert.equal(stateOf(w.get('a')), '?');
  w.apply(w.entries(), 'redo');
  assert.deepEqual([w.get('a').s, w.get('a').p, !!w.get('a').del], [0, REVIEW, true]);
  w.recs.delete('a');
  w.review.delete('a');
  const r = w.apply(w.entries(), 'undo');
  assert.deepEqual([r.no, r.changed, r.steps.length], [1, 0, 0]);
});

test('a big bulk change is split over documents and put together again', () => {
  const e = newEntry(Array.from({ length: 2500 }, (_, i) => logItem(song(`id${i}`, 3, 'song'), '4-song')));
  const small = newEntry([logItem(song('b', 3, 'song'), '4-song')]);
  const docs = packLog([small, e]);
  assert.equal(docs.length, 4);
  assert.equal(new Set(docs.map((d) => d.doc)).size, 4);
  assert.ok(docs.every((d) => /^log-\d{10}(-[a-z0-9]+-\d+)?$/.test(d.doc)));
  const back = readLog(docs.map((d) => d.list).reverse()).find((x) => x.id === e.id);
  assert.deepEqual(back.items, e.items);
  assert.equal(back.partial, false);
  assert.equal(readLog(docs.slice(0, 2).map((d) => d.list)).find((x) => x.id === e.id).partial, true);
});

test('search and filters', () => {
  const one = { ...newEntry([['a', 'Lemon', '米津玄師', '3-song', '4-relax-L']]), undone: 0 };
  const many = { ...newEntry([['b', 'Blue', 'X', '3-slow', '4-song'], ['c', 'Red', 'Y', '2-song', '4-song']]), w: 'yt', undone: 5 };
  const hits = (flt) => [one, many].map((e) => entryMatches(e, { ...ANY, ...flt }));
  assert.deepEqual(hits({}), [true, true]);
  assert.deepEqual(hits({ q: '米津 relax' }), [true, false]);
  assert.deepEqual(hits({ q: 'red' }), [false, true]);
  assert.deepEqual(hits({ size: 'bulk' }), [false, true]);
  assert.deepEqual(hits({ size: 'single' }), [true, false]);
  assert.deepEqual(hits({ from: '3-song' }), [true, false]);
  assert.deepEqual(hits({ to: '4-song', from: '3-slow' }), [false, true]);
  assert.deepEqual(hits({ from: '' }), [false, false]);
  assert.deepEqual(hits({ where: 'site' }), [true, false]);
  assert.deepEqual(hits({ state: 'undone' }), [false, true]);
  assert.deepEqual(hits({ kind: 'del' }), [false, false]);
  assert.deepEqual(hits({ until: one.t }), [false, false]);
  assert.equal(itemMatches(many.items[0], { ...ANY, q: 'red' }), false);
});

test('changes from before the log are picked up once, a bulk change as one entry', () => {
  const moved = [song('a', 4, 'music', { u: 100, g: ['pop'] }), song('b', 4, 'music', { u: 100 }), song('c', 4, 'electric', { u: 200 })];
  const unfiled = [...moved.map((v) => [v, '4-song']), [song('n', 4, 'song', { u: 300, p: REVIEW }), '?']];
  const old = { ...newEntry([['a', '', '', '?', '4-song']]), t: 50, past: [] }; // an earlier change does not hide a later one
  const found = missedEntries(unfiled, [old]);
  assert.deepEqual(found.map((e) => [e.t, e.items.map((i) => `${i[0]} ${i[3]}>${i[4]}`)]), [
    [100, ['a 4-song+pop>4-music+pop', 'b 4-song>4-music']], [200, ['c 4-song>4-electric']], [300, ['n ?>4-song']],
  ]);
  assert.equal(found[2].items[0][5].p, REVIEW);
  assert.deepEqual(missedEntries(unfiled, readLog(packLog([...found, old]).map((d) => d.list))), []);
  assert.equal(missedEntries(unfiled, [], 200).length, 2);
});
