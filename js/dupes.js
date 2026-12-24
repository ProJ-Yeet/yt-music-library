// 🧹 Duplicates: finds the same song twice in the library, and in the songs
// waiting for review, and deletes the copies you tick. Nothing here needs
// YouTube: a deleted song leaves its playlist on the userscript's next sync.
//
// The library is also scanned on GitHub every so often (scripts/dupes-scan.mjs),
// so opening this shows the last result at once; "Scan now" compares it here.
import { MODES, keepFirst, manyArtists, pairKey } from './dedupe.js?v=31';
import { Player } from './player.js?v=29';

const SAVED = 'https://raw.githubusercontent.com/ProJ-Yeet/yt-music-library/scans/dupes.json';

export function initDupes({ $, h, toast, thumb, formatDuration, CAT_BY_ID, songs, byId, nodup, markNodup, deleteSongs, volume }) {
  const PAGE = 60;
  let groups = []; // [[id, …], …], the copy to keep first
  let ticked = new Set();
  let shown = PAGE;
  let worker = null;
  let saved = null; // the last scan done on GitHub: { at, ids, groups: { mode: [[id, …], …] } }
  let from = ''; // where the groups on show come from
  let player = null;
  let playing = null;

  $('dupMode').replaceChildren(...MODES.map((m) => h('option', { value: m.id, title: m.hint }, `${m.name} (${m.hint.toLowerCase()})`)));
  $('dupMode').value = 'fuzzy';

  function stopWorker() { if (worker) worker.terminate(); worker = null; }

  // The saved result for the chosen mode, or a scan here when there is none.
  async function load() {
    stopWorker();
    groups = [];
    render('Loading the last scan…');
    try {
      const r = await fetch(SAVED, { cache: 'no-cache' });
      if (r.ok) saved = await r.json();
    } catch { /* offline: the copy loaded earlier, if any */ }
    if (!$('dupDlg').open || worker) return;
    if (saved && saved.groups) showSaved(); else scan();
  }
  function showSaved() {
    const seen = new Set(saved.ids);
    const fresh = songs().filter((v) => !seen.has(v.id)).length;
    from = `Scanned in the background ${new Date(saved.at).toLocaleString()}`
      + `${fresh ? `; ${fresh.toLocaleString()} newer song${fresh === 1 ? ' is' : 's are'} not in it, Scan now includes ${fresh === 1 ? 'it' : 'them'}` : ''}.`;
    take(saved.groups[$('dupMode').value] || []);
  }

  function take(found) {
    const mode = $('dupMode').value;
    ticked = new Set();
    shown = PAGE;
    groups = found.map((g) => g.map(alive).filter(Boolean).sort(keepFirst).map((v) => v.id)).filter((g) => g.length > 1);
    // Marked "not duplicates" since the scan.
    const apart = new Set(nodup());
    groups = groups.filter((g) => !g.every((a, i) => g.slice(i + 1).every((b) => apart.has(pairKey(a, b)))));
    // The likely ones first: many songs by different artists share a name.
    const mixed = new Map(groups.map((g) => [g, manyArtists(g.map(byId))]));
    groups.sort((a, b) => mixed.get(a) - mixed.get(b));
    // Similar titles are a guess, so a song you rated only starts ticked when
    // title and length are the same; one still to review may be ticked freely.
    suggest((id) => mode === 'exact' || byId(id).staged);
    render();
  }

  function scan() {
    stopWorker();
    const mode = $('dupMode').value;
    const list = songs();
    groups = [];
    render('Comparing…');
    worker = new Worker('js/dedupe-worker.js?v=31', { type: 'module' });
    worker.onerror = () => { $('dupStatus').textContent = 'The comparison could not run in this browser.'; };
    worker.onmessage = ({ data }) => {
      if (data.progress != null) { $('dupStatus').textContent = `Comparing ${list.length.toLocaleString()} songs… ${Math.round(data.progress * 100)}%`; return; }
      stopWorker();
      from = 'Scanned just now.';
      take(data.groups);
    };
    worker.postMessage({ songs: list.map((v) => ({ id: v.id, t: v.t || '', a: v.a || '', d: v.d || 0 })), mode, nodup: nodup() });
  }

  // Tick every copy but the best one; across different channels it is your call.
  function suggest(which) {
    for (const g of visible()) if (!manyArtists(g.map(byId))) for (const id of g.slice(1)) if (which(id)) ticked.add(id);
  }

  // Songs can be rated or deleted meanwhile, here or on another device.
  const alive = (id) => { const v = byId(id); return v && !v.del && !v.z ? v : null; };
  function visible() {
    const only = $('dupNew').checked;
    return groups.map((g) => g.filter(alive)).filter((g) => g.length > 1 && (!only || g.some((id) => byId(id).staged)));
  }

  function render(note = '') {
    const list = visible();
    const chosen = list.flat().filter((id) => ticked.has(id));
    $('dupStatus').textContent = note || (list.length
      ? `${list.length.toLocaleString()} group${list.length === 1 ? '' : 's'}, the copy worth keeping first. Ticked songs get deleted. ${from}`
      : `No duplicates found. ${from}`);
    $('dupGo').textContent = `🗑 Delete ticked (${chosen.length.toLocaleString()})`;
    $('dupGo').disabled = !chosen.length;
    $('dupList').replaceChildren(...list.slice(0, shown).map(groupEl),
      list.length > shown ? h('button', { type: 'button', class: 'btn ghost', onclick: () => { shown += PAGE; render(); } }, `Show more (${(list.length - shown).toLocaleString()} left)`) : '');
  }

  function groupEl(g) {
    const all = g.map(byId);
    return h('section', { class: 'dup-group' },
      h('div', { class: 'dup-head' },
        manyArtists(all) ? h('span', { class: 'dup-warn', title: 'Uploaded by different channels: listen before deleting' }, '⚠ different channels') : h('span', { class: 'muted' }, `${g.length} copies`),
        h('button', { type: 'button', class: 'btn ghost small', title: 'These are different songs: never list them together again',
          onclick: () => notDuplicates(g) }, 'Not duplicates')),
      all.map((v) => {
        const cat = CAT_BY_ID[v.c];
        return h('div', { class: `dup-row${playing === v.id ? ' previewing' : ''}` },
          h('input', { type: 'checkbox', checked: ticked.has(v.id), 'aria-label': `Delete ${v.t}`,
            onchange: (e) => { if (e.currentTarget.checked) ticked.add(v.id); else ticked.delete(v.id); render(); } }),
          h('button', { type: 'button', class: 'ap-play', 'aria-pressed': String(playing === v.id), title: playing === v.id ? 'Stop' : 'Listen',
            onclick: () => listen(playing === v.id ? null : v.id) }, playing === v.id ? '■' : '▶'),
          h('img', { src: thumb(v.id), alt: '', loading: 'lazy' }),
          h('div', { class: 'ap-text' }, h('div', { class: 'title', title: v.t }, v.t || v.id), h('div', { class: 'chan' }, v.a || '')),
          h('span', { class: 'dup-facts' }, formatDuration(v.d),
            v.staged ? h('span', { class: 'flair tag' }, 'not rated yet')
              : [h('span', { class: 'cat', 'data-c': v.c, title: cat ? cat.name : v.c }, cat ? cat.short : '?'), h('span', { class: 'dup-stars' }, '★'.repeat(v.s || 0)), v.r ? '✓' : '']));
      }));
  }

  async function notDuplicates(g) {
    const pairs = g.flatMap((a, i) => g.slice(i + 1).map((b) => pairKey(a, b)));
    groups = groups.filter((x) => !g.every((id) => x.includes(id)));
    for (const id of g) ticked.delete(id);
    render();
    try { await markNodup(pairs); } catch (e) { toast(`Could not save: ${e.code || e.message}`); }
  }

  function listen(id) {
    playing = id;
    $('dupPlayer').hidden = !id;
    if (id) {
      if (!player) player = new Player($('dupMount'));
      player.setVolume(volume());
      player.play(id);
    } else if (player) player.stop();
    render();
  }

  // Another mode of the same scan; a scan done here covers one mode.
  $('dupMode').addEventListener('change', () => { if (saved && !worker && from.startsWith('Scanned in')) showSaved(); else scan(); });
  $('dupScan').addEventListener('click', scan);
  $('dupNew').addEventListener('change', () => { shown = PAGE; render(); });
  $('dupAll').addEventListener('click', () => { suggest(() => true); render(); });
  $('dupNone').addEventListener('click', () => { ticked.clear(); render(); });
  $('dupGo').addEventListener('click', async () => {
    const list = visible();
    const ids = list.flat().filter((id) => ticked.has(id));
    const wiped = list.filter((g) => g.every((id) => ticked.has(id))).length;
    if (wiped && !confirm(`Every copy is ticked in ${wiped} group${wiped === 1 ? '' : 's'}, so nothing of ${wiped === 1 ? 'that song' : 'those songs'} would be left. Go on?`)) return;
    if (await deleteSongs(ids)) { for (const id of ids) ticked.delete(id); render(); }
  });
  $('dupDlg').addEventListener('close', () => {
    stopWorker();
    if (playing) listen(null);
  });

  function open(onlyNew = false) {
    $('dupNew').checked = onlyNew;
    $('dupDlg').showModal();
    if (onlyNew) scan(); else load(); // songs just collected are not in a saved scan
  }
  $('dupesBtn').addEventListener('click', () => open());
  return { open, refresh: () => { if ($('dupDlg').open && !worker) render(); } };
}
