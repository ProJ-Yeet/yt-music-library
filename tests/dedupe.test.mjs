import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDuplicates, keepFirst, manyArtists, pairKey, titleVariants, versionKey } from '../js/dedupe.js';

const song = (id, t, a, d) => ({ id, t, a, d });
const sets = (groups) => groups.map((g) => [...g].sort().join(',')).sort();

test('exact: same title, lengths within 2 seconds', () => {
  const songs = [song('a', 'Shadow', 'X', 200), song('b', ' shadow ', 'Y', 202), song('c', 'Shadow', 'X', 210), song('d', 'Other', 'X', 200)];
  assert.deepEqual(sets(findDuplicates(songs, 'exact')), ['a,b']);
});

test('fuzzy: a main upload and its Topic upload match; a rendition does not', () => {
  const songs = [
    song('a', 'Gracie Abrams - Close To You (Official Video)', 'Gracie Abrams', 220),
    song('b', 'Close To You', 'Gracie Abrams - Topic', 226),
    song('c', 'Close To You (Instrumental)', 'Gracie Abrams', 226),
    song('d', 'Close To You (Live at Home)', 'Gracie Abrams', 224),
  ];
  assert.deepEqual(sets(findDuplicates(songs, 'exact')), []);
  assert.deepEqual(sets(findDuplicates(songs, 'fuzzy')), ['a,b']);
  assert.deepEqual(sets(findDuplicates(songs, 'length')), []); // 6 s apart
});

test('fuzzy: numbered pieces and different artists stay apart', () => {
  assert.deepEqual(findDuplicates([song('a', 'Idea 7', 'G', 100), song('b', 'Idea 12', 'G', 100)], 'fuzzy'), []);
  assert.deepEqual(findDuplicates([song('a', 'Falling Down', 'One', 180), song('b', 'Falling Dawn', 'Two', 180)], 'fuzzy'), []);
});

test('"not duplicates" holds even through a third song', () => {
  const songs = [song('a', 'Song', 'X', 100), song('b', 'Song', 'X', 100), song('c', 'Song', 'X', 100)];
  const groups = findDuplicates(songs, 'exact', [pairKey('b', 'a'), pairKey('a', 'c')]);
  assert.deepEqual(sets(groups), ['b,c']);
});

test('a big group held together by a shared phrase is split', () => {
  const names = ['Wildflower', 'Blaze', 'Rose', 'Fire Storm', 'Oak', 'Midnight', 'Tundra'];
  const songs = names.map((n, i) => song(`v${i}`, `free emotional sad piano type music - ${n}`, 'cornandbeans', 150));
  songs.push(song('w0', 'free emotional sad piano type music - Wildflower', 'cornandbeans', 156));
  assert.deepEqual(sets(findDuplicates(songs, 'fuzzy')), ['v0,w0']);
});

test('title cleaning', () => {
  assert.equal(titleVariants('Beyoncé - Halo [Official Video] HD', 'Beyoncé')[0], 'halo');
  assert.equal(versionKey('Halo (Nightcore Remix)'), 'remix,sped');
});

test('which copy is kept', () => {
  const list = [
    { id: 'staged', staged: 'batch', s: 0 }, { id: 'low', s: 3, x: 1 }, { id: 'high', s: 5, x: 9 },
    { id: 'approved', s: 4, r: 1, x: 5 }, { id: 'older', s: 5, x: 2 },
  ];
  assert.deepEqual(list.sort(keepFirst).map((v) => v.id), ['approved', 'older', 'high', 'low', 'staged']);
  assert.equal(manyArtists([{ a: 'Oh Wonder' }, { a: 'Oh Wonder - Topic' }]), false);
});
