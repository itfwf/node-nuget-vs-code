'use strict';

// End-to-end test in a throwaway VS Code profile and a throwaway npm project.
const { _electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { sync: spawnSync } = require('cross-spawn');

async function run() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'node-packages-')));
  const root = path.join(temp, 'shop-api');
  const profile = path.join(temp, 'profile');
  const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  let app;
  try {
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      name: 'shop-api', private: true,
      dependencies: { 'is-number': '^6.0.0', 'is-odd': '^3.0.1', semver: '7.5.0', picocolors: '1.0.0', nanoid: '5.0.5', ms: '2.1.3' },
      devDependencies: { '@types/node': '22.12.0', typescript: '5.8.2', esbuild: '0.25.0' },
    }));
    const setup = spawnSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root });
    assert.equal(setup.status, 0, setup.stderr.toString());
    fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
    fs.writeFileSync(path.join(profile, 'User/settings.json'), JSON.stringify({
      'window.dialogStyle': 'custom', 'workbench.startupEditor': 'none', 'workbench.tips.enabled': false,
    }));
    app = await _electron.launch({
      executablePath: process.env.VSCODE_EXECUTABLE || '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
      args: ['--user-data-dir=' + profile, '--extensions-dir=' + path.join(temp, 'extensions'),
        '--disable-workspace-trust', '--disable-telemetry', '--skip-welcome', '--skip-release-notes',
        '--extensionDevelopmentPath=' + path.resolve(__dirname, '..'), root],
      timeout: 30000,
    });
    const window = await app.firstWindow();
    window.setDefaultTimeout(20000);
    await window.waitForSelector('.monaco-workbench');
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+p' : 'Control+Shift+p');
    await window.locator('.quick-input-widget input').waitFor();
    await window.keyboard.type('Node Packages: Open Package Manager');
    await window.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Open Package Manager' }).first().click();
    const web = window.frameLocator('iframe.webview').frameLocator('#active-frame');
    await web.locator('#status:text-is("npm")').waitFor();
    await web.locator('.row[title="is-number"]').click();
    await web.locator('#version').waitFor();
    await web.locator('body').screenshot({ path: 'artifacts/preview.png' });
    await web.locator('[data-tab="updates"]').click();
    await web.locator('.row[title="is-number"]').click();
    await web.locator('#version').selectOption('7.0.0');
    await web.locator('.primary').click();
    await window.getByText('Apply', { exact: true }).last().click();
    await web.locator('.row[title="is-number"] > .code:text-is("7.0.0")').waitFor();
    assert.equal(read('package.json').dependencies['is-number'], '^7.0.0');
    assert.equal(read('package-lock.json').packages['node_modules/is-number'].version, '7.0.0');
    assert.equal(read('node_modules/is-number/package.json').version, '7.0.0');
    await web.locator('[data-tab="discover"]').click();
    await web.locator('#query').fill('picocolors');
    await web.locator('#query').press('Enter');
    await web.locator('.result').first().waitFor();
    await web.locator('[data-tab="installed"]').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(840, 720));
    await web.locator('.row[title="semver"]').click();
    await web.locator('#version').waitFor();
    await web.locator('body').screenshot({ path: 'artifacts/narrow-detail.png' });
    console.log('Verified VS Code upgrade, manifest, lockfile, installed version, discovery and narrow view.');
  } finally {
    await app?.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
