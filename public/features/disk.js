// Storage: what takes the space, and what can be freed. Deleting a model uses the core's own delete (deleteModel),
// which shows exactly which files go and asks for confirmation by the model's name.
NAV.splice(NAV.findIndex(n => n[0] === 'models') + 1, 0, ['disk', 'Storage']);
I.disk = 'M4 14h16|M6 5h12l2 9v5H4v-5l2-9Z|M8 17h.01|M12 17h.01';
const DK = { at: 0, data: null, filter: 'all', months: 3, loading: false, error: null };
const DK_FORMAT = { gguf: 'GGUF', safetensors: 'Hugging Face folders', basalt: 'Basalt', diffusers: 'Image pipelines', lmstudio: 'LM Studio', bin: 'Other files (.bin)' };
const dkFormat = f => DK_FORMAT[f] || f.toUpperCase();
const dkDay = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const dkSize = n => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n > 0 && n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : n === 0 ? '0 MB' : gb(n));
const dkLast = m => (m.live ? 'Running now' : m.last ? `Last started ${ago(m.last)}` : 'Not started since tracking began');

async function dkLoad() {
  DK.loading = true; DK.at = Date.now();
  try { DK.data = await api('disk'); DK.error = null; } catch (e) { DK.error = e.message; }
  DK.loading = false;
  if (S.view === 'disk' && !sheetClose) renderMain();
}
// a model as the core knows it (deleteModel and the convert sheet take the library's own object)
const dkModel = r => S.lib.models.find(m => m.id === r.id) || r;

function dkDrive(root) {
  const d = root.drive; if (!d) return h('small', {}, 'Free space not known');
  const used = d.total - d.free, other = Math.max(0, used - root.bytes);
  const pct = n => `${Math.max(0, Math.min(100, n / d.total * 100))}%`;
  return h('div', { class: 'dk-drive' },
    h('div', { class: 'dk-bar', role: 'img', 'aria-label': `${dkSize(root.bytes)} of models, ${dkSize(d.free)} free of ${dkSize(d.total)}` },
      h('i', { class: 'models', style: { width: pct(root.bytes) } }), h('i', { class: 'other', style: { width: pct(other) } })),
    h('small', {}, `${dkSize(d.free)} free of ${dkSize(d.total)} on ${d.name}`));
}

const dkTable = (label, rows) => h('div', { class: 'card tbl disk-tbl', role: 'table', 'aria-label': label }, colHeads('disk-row', [['c-model', 'Model'], ['c-quant', 'Quantisation'], ['c-format', 'Format'], ['c-where', 'From'], ['c-last', 'Last started'], ['c-num c-size', 'Size'], ['c-acts', '']]), rows);
function dkRow(r) {
  const m = dkModel(r);
  const convert = window.SBConvert && window.SBConvert.convertible(m);
  const where = r.repo || (r.file && r.root && r.file.startsWith(r.root) ? (r.file.slice(r.root.length).split(/[\\/]/).filter(Boolean).slice(0, -1).join('/') || r.root.split(/[\\/]/).pop()) : r.source);
  return h('div', { class: 'tbl-row disk-row', role: 'row' },
    h('div', { class: 'c-model', role: 'cell' }, h('span', { class: 't', title: r.file }, r.name)),
    h('div', { class: 'c-quant', role: 'cell', title: r.quant || '' }, r.quant || '–'), h('div', { class: 'c-format', role: 'cell' }, dkFormat(r.format)),
    h('div', { class: 'c-where', role: 'cell', title: where || '' }, where),
    h('div', { class: 'c-last', role: 'cell', title: dkLast(r) }, r.live ? h('span', { class: 'state' }, h('span', { class: 'dot ready', 'aria-hidden': 'true' }), 'Running') : r.last ? ago(r.last) : 'Not yet'),
    h('div', { class: 'c-num c-size', role: 'cell' }, gb(r.size)),
    h('div', { class: 'c-acts', role: 'cell' },
      convert ? h('button', { class: 'btn quiet', onclick: () => window.SBConvert.open(m) }, 'Convert…') : null,
      h('button', { class: 'btn danger', disabled: r.live, title: r.live ? 'Stop it first' : null, onclick: attempt(async () => { await deleteModel(m); DK.at = 0; dkLoad(); }) }, 'Delete…')));
}

VIEWS.disk = () => {
  const LEDE = 'What takes the space on your drives, and what you can free.';
  if (!DK.loading && Date.now() - DK.at > 3000) dkLoad();
  const D = DK.data;
  if (!D) return h('div', { class: 'page' }, head('Storage', LEDE), DK.error ? h('div', { class: 'notice warn' }, DK.error) : h('div', { class: 'card empty' }, 'Measuring…'));
  const total = D.formats.reduce((a, f) => a + f.bytes, 0);
  const cutoff = Date.now() - DK.months * 30.4 * 864e5;
  const stale = m => !m.live && (!m.last || m.last < cutoff);
  const rows = D.models.filter(m => DK.filter === 'all' || stale(m));
  const staleBytes = D.models.filter(stale).reduce((a, m) => a + m.size, 0);
  const byId = new Map(D.models.map(m => [m.id, m]));
  const O = D.own;

  const seg = h('div', { class: 'seg', role: 'tablist' },
    h('button', { class: DK.filter === 'all' ? 'on' : '', onclick: () => { DK.filter = 'all'; renderMain(); } }, 'All models'),
    h('button', { class: DK.filter === 'stale' ? 'on' : '', onclick: () => { DK.filter = 'stale'; renderMain(); } }, 'Not used lately'));
  const months = h('select', { class: 'field', 'aria-label': 'Not used in', onchange: e => { DK.months = +e.target.value; DK.filter = 'stale'; renderMain(); } },
    [1, 3, 6, 12].map(n => h('option', { value: n, selected: DK.months === n }, `Not used in ${n} month${n > 1 ? 's' : ''}`)));

  const clearLogs = attempt(async () => {
    const pl = await api('disk/logs/clear', 'POST', {});
    if (!pl.count) { toast('No log is older than a week'); return dkLoad(); }
    if (!await ask({ title: `Clear ${pl.count} old log${pl.count > 1 ? 's' : ''}?`, text: `Logs of models that are not running and were last written more than 7 days ago. This frees ${dkSize(pl.bytes)}. The models themselves are not touched.`, action: 'Clear logs', danger: true })) return;
    const r = await api('disk/logs/clear', 'POST', { confirm: true });
    toast(r.failed.length ? `${r.cleared} cleared. ${r.failed.length} could not be removed.` : `${r.cleared} log${r.cleared === 1 ? '' : 's'} cleared, ${dkSize(r.freed)} freed`, !!r.failed.length); dkLoad();
  });
  const deleteLeft = attempt(async () => {
    const pl = await api('disk/leftovers/delete', 'POST', {});
    if (!pl.files.length) { toast('Nothing to delete'); return dkLoad(); }
    const ok = await ask({ title: 'Delete unfinished downloads?', wide: true, safe: true, danger: true, action: 'Delete permanently',
      text: `These downloads stopped more than 7 days ago and were never finished. Deleting them frees ${dkSize(pl.bytes)}. A download started again begins from the start.`,
      detail: h('div', { class: 'del-list' }, pl.files.map(f => h('div', {}, h('span', { class: 'mono', title: f.path }, f.path), h('small', {}, dkSize(f.bytes))))) });
    if (!ok) return;
    const r = await api('disk/leftovers/delete', 'POST', { confirm: true, paths: pl.files.map(f => f.path) });
    toast(r.failed.length ? `${r.deleted} deleted. ${r.failed.length} could not be removed.` : `${dkSize(r.freed)} freed`, !!r.failed.length); dkLoad();
  });

  return h('div', { class: 'page dk' }, head('Storage', LEDE, h('button', { class: 'btn', onclick: () => { dkLoad(); toast('Measured again'); } }, 'Measure again')),
    window.SBCleanup ? window.SBCleanup.card() : null,
    h('div', { class: 'section-title' }, 'Model folders'),
    h('div', { class: 'card rows dk-roots' }, D.roots.map(r => h('div', {},
      h('div', { class: 'grow' }, h('div', { class: 'mono', title: r.path }, r.path), h('small', {}, r.missing ? 'Not available right now' : `${r.models} model${r.models === 1 ? '' : 's'}, ${dkSize(r.bytes)}`)),
      r.missing ? null : dkDrive(r)))),

    total ? [h('div', { class: 'section-title' }, 'By kind of file'),
      h('div', { class: 'card rows dk-formats' }, D.formats.map(f => h('div', {}, h('span', { class: 'dk-f' }, dkFormat(f.format)),
        h('span', { class: 'dk-bar', 'aria-hidden': 'true' }, h('i', { class: 'models', style: { width: `${f.bytes / total * 100}%` } })), h('span', { class: 'dk-n' }, `${f.models} model${f.models === 1 ? '' : 's'}`), h('span', { class: 'dk-n' }, dkSize(f.bytes)))))] : null,

    D.groups.length ? [h('div', { class: 'section-title' }, 'The same model in several forms'),
      h('p', { class: 'dk-note' }, 'These look like one model kept more than once: in other formats, other sizes, or as a second copy. Keeping the one you use is usually enough.'),
      D.groups.map(g => [h('p', { class: 'dk-ghead' }, h('b', {}, g.label), ` ${g.ids.length} forms, ${dkSize(g.bytes)}.`, g.sameSize ? h('span', { class: 'warn-text' }, ' Same size: likely the same file twice.') : null),
        dkTable(`Forms of ${g.label}`, g.ids.map(id => byId.get(id)).filter(Boolean).map(dkRow))])] : null,

    h('div', { class: 'dk-listhead' }, h('div', { class: 'section-title grow' }, 'Models by size'), seg, months),
    DK.filter === 'stale' ? h('p', { class: 'dk-note' }, `${rows.length} model${rows.length === 1 ? '' : 's'}, ${dkSize(staleBytes)}, not started in ${DK.months} month${DK.months > 1 ? 's' : ''}. Starts are tracked since ${dkDay(D.since)}; earlier ones count where RoundHouse remembered the settings used.`) : null,
    rows.length ? dkTable('Models by size', rows.map(dkRow)) : h('div', { class: 'card empty' }, h('h3', {}, 'Nothing here'), h('p', {}, `Every model was started in the last ${DK.months} month${DK.months > 1 ? 's' : ''}.`)),

    h('div', { class: 'section-title' }, 'RoundHouse\'s own files'),
    h('div', { class: 'card rows dk-own' },
      h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Engine logs'), h('small', { title: O.logs.path }, `${dkSize(O.logs.bytes)} in ${O.logs.files} file${O.logs.files === 1 ? '' : 's'}${O.logs.old.count ? `, ${O.logs.old.count} older than a week, ${dkSize(O.logs.old.bytes)}` : ', none older than a week'}`)),
        h('button', { class: 'btn', disabled: !O.logs.old.count, onclick: clearLogs }, 'Clear old logs')),
      h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Engine options'), h('small', { title: O.options.path }, `${dkSize(O.options.bytes)}, what was read from each engine's help, read again when needed`))),
      h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Unfinished downloads'), h('small', {}, O.leftovers.count ? `${O.leftovers.count} file${O.leftovers.count > 1 ? 's' : ''} untouched for over a week, ${dkSize(O.leftovers.bytes)}` : 'None left over for more than a week')),
        O.leftovers.count ? h('button', { class: 'btn danger', onclick: deleteLeft }, 'Delete…') : null),
      O.tools ? h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Conversion tools'), h('small', { title: O.tools.path }, `${dkSize(O.tools.bytes)} in ${O.tools.path}, kept for the next conversion`))) : null));
};
