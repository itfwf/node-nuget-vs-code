'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const execute = require('node:util').promisify(execFile);
const { inventory, choices, updateType, planChange, applyChange } = require('../src/core');
const cli = path.resolve(__dirname, '../bin/node-nuget.js');

async function writeManifest(dir, pkg) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(pkg));
}

async function fixture(t, pkg) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'node-nuget-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await writeManifest(dir, pkg);
  return dir;
}

test('resolves hoisted and nested versions, skips duplicates and handles cycles', async t => {
  const dir = await fixture(t, { dependencies: { '@test/a': '^1.0.0', b: '^2' },
    devDependencies: { missing: '~1.0.0' }, optionalDependencies: { c: '1' } });
  const put = (name, version, dependencies) => writeManifest(path.join(dir, 'node_modules', name), { version, dependencies });
  await put('@test/a', '1.2.0', { b: '1', c: '1' });
  await put('@test/a/node_modules/b', '1.0.0', { '@test/a': '*' });
  await put('b', '2.1.0', { d: '1' });
  await put('c', '1.1.1', { d: '1' });
  await put('d', '1.0.0');
  const project = await inventory(dir);
  assert.deepEqual(project.direct.map(r => [r.name, r.kind, r.installed]), [
    ['@test/a', 'prod', '1.2.0'], ['b', 'prod', '2.1.0'], ['c', 'optional', '1.1.1'], ['missing', 'dev', null],
  ]);
  assert.deepEqual(project.indirect.map(r => [r.name, r.installed]), [['b', '1.0.0'], ['d', '1.0.0']]);
  const { stdout } = await execute(process.execPath, [cli, 'list', 'b', '--all', '--json', '--cwd', dir]);
  assert.deepEqual(JSON.parse(stdout).map(r => r.kind), ['prod', 'transitive']);
});

test('prefers latest stable tag, includes prereleases on request and compares by semver', () => {
  const data = { versions: ['3.0.0-rc.2', '2.0.0', '1.10.0', '1.9.9'], latest: '1.10.0' };
  assert.deepEqual(choices(data), { versions: data.versions.slice(1), target: '1.10.0' });
  assert.equal(choices(data, true).target, '3.0.0-rc.2');
  assert.equal(choices({ versions: ['1.0.0-rc.1'] }).target, null);
  assert.equal(updateType('1.9.9', '1.10.0'), 'minor');
  assert.equal(updateType('1.0.0', '1.0.1'), 'patch');
  assert.equal(updateType('1.0.0', '2.0.0-beta.1'), 'major');
  assert.equal(updateType('2.0.0', '1.0.0'), null);
  assert.equal(updateType('1.0.0', '1.0.0'), null);
});

test('rejects unsupported changes before querying a registry', async t => {
  const dir = await fixture(t, { dependencies: { local: 'file:../local', dep: '^1' }, peerDependencies: { peer: '1' } });
  await assert.rejects(planChange(dir, { name: '--help' }), /Invalid/);
  await assert.rejects(planChange(dir, { name: '../package' }), /Invalid/);
  await assert.rejects(planChange(dir, { name: 'local' }), /Local/);
  await assert.rejects(planChange(dir, { name: 'peer' }), /Peer/);
  await assert.rejects(planChange(dir, { name: 'other' }), /direct/);
  await assert.rejects(planChange(dir, { name: 'dep', add: true }), /already/);
  await fs.writeFile(path.join(dir, 'pnpm-lock.yaml'), '');
  await assert.rejects(planChange(dir, { name: 'dep' }), /pnpm/);
  await assert.rejects(applyChange({ cwd: dir, before: '{}' }), /changed/);
});
