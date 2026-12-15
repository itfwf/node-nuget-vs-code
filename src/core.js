'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { spawn } = require('cross-spawn');
const semver = require('semver');

const sections = {
  peerDependencies: 'peer',
  devDependencies: 'dev',
  dependencies: 'prod',
  optionalDependencies: 'optional',
};
const saveFlags = { prod: '--save-prod', dev: '--save-dev', optional: '--save-optional' };
const validName = name => typeof name === 'string' && name.length <= 214 &&
  /^(?:@[a-z0-9_~-][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i.test(name);
const clean = value => stripVTControlCharacters(String(value ?? '')).replace(/[\x00-\x1f\x7f]/g, ' ').trim();

async function manifest(dir) {
  const file = path.join(dir, 'package.json');
  try {
    return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`Cannot read ${file} — ${e.message}`, { cause: e });
  }
}

function declarations(pkg, root) {
  const result = new Map();
  for (const [section, kind] of Object.entries(sections)) {
    if (!root && kind === 'dev') continue;
    for (const [name, spec] of Object.entries(pkg[section] || {})) {
      if (validName(name)) result.set(name, { name, kind, spec: String(spec) });
    }
  }
  return [...result.values()];
}

// Follow actual dependency edges, including hoisted packages and nested copies.
// Reading manifests directly also works when a package hides them via exports.
async function inventory(cwd, includeIndirect = true) {
  const root = await fs.realpath(cwd);
  const pkg = await manifest(root);
  const cache = new Map();
  async function resolve(from, name) {
    for (let dir = from; ; dir = path.dirname(dir)) {
      if (path.basename(dir) !== 'node_modules') {
        const location = path.join(dir, 'node_modules', name);
        if (!cache.has(location)) {
          cache.set(location, (async () => {
            try {
              const data = await manifest(location);
              const real = await fs.realpath(location);
              return { data, real, linked: real !== location };
            } catch (e) {
              if (['ENOENT', 'ENOTDIR'].includes(e.cause?.code || e.code)) return null;
              throw e;
            }
          })());
        }
        const found = await cache.get(location);
        if (found) return found;
      }
      if (dir === path.dirname(dir)) return null;
    }
  }
  const direct = [];
  const indirect = new Map();
  const visited = new Set([root]);
  const queue = declarations(pkg, true).map(dep => ({ from: root, dep, direct: true }));
  while (queue.length) {
    await Promise.all(queue.splice(0, 40).map(async item => {
      const { name, spec, kind } = item.dep;
      const found = await resolve(item.from, name);
      const installed = found?.data.version || null;
      const key = name + '@' + installed;
      const registry = !found?.linked && Boolean(semver.validRange(spec) || spec === 'latest');
      if (item.direct) {
        const readOnly = !registry ? 'Local, linked or non-semver dependency' :
          kind === 'peer' ? 'Peer dependency managed by its consumer' :
          pkg.peerDependencies?.[name] ? 'Also declared as a peer dependency' : '';
        direct.push({ name, spec, installed, kind, registry, readOnly });
      } else if (found) {
        indirect.set(key, { name, installed, kind: 'transitive', registry,
          readOnly: 'Managed by a parent dependency' });
      }
      if (!includeIndirect || !found || visited.has(found.real)) return;
      visited.add(found.real);
      for (const dep of declarations(found.data, false)) queue.push({ from: found.real, dep });
    }));
  }
  for (const row of direct) indirect.delete(row.name + '@' + row.installed);
  const sort = (a, b) => a.name.localeCompare(b.name) ||
    String(b.installed).localeCompare(String(a.installed), 'en', { numeric: true });
  const manager = await otherManager(root, pkg);
  return { name: pkg.name || path.basename(root), manager,
    direct: direct.sort(sort), indirect: [...indirect.values()].sort(sort) };
}

async function otherManager(dir, pkg) {
  for (;;) {
    const manager = pkg?.packageManager?.split('@')[0];
    if (manager) return manager === 'npm' ? null : manager;
    const files = await fs.readdir(dir);
    if (files.includes('package-lock.json') || files.includes('npm-shrinkwrap.json')) return null;
    for (const [file, name] of [['yarn.lock', 'Yarn'], ['pnpm-lock.yaml', 'pnpm'], ['bun.lock', 'Bun'], ['bun.lockb', 'Bun']]) {
      if (files.includes(file)) return name;
    }
    if (dir === path.dirname(dir)) return null;
    dir = path.dirname(dir);
    pkg = await manifest(dir).catch(() => null);
    if (pkg && !pkg.workspaces) return null;
  }
}

function npm(cwd, args, { signal, write = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', args, {
      cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal,
      timeout: write ? 0 : 30000,
    });
    let stdout = '', stderr = '';
    child.stdout?.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr?.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', e => reject(e.code === 'ENOENT' ? new Error('npm was not found on PATH.') : e));
    child.once('close', (code, killed) => {
      if (code !== 0) return reject(new Error(clean(stderr || stdout).slice(0, 1000) ||
        (killed ? 'npm was interrupted or timed out.' : 'npm exited with code ' + code)));
      resolve(stdout);
    });
  });
}

const queryFlags = ['--json', '--fetch-retries=1', '--fetch-timeout=10000'];
async function releases(cwd, name, signal) {
  if (!validName(name)) throw new Error('Invalid npm package name.');
  const raw = await npm(cwd, ['view', name, 'versions', 'dist-tags', 'description', 'license', ...queryFlags], { signal });
  const data = JSON.parse(raw);
  const versions = [data.versions].flat().filter(v => semver.valid(v)).sort(semver.rcompare);
  if (!versions.length) throw new Error(`No releases found for ${name}.`);
  return { name, versions, latest: data['dist-tags']?.latest,
    description: clean(data.description), license: clean(data.license?.type || data.license) };
}

function choices(info, prerelease = false) {
  const versions = info.versions.filter(v => prerelease || !semver.prerelease(v));
  const target = !prerelease && versions.includes(info.latest) ? info.latest : versions[0];
  return { versions, target: target || null };
}

function updateType(installed, target) {
  if (!target || !semver.valid(installed) || !semver.gt(target, installed)) return null;
  return semver.diff(installed, target).replace(/^pre(?=major|minor|patch)/, '');
}

async function search(cwd, term, signal) {
  if (typeof term !== 'string' || !term.trim() || term.length > 120 || term.trim().startsWith('-')) {
    throw new Error('Enter a package name or keywords.');
  }
  const data = await npm(cwd, ['search', '--searchlimit=30', ...queryFlags, '--', term.trim()], { signal });
  return JSON.parse(data).filter(p => validName(p.name)).map(p => ({
    name: p.name, description: clean(p.description), version: p.version,
  }));
}

async function planChange(cwd, { name, version, add = false, dev = false, prerelease = false, signal }) {
  if (!validName(name)) throw new Error('Invalid npm package name.');
  const before = JSON.stringify(await manifest(cwd));
  const project = await inventory(cwd, false);
  if (project.manager) throw new Error(`This project uses ${project.manager}. Only npm projects can be changed.`);
  const row = project.direct.find(d => d.name === name);
  if (!row && !add) throw new Error(`${name} is not a direct dependency.`);
  if (row && add) throw new Error(`${name} is already declared. Use upgrade.`);
  if (row?.readOnly) throw new Error(row.readOnly);
  const info = await releases(cwd, name, signal);
  const { target } = choices(info, prerelease);
  const selected = !version || version === 'latest' ? target : version;
  if (!selected || !info.versions.includes(selected)) throw new Error(`No matching release of ${name}.`);
  if (row?.installed && !updateType(row.installed, selected)) {
    throw new Error(`${name}@${selected} is not newer than ${row.installed}.`);
  }
  const kind = row?.kind || (dev ? 'dev' : 'prod');
  const prefix = row ? row.spec.match(/^[~^]/)?.[0] || '' : '^';
  const args = ['install', name + '@' + selected, saveFlags[kind],
    ...(prefix ? ['--save-exact=false', '--save-prefix=' + prefix] : ['--save-exact']),
    '--no-fund', '--no-audit', '--global=false'];
  const label = `${row?.installed ? 'Upgrade' : 'Install'} ${name} ${row?.installed ? row.installed + ' → ' : ''}${selected} (${kind})`;
  return { args, label, name, version: selected, cwd, before };
}

async function applyChange(plan) {
  if (JSON.stringify(await manifest(plan.cwd)) !== plan.before) {
    throw new Error('package.json changed. Refresh and try again.');
  }
  await npm(plan.cwd, plan.args, { write: true });
  const result = await inventory(plan.cwd, false);
  const row = result.direct.find(r => r.name === plan.name);
  if (row?.installed !== plan.version) throw new Error('npm finished but the requested version was not installed. Check npm settings and the lockfile.');
  return row;
}

module.exports = { inventory, releases, choices, updateType, planChange, applyChange, search, clean };
