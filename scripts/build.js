'use strict';

const fs = require('node:fs');
const { buildSync } = require('esbuild');

const { metafile } = buildSync({
  entryPoints: ['src/extension.js'],
  outfile: 'dist/extension.cjs',
  platform: 'node',
  target: 'node20',
  external: ['vscode'],
  bundle: true,
  metafile: true,
});

const dependencies = new Set();
for (const file of Object.keys(metafile.inputs)) {
  const match = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (match) dependencies.add(match[1]);
}
const notices = [...dependencies].sort().map(folder => {
  const { name, version } = JSON.parse(fs.readFileSync(folder + '/package.json', 'utf8'));
  const license = fs.readdirSync(folder).find(file => /^license(\.md|\.txt)?$/i.test(file));
  return name + ' ' + version + '\n\n' + fs.readFileSync(folder + '/' + license, 'utf8').trim();
});
fs.writeFileSync('dist/THIRD-PARTY-NOTICES.txt', notices.join('\n\n---\n\n') + '\n');
fs.mkdirSync('artifacts', { recursive: true });
