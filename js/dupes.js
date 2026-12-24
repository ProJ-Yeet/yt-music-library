// 🧹 Duplicates: finds the same song twice in the library, and in the songs
// waiting for review, and deletes the copies you tick. Nothing here needs
// YouTube: a deleted song leaves its playlist on the userscript's next sync.
import { MODES, keepFirst, manyArtists, pairKey } from './dedupe.js?v=31';
import { Player } from './player.js?v=29';

export function initDupes({ $, h, toast, thumb, formatDuration, CAT_BY_ID, songs, byId, nodup, markNodup, deleteSongs, volume }) {
  const PAGE = 60;
  let groups = []; // [[id, …], …], the copy to keep first
  let ticked = new Set();
  let shown = PAGE;
  let worker = null;
  let player = null;
  let playing = null;

  $('dupMode').replaceChildren(...MODES.map((m) => h('option', { value: m.id, title: m.hint }, `${m.name} (${m.hint.toLowerCase()})`)));
  $('dupMode').value = 'fuzzy';

  function scan() {
    if (worker) worker.terminate();
    const mode = $('dupMode').value;
    const list = songs();
    groups = [];
    ticked = new Set();
    shown = PAGE;
    render('Comparing…');
    worker = new Worker('js/dedupe-worker.js?v=31', { type: 'module' });
    worker.onerror = () => { $('dupStatus').textContent = 'The comparison could not run in this browser.'; };
    worker.onmessage = ({ data }) => {
      if (data.progress != null) { $('dupStatus').textContent = `Comparing ${list.length.toLocaleString()} songs… ${Math.round(data.progress * 100)}%`; return; }
      worker.terminate();
      worker = null;
      groups = data.groups.map((g) => g.map((id) => byId(id)).filter(Boolean).sort(keepFirst).map((v) => v.id)).filter((g) => g.length > 1);
      // The likely ones first: many songs by different artists share a name.
      const mixed = new Map(groups.map((g) => [g, manyArtists(g.map(byId))]));
      groups.sort((a, b) => mixed.get(a) - mixed.get(b));
      // Similar titles are a guess, so a song you rated only starts ticked when
      // title and length are the same; one still to review may be ticked freely.
      suggest((id) => mode === 'exact' || byId(id).staged);
      render();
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
      ? `${list.length.toLocaleString()} group${list.length === 1 ? '' : 's'}, the copy worth keeping first. Ticked songs get deleted.`
      : 'No duplicates found.');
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

  $('dupMode').addEventListener('change', scan);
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
    if (worker) { worker.terminate(); worker = null; }
    if (playing) listen(null);
  });

  function open(onlyNew = false) {
    $('dupNew').checked = onlyNew;
    $('dupDlg').showModal();
    scan();
  }
  $('dupesBtn').addEventListener('click', () => open());
  return { open, refresh: () => { if ($('dupDlg').open && !worker) render(); } };
}
