// Apps that speak Anthropic or Ollama: their addresses on Running and in the sidebar, which model answers Claude model
// names (Settings), and a Help section. Server side: lib/features/compat.js.
{
  const base = () => (S.status.endpoint || `${location.origin}/v1`).replace(/\/v1\/?$/, '');
  const toHelp = () => { go('help'); setTimeout(() => { const el = document.getElementById('help-compat'); if (el) el.scrollIntoView({ block: 'start' }); }, 60); };
  const row = (label, value, copyText) => h('div', { class: 'compat-row' },
    h('div', { class: 'grow' }, h('div', { class: 'compat-label' }, label), h('div', { class: 'mono compat-val', title: value }, value)),
    h('button', { class: 'btn quiet', 'aria-label': `Copy the address for ${label}`, onclick: () => copy(copyText || value) }, icon(I.copy), 'Copy'));

  // ---- Running: under the address for all apps ----
  HOOKS.runningHead.push(() => h('div', { class: 'card compat' },
    h('div', { class: 'compat-head' }, h('b', {}, 'Other kinds of apps'), h('small', {}, 'The same models, for apps that speak Anthropic\'s or Ollama\'s language instead.'),
      h('button', { class: 'btn quiet', onclick: toHelp }, 'How to set them up')),
    row('Anthropic apps (Claude Code)', `ANTHROPIC_BASE_URL=${base()}`),
    row('Ollama apps', base())));

  // ---- the sidebar: a quiet line under the address ----
  const side = () => {
    const el = document.getElementById('address'); if (!el || !el.childNodes.length || el.querySelector('.compat-side')) return;
    el.append(h('button', { class: 'compat-side', title: 'Claude Code and Ollama apps use the same address without /v1', onclick: toHelp }, 'Claude Code and Ollama apps too'));
  };
  HOOKS.boot.push(() => { setTimeout(side, 0); });
  HOOKS.poll.push(side);

  // ---- Settings: which model answers when an app asks for a Claude model ----
  const CP = { data: null, loading: false };
  HOOKS.settings.push(() => {
    const box = h('div', {});
    const paint = () => {
      const D = CP.data;
      const cur = D ? D.claudeModel : ((S.status.features && S.status.features.compat) || {}).claudeModel || '';
      const choices = D ? D.choices.slice() : [];
      if (cur && !choices.includes(cur)) choices.unshift(cur);
      const sel = h('select', { class: 'field compat-sel', 'aria-label': 'Answer Claude model names with', disabled: !D,
        onchange: attempt(async e => { CP.data = await api('compat', 'POST', { claudeModel: e.target.value }); toast(e.target.value ? `Claude model names now go to ${e.target.value}` : 'Claude model names go to the running model'); paint(); }) },
        h('option', { value: '' }, 'The running model, when only one runs'),
        choices.map(c => h('option', { value: c, selected: c === cur }, c)));
      put(box, h('div', { class: 'section-title' }, 'Anthropic and Ollama apps'),
        h('div', { class: 'card rows' },
          h('div', {}, h('div', { class: 'grow' }, h('div', {}, 'Answer Claude model names with'),
            h('small', { class: 'compat-wrap' }, 'Claude Code asks for models by Claude names, such as claude-sonnet-4-5. Choose which of your models or presets answers them. A model that is not running starts by itself. An app can also name one of your models directly, for example with ANTHROPIC_MODEL.')), sel),
          h('div', {}, h('div', { class: 'grow' }, h('small', { class: 'compat-wrap' }, 'Apps that speak Anthropic use ', h('span', { class: 'mono' }, base()), ' as their base URL. Ollama apps use the same address, or ', h('span', { class: 'mono' }, `${base()}/ollama`), '. Your own Ollama is not affected.')),
            h('button', { class: 'btn', onclick: toHelp }, 'How to set them up'))));
    };
    paint();
    if (!CP.loading) { CP.loading = true; api('compat').then(d => { CP.data = d; if (box.isConnected) paint(); }).catch(() => {}).finally(() => { CP.loading = false; }); }
    return box;
  });

  // ---- Help: a section after "Using models from other apps" ----
  const coreHelp = VIEWS.help;
  VIEWS.help = () => {
    const el = coreHelp();
    try {
      const code = t => h('code', {}, t);
      const p = (...kids) => h('p', {}, kids);
      const list = (...items) => h('ul', {}, items.map(i => h('li', {}, i)));
      const b = base();
      const claudeCmd = `ANTHROPIC_BASE_URL=${b}\nANTHROPIC_AUTH_TOKEN=switchboard\nANTHROPIC_MODEL=<a model name from Running>`;
      const sec = h('section', { class: 'card help-sec', id: 'help-compat' }, h('h2', {}, 'Apps that speak Anthropic or Ollama'),
        p('Some apps only speak Anthropic\'s language (Claude Code, and apps built with Anthropic\'s libraries) or Ollama\'s. Switchboard speaks both at its own address too, with every engine and every model. Load on demand and the request log work the same way.'),
        h('h3', {}, 'Claude Code and other Anthropic apps'),
        p('Set these before you start the app. Leave out /v1: the app adds it.'),
        h('div', { class: 'cmd compat-cmd', style: { cursor: 'pointer' }, title: 'Copy', onclick: () => copy(claudeCmd) }, claudeCmd),
        list(
          ['Any text works as the token. Without one, Claude Code asks you to sign in.'],
          ['Claude Code asks for Claude models by name, such as ', code('claude-sonnet-4-5'), '. The model chosen in ', h('a', { href: '#settings', onclick: e => { e.preventDefault(); go('settings'); } }, 'Settings'), ' under Answer Claude model names with answers them. With none chosen, the running model answers, if only one runs.'],
          'Tools, pictures and thinking are passed on, when the model can do them. Claude Code works best with a large model that is good at using tools, started with a long context (32K tokens or more).',
          'Prompt caching, PDF files and Anthropic\'s own tools, such as web search, are not available.'),
        h('h3', {}, 'Ollama apps'),
        p('Give the app ', code(b), ' as the Ollama address. If the app needs its own path, use ', code(`${b}/ollama`), '.'),
        list(
          'The app sees the models it can use here: the running ones, and with load on demand those it can start.',
          'Downloading, deleting and changing models is done in Switchboard. If the app tries, it is told so and nothing changes.',
          'The context length is set when a model starts in Switchboard. An app\'s own setting for it (num_ctx) is not used.',
          'This is a separate address. The real Ollama on this computer keeps its own (usually port 11434) and is not touched.'),
        h('h3', {}, 'From other devices'),
        p('With Other devices turned on in Settings, use the address shown there without /v1, and a key. Anthropic apps take the key as their API key. Most Ollama apps cannot send a key, so put it in the address instead: ', code('http://<address>:<port>/key/<your key>'), '.'));
      const apps = el.querySelector('#help-apps');
      if (apps) apps.after(sec); else el.append(sec);
      const toc = el.querySelector('.help-toc');
      if (toc) {
        const chip = h('button', { class: 'chip', onclick: () => sec.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, 'Anthropic and Ollama apps');
        const after = [...toc.children].find(c => c.textContent === 'Using models from other apps');
        if (after) after.after(chip); else toc.append(chip);
      }
    } catch (e) { console.error('The Anthropic and Ollama help could not be added:', e); }
    return el;
  };
}
