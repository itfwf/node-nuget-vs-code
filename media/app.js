'use strict';

const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const send = (type, data) => vscode.postMessage({ type, id, ...data });
const list = $('list'), detail = $('detail'), query = $('query');
const summaries = new Map();
const expanded = { direct: true, indirect: false };
let id, project, selected, info, busy, checking, frame, lastName;
let tab = 'installed', term = '', results = [], searching = false, searchError = '';

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}
function button(cls, label, action) {
  const b = el('button', cls, label);
  b.onclick = action;
  return b;
}
function notice(message) {
  $('notice').textContent = message || '';
  $('notice').hidden = !message;
}
function closeDetails() {
  detail.classList.remove('open');
}
function pick(row, open = true) {
  selected = row;
  info = null;
  if (open && row) detail.classList.add('open');
  else closeDetails();
  if (row && row.registry !== false) send('details', { name: row.name, installed: row.installed });
  renderDetails();
  detail.scrollTop = 0;
  renderList();
}

function rowButton(row) {
  const b = button('row' + (row === selected ? ' selected' : ''), '', () => pick(row));
  b.title = row.name;
  const name = el('span', 'name');
  name.append(icon('cube'), el('span', 'truncate', row.name));
  if (!['prod', 'transitive'].includes(row.kind)) name.append(el('span', 'badge ' + row.kind, row.kind));
  const summary = summaries.get(row.name);
  const installed = el('span', 'code truncate' + (!row.installed ? ' warning' : ''), row.installed || 'Missing');
  installed.title = row.installed || 'Not installed';
  b.append(name, installed);
  const status = el('span', 'status code');
  if (row.kind === 'transitive' || !row.registry) status.append(el('small', '', '—'));
  else if (summary?.error) {
    status.append(el('small', 'warning', 'Failed'));
    status.title = summary.error;
  } else if (summary?.target) {
    if (summary.update) {
      status.classList.add(summary.update === 'major' ? 'warning' : 'good');
      status.append(icon('up'));
      status.title = summary.update + ' update';
    }
    status.append(el('span', 'truncate', summary.target));
  } else status.textContent = summary ? '—' : '…';
  b.append(status);
  return b;
}

function group(fragment, key, label, rows) {
  if (!rows.length) return;
  const header = button('group', '', () => {
    expanded[key] = !expanded[key];
    renderList();
    list.querySelector('[data-group="' + key + '"]')?.focus();
  });
  header.dataset.group = key;
  header.setAttribute('aria-expanded', expanded[key]);
  header.append(icon('chevron'), el('span', '', label), el('span', 'count', rows.length));
  fragment.append(header);
  if (!expanded[key]) return;
  const headings = el('div', 'columns');
  for (const text of ['Package', 'Installed', 'Available']) headings.append(el('span', '', text));
  fragment.append(headings);
  for (const row of rows) fragment.append(rowButton(row));
}
function renderList() {
  if (!project) return;
  const updates = project.direct.filter(p => summaries.get(p.name)?.update);
  $('total').textContent = project.direct.length;
  $('updates').textContent = updates.length;
  const failed = [...summaries.values()].filter(s => s.error).length;
  $('status').textContent = busy ? 'Applying change…' : checking ? 'Checking npm…' :
    failed ? failed + ' lookup errors' : 'npm';
  const fragment = document.createDocumentFragment();
  if (tab === 'discover') {
    for (const row of results) {
      const result = button('result' + (selected === row ? ' selected' : ''), '', () => pick(row));
      const name = el('span', 'name');
      name.append(icon('cube'), el('span', 'truncate', row.name), el('span', 'space'), el('span', 'code', row.version));
      result.append(name, el('small', 'truncate', row.description));
      fragment.append(result);
    }
    if (!results.length) fragment.append(el('div', 'empty', searching ? 'Searching npm…' :
      searchError || (term ? 'No packages found.' : 'Enter a package name and press Enter to search npm.')));
  } else {
    const filter = row => row.name.toLowerCase().includes(query.value.toLowerCase().trim());
    if (tab === 'installed') {
      group(fragment, 'direct', 'Direct dependencies', project.direct.filter(filter));
      group(fragment, 'indirect', 'Transitive dependencies', project.indirect.filter(filter));
    } else group(fragment, 'direct', 'Available updates', updates.filter(filter));
    if (!fragment.childNodes.length) {
      const message = query.value ? 'No matching packages.' : tab === 'installed' ? 'No dependencies declared.' :
        checking ? 'Checking for updates…' : failed ? 'No updates found among packages checked successfully.' : 'No updates available.';
      fragment.append(el('div', 'empty', message));
    }
  }
  const pos = [...list.querySelectorAll('button')].indexOf(document.activeElement);
  list.replaceChildren(fragment);
  if (pos >= 0) list.querySelectorAll('button')[pos]?.focus({ preventScroll: true });
}

function fact(label, text) {
  const item = el('div', 'fact');
  item.append(el('small', '', label), el('span', 'code', text));
  return item;
}

function renderDetails() {
  detail.replaceChildren();
  if (!selected) return;
  const row = selected;
  const title = el('div', 'title');
  const heading = el('div');
  heading.append(el('h2', '', row.name));
  const kind = { prod: 'Production', dev: 'Development', peer: 'Peer', optional: 'Optional', transitive: 'Transitive' }[row.kind];
  heading.append(el('small', '', [kind || 'npm', info?.license].filter(Boolean).join('  ·  ')));
  const back = button('back', '', closeDetails);
  back.setAttribute('aria-label', 'Close details');
  back.append(icon('close'));
  title.append(icon('cube'), heading, back);
  detail.append(title);
  if (info?.description || row.description) detail.append(el('p', '', info?.description || row.description));
  if (row.kind) {
    const facts = el('div', 'facts');
    facts.append(fact('Installed', row.installed || 'Missing'), fact('Requested', row.spec || 'Indirect'));
    detail.append(facts);
  }
  const reason = project.manager ? project.manager + ' project. Changes require npm.' : row.readOnly;
  if (reason) detail.append(el('p', '', reason));
  if (!info) {
    if (row.registry !== false) detail.append(el('p', '', 'Loading versions…'));
    return;
  }
  if (info.error) {
    detail.append(el('p', 'warning', info.error), button('', 'Try again', () => pick(row)));
    return;
  }
  if (!info.versions.length) {
    detail.append(el('p', '', 'No stable releases. Enable Prerelease to see more.'));
    return;
  }
  const version = el('select');
  version.id = 'version';
  version.setAttribute('aria-label', 'Target version');
  for (const v of info.versions) version.add(new Option(v, v));
  const target = info.changes[info.target] || !info.versions.includes(row.installed) ? info.target : row.installed;
  const badge = el('span');
  version.value = target;
  const dev = el('input');
  dev.type = 'checkbox';
  const apply = button('primary', '', () => send('change', {
    name: row.name, version: version.value, add: !row.kind, dev: dev.checked,
  }));
  const items = el('div');
  function select(v) {
    version.value = v;
    const change = info.changes[v];
    badge.className = change && row.installed ? 'badge ' + change : '';
    badge.textContent = change && row.installed ? change + ' update' : '';
    apply.disabled = busy || !change;
    apply.textContent = busy ? 'Applying…' : !row.installed ? 'Install' :
      row.installed === v ? 'Installed' : apply.disabled ? 'Older version' : 'Upgrade';
    for (const item of items.children) item.classList.toggle('active', item.dataset.version === v);
  }
  version.onchange = () => select(version.value);
  if (!reason) {
    const caption = el('div', 'caption');
    caption.append(el('h3', '', 'Target version'), el('span', 'space'));
    caption.append(badge);
    const change = el('div', 'change');
    change.append(version, apply);
    detail.append(caption, change);
    if (!row.kind) {
      const label = el('label');
      label.append(dev, 'Development dependency');
      detail.append(label);
    }
  }
  const releaseHead = el('div', 'releaseHead');
  releaseHead.append(el('h3', '', 'Versions'), el('span', 'count', info.versions.length));
  detail.append(releaseHead, items);
  let count = 0;
  const more = button('', 'Show more versions', () => { more.remove(); appendVersions(); });
  function appendVersions() {
    for (const v of info.versions.slice(count, count + 40)) {
      const item = reason ? el('div', 'release') : button('release', '', () => select(v));
      item.dataset.version = v;
      item.append(el('span', 'code', v), el('span', 'space'));
      if (v === info.latest) item.append(el('span', 'badge latest', 'latest'));
      if (v.includes('-')) item.append(el('span', 'badge prerelease', 'pre'));
      if (v === row.installed) item.append(el('span', 'badge', 'installed'));
      items.append(item);
      count++;
    }
    if (count < info.versions.length) detail.append(more);
    select(version.value);
  }
  appendVersions();
}

function switchTab(value) {
  tab = value;
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', b.dataset.tab === tab);
  expanded.direct = true;
  query.placeholder = tab === 'discover' ? 'Search npm and press Enter' : 'Search ' + (tab === 'installed' ? 'installed packages' : 'updates');
  query.value = tab === 'discover' ? term : '';
  list.scrollTop = 0;
  pick(tab === 'installed' ? project?.direct[0] : tab === 'updates' ?
    project?.direct.find(r => summaries.get(r.name)?.update) : results[0], false);
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => switchTab(b.dataset.tab);
$('refresh').onclick = () => send('refresh');
$('log').onclick = () => send('log');
$('folder').onchange = e => send('folder', { index: e.target.selectedIndex });
$('pre').onchange = e => {
  send('prerelease', { value: e.target.checked });
  if (selected) pick(selected, detail.classList.contains('open'));
};
query.oninput = () => {
  if (tab !== 'discover') {
    expanded.indirect = Boolean(query.value.trim());
    if (selected && !selected.name.toLowerCase().includes(query.value.trim().toLowerCase())) pick(null);
    else renderList();
    closeDetails();
  }
};
query.onkeydown = e => {
  if (e.key !== 'Enter' || !query.value.trim()) return;
  if (tab !== 'discover') return list.querySelector('.row')?.click();
  term = query.value.trim();
  results = [];
  searchError = '';
  searching = true;
  pick(null);
  send('search', { term });
};
document.onkeydown = e => { if (e.key === 'Escape') closeDetails(); };
window.addEventListener('message', ({ data: msg }) => {
  if (msg.type === 'loading') {
    id = msg.id;
    lastName = selected?.name;
    project = selected = info = null;
    summaries.clear();
    results = [];
    searching = false;
    term = searchError = '';
    list.replaceChildren();
    $('total').textContent = $('updates').textContent = '';
    $('folder').replaceChildren();
    detail.replaceChildren();
    closeDetails();
    notice('');
    $('status').textContent = 'Reading project…';
    return;
  }
  if (msg.id !== id) return;
  switch (msg.type) {
    case 'folders':
      $('folder').replaceChildren(...msg.folders.map(label => new Option(label, label)));
      $('folder').selectedIndex = msg.index;
      break;
    case 'project':
      project = msg.project;
      checking = true;
      switchTab('installed');
      if (lastName && project.direct.some(r => r.name === lastName)) pick(project.direct.find(r => r.name === lastName), false);
      break;
    case 'summary':
      summaries.set(msg.name, msg);
      if (!frame) frame = requestAnimationFrame(() => { frame = null; renderList(); });
      break;
    case 'complete':
      checking = false;
      renderList();
      break;
    case 'details':
      if (selected?.name === msg.info.name) { info = msg.info; renderDetails(); }
      break;
    case 'results':
      if (msg.term !== term) break;
      searching = false;
      searchError = msg.error;
      results = (msg.results || []).map(result => ({ ...result, ...project.direct.find(r => r.name === result.name) }));
      if (tab === 'discover') pick(results[0], false);
      break;
    case 'busy':
      busy = msg.value;
      $('folder').disabled = $('refresh').disabled = busy;
      if (busy) notice('');
      renderDetails();
      renderList();
      break;
    case 'error':
      notice(msg.message);
      if (!project) $('status').textContent = 'Could not load';
      break;
  }
});
send('ready');
