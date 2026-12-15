'use strict';

const { parseArgs } = require('node:util');
const path = require('node:path');
const readline = require('node:readline/promises');
const { inventory, releases, choices, updateType, planChange, applyChange, search, clean } = require('./core');

const help = `Node Packages   ·   node-nuget [command] [options]

  list [filter]             List direct dependencies (default)
  updates                   Compare installed and available versions
  versions <name>           Show published versions, newest first
  search <keywords>         Search the npm registry
  upgrade <name> [version]  Upgrade a direct dependency or install it if missing
  add <name> [version]      Install a new package

  --cwd <dir>     Project folder (default is the current directory)
  --all           Include transitive packages in list
  --prerelease    Include prereleases and prefer the highest version
  --dev           Add as a development dependency
  --dry-run       Preview an install without changing the project
  --yes, -y       Skip the confirmation prompt
  --json          Print JSON (use --yes or --dry-run for changes)
  --help, -h      Show help

Examples
  node-nuget updates
  node-nuget versions @types/node --prerelease
  node-nuget upgrade express 5.1.0`;

function table(headers, rows) {
  const values = [headers, ...rows].map(row => row.map(cell => clean(cell ?? '—')));
  const widths = headers.map((_, i) => values.reduce((max, row) => Math.max(max, row[i].length), 0));
  for (const row of values) console.log(row.map((v, i) => v.padEnd(widths[i])).join('  ').trimEnd());
}

async function compare(cwd, rows, prerelease) {
  const results = [];
  let i = 0;
  async function worker() {
    while (i < rows.length) {
      const row = rows[i++];
      let target = null, error;
      try {
        if (row.registry) target = choices(await releases(cwd, row.name), prerelease).target;
      } catch (e) { error = e.message; }
      results.push({ ...row, target, update: updateType(row.installed, target), error });
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

async function main(args) {
  const { values: flags, positionals: [command = 'list', ...params] } = parseArgs({
    args, allowPositionals: true, options: {
      cwd: { type: 'string' }, all: { type: 'boolean' }, prerelease: { type: 'boolean' },
      dev: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const cwd = path.resolve(flags.cwd || '.');
  const json = data => console.log(JSON.stringify(data, null, 2));
  if (flags.help || command === 'help') return console.log(help);
  const [name, version] = params;
  if (command === 'list' || command === 'updates') {
    const project = await inventory(cwd, command === 'list' && flags.all);
    const rows = [...project.direct, ...project.indirect].filter(r => !name || r.name.toLowerCase().includes(name.toLowerCase()));
    const checking = command === 'updates';
    const result = checking ? await compare(cwd, rows, flags.prerelease) : rows;
    if (result.some(r => r.error)) process.exitCode = 1;
    if (flags.json) return json(result);
    console.log(`\n${clean(project.name)}   ·   ${result.length} packages${project.manager ? '   ·   read-only (' + clean(project.manager) + ')' : ''}\n`);
    table(['Package', 'Type', 'Requested', 'Installed', ...(checking ? ['Available', 'Update'] : [])],
      result.map(r => [r.name, r.kind, r.spec, r.installed || 'missing',
        ...(checking ? [r.error ? 'failed' : r.target, r.readOnly || r.update || (!r.installed ? 'missing' : null)] : [])]));
    for (const row of result) if (row.error) console.error(row.name + ' — ' + clean(row.error));
    return;
  }
  if (command === 'versions' && params.length === 1) {
    const info = await releases(cwd, name);
    const selection = choices(info, flags.prerelease);
    if (flags.json) return json({ ...info, ...selection });
    console.log(name + '   ·   ' + selection.versions.length + ' releases');
    for (const v of selection.versions) console.log(v + (v === info.latest ? '  latest' : ''));
    return;
  }
  if (command === 'search' && name) {
    const results = await search(cwd, params.join(' '));
    if (flags.json) return json(results);
    return table(['Package', 'Version', 'Description'], results.map(r => [r.name, r.version, r.description.slice(0, 75)]));
  }
  if (['upgrade', 'add'].includes(command) && name && params.length <= 2) {
    const plan = await planChange(cwd, { name, version, add: command === 'add', dev: flags.dev, prerelease: flags.prerelease });
    if (flags['dry-run']) return flags.json ? json({ cwd, label: plan.label, args: plan.args }) :
      console.log(clean(plan.label) + '\nnpm ' + plan.args.join(' '));
    if (!flags.yes) {
      if (!process.stdin.isTTY || flags.json) throw new Error('Use --yes to apply the change or --dry-run to preview it.');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await rl.question(clean(plan.label) + ' in ' + clean(cwd) + '? npm may run install scripts. [y/N] ');
        if (!/^y(es)?$/i.test(answer.trim())) return console.log('Cancelled.');
      } finally { rl.close(); }
    }
    const result = await applyChange(plan);
    return flags.json ? json(result) : console.log(`Installed ${result.name}@${result.installed}  ·  ${clean(result.spec)}`);
  }
  throw new Error('Invalid command or missing arguments. Run node-nuget --help.');
}

module.exports = { main };
