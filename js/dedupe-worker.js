// Compares the whole library off the page's own thread (a few seconds).
import { findDuplicates } from './dedupe.js?v=31';

onmessage = (e) => {
  const { songs, mode, nodup } = e.data;
  const groups = findDuplicates(songs, mode, nodup, (f) => postMessage({ progress: f }));
  postMessage({ groups });
};
