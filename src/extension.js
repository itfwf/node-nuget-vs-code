'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { inventory, releases, choices, updateType, search, planChange, applyChange } = require('./core');

function page(view, media) {
  const nonce = crypto.randomBytes(18).toString('base64');
  return fs.readFileSync(path.join(media.fsPath, 'index.html'), 'utf8')
    .replaceAll('{{nonce}}', nonce)
    .replaceAll('{{source}}', view.cspSource)
    .replaceAll('{{media}}', view.asWebviewUri(media).toString());
}

async function projects(preferred) {
  const files = await vscode.workspace.findFiles('**/package.json',
    '**/{node_modules,.git,.yarn,.pnpm,dist,build,coverage,.next,out}/**');
  if (preferred?.scheme === 'file' && path.basename(preferred.fsPath) === 'package.json' &&
      vscode.workspace.getWorkspaceFolder(preferred) && !files.some(f => f.fsPath === preferred.fsPath)) files.push(preferred);
  return files.map(file => {
    const dir = path.dirname(file.fsPath);
    const label = vscode.workspace.asRelativePath(file, true).replace(/[/\\]package.json$/, '');
    return { dir, label, file };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

class Manager {
  constructor(context, output) {
    this.output = output;
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    const panel = this.panel = vscode.window.createWebviewPanel('nodeNuget', 'Node Packages', vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
    this.view = panel.webview;
    panel.iconPath = vscode.Uri.joinPath(media, 'package.svg');
    this.view.onDidReceiveMessage(message => {
      this.handle(message).catch(error => this.fail(error));
    });
    this.view.html = page(this.view, media);
    panel.onDidDispose(() => { this.disposed = true; this.controller?.abort(); });
    context.subscriptions.push(panel);
  }

  send(type, data = {}) {
    if (!this.disposed) return this.view.postMessage({ type, ...data, id: this.id });
  }

  log(text) { this.output.appendLine('[' + new Date().toLocaleTimeString() + '] ' + text); }

  fail(error) {
    if (error.name === 'AbortError') return;
    this.log(error.message);
    this.send('error', { message: error.message });
  }

  async load(preferred) {
    if (this.busy) return;
    this.controller?.abort();
    const { signal } = this.controller = new AbortController();
    this.id = (this.id || 0) + 1;
    this.project = this.detail = null;
    this.send('loading');
    const folders = await projects(preferred);
    if (signal.aborted) return;
    this.folders = folders;
    this.folder = folders.find(p => p.file.fsPath === preferred?.fsPath) || folders[0];
    if (!this.folder) return this.send('error', { message: 'Open a workspace containing a package.json, then refresh.' });
    this.send('folders', { folders: folders.map(f => f.label), index: folders.indexOf(this.folder) });
    const cwd = this.folder.dir;
    this.log('Reading ' + cwd);
    const project = await inventory(cwd).catch(error => {
      if (!signal.aborted) throw error;
    });
    if (signal.aborted) return;
    this.project = project;
    this.cache = new Map();
    this.checked = new Map();
    this.detail = null;
    this.send('project', { project });
    const queue = project.direct.filter(p => p.registry);
    const worker = async () => {
      while (queue.length && !signal.aborted) {
        const row = queue.shift();
        try {
          const info = await this.lookup(row.name);
          if (signal.aborted) return;
          this.checked.set(row.name, info);
          this.summary(row, info);
        } catch (e) {
          if (signal.aborted) return;
          this.log(row.name + ' — ' + e.message);
          this.send('summary', { name: row.name, error: e.message });
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    if (!signal.aborted) this.send('complete');
  }

  lookup(name) {
    const cache = this.cache;
    if (!cache.has(name)) {
      const request = releases(this.folder.dir, name, this.controller.signal)
        .catch(e => { cache.delete(name); throw e; });
      cache.set(name, request);
    }
    return cache.get(name);
  }

  summary(row, info) {
    const { target } = choices(info, this.pre);
    this.send('summary', { name: row.name, target, update: updateType(row.installed, target) });
  }

  async details(name, installed) {
    const request = this.detail = { name, installed };
    try {
      const info = await this.lookup(name);
      if (request !== this.detail) return;
      const selection = choices(info, this.pre);
      const changes = Object.fromEntries(selection.versions.map(v => [v, installed ? updateType(installed, v) : 'install']));
      this.send('details', { info: { ...info, ...selection, changes } });
    } catch (e) {
      if (request === this.detail && e.name !== 'AbortError') this.send('details', { info: { name, error: e.message } });
    }
  }

  async change(msg) {
    if (this.busy || !vscode.workspace.isTrusted) return;
    this.busy = true;
    this.send('busy', { value: true });
    const { dir, file, label } = this.folder;
    let refresh = false;
    try {
      const dirty = () => vscode.workspace.textDocuments.some(doc =>
        doc.isDirty && doc.uri.fsPath === file.fsPath);
      if (dirty()) throw new Error('Save package.json first, then refresh.');
      const plan = await planChange(dir, { name: msg.name, version: msg.version, add: msg.add, dev: msg.dev });
      if (this.disposed) return;
      const answer = await vscode.window.showWarningMessage(plan.label + ' in ' + label + '?',
        { modal: true, detail: 'npm may run install scripts and change package.json, the lockfile and node_modules.\n\nnpm ' + plan.args.join(' ') }, 'Apply');
      if (answer !== 'Apply' || this.disposed) return;
      if (dirty()) throw new Error('Save package.json first, then refresh.');
      this.log('npm ' + plan.args.join(' '));
      const row = await applyChange(plan);
      refresh = true;
      this.log('Installed ' + row.name + '@' + row.installed);
      vscode.window.showInformationMessage('Installed ' + row.name + '@' + row.installed);
    } finally {
      this.busy = false;
      this.send('busy', { value: false });
      if (refresh && !this.disposed) await this.load(file);
    }
  }

  async handle(msg) {
    if (msg.type === 'ready') return this.load(this.preferred);
    if (msg.type === 'log') return this.output.show(true);
    if (msg.id !== this.id) return;
    if (msg.type === 'refresh') return this.load(this.folder?.file);
    if (msg.type === 'folder') return this.load(this.folders[msg.index]?.file);
    if (msg.type === 'prerelease') this.pre = Boolean(msg.value);
    if (!this.project) return;
    switch (msg.type) {
      case 'prerelease':
        for (const row of this.project.direct) {
          if (this.checked.has(row.name)) this.summary(row, this.checked.get(row.name));
        }
        break;
      case 'details': return this.details(msg.name, msg.installed);
      case 'change': return this.change(msg);
      case 'search': {
        const { signal } = this.controller;
        try {
          const results = await search(this.folder.dir, msg.term, signal);
          if (!signal.aborted) this.send('results', { results, term: msg.term });
        } catch (e) {
          if (!signal.aborted) this.send('results', { error: e.message, term: msg.term });
        }
      }
    }
  }
}

function activate(context) {
  const output = vscode.window.createOutputChannel('Node Packages');
  let manager;
  context.subscriptions.push(output, vscode.commands.registerCommand('nodeNuget.open', uri => {
    const preferred = uri || vscode.window.activeTextEditor?.document.uri;
    if (!manager || manager.disposed) {
      manager = new Manager(context, output);
      manager.preferred = preferred;
    } else {
      manager.panel.reveal();
      manager.load(preferred || manager.folder?.file).catch(e => manager.fail(e));
    }
  }));
}

module.exports = { activate };
