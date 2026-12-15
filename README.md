# Node Packages

A Rider-style viewer for npm projects, available as a VS Code extension and the `node-nuget` CLI. Both read installed versions from disk and use your local npm executable and registry configuration.

## Install

From the repository root with Node.js 22 or newer and npm on PATH, run the following to build and install both tools.

```sh
npm ci
npm run package
code --install-extension ./artifacts/node-nuget.vsix
npm install --global ./artifacts/node-nuget-0.1.0.tgz
```

The packaged CLI requires Node.js 20 or newer. The extension requires VS Code 1.96 or newer, a trusted workspace and npm on the extension host. In VS Code you can also use **Extensions → … → Install from VSIX…**.

## VS Code

Right-click a project's `package.json` in Explorer and choose **Node Packages: Open Package Manager**. The command also appears in the Command Palette, and a package icon appears in the title bar when a manifest is open.

- Use the project picker for nested projects and npm workspaces.
- **Installed** groups direct and transitive dependencies. Type to filter names. Missing packages are marked explicitly.
- **Updates** shows direct dependencies with newer versions. Select a row, choose a release, then click **Upgrade** and review the npm command. Amber arrows indicate major upgrades.
- **Discover** searches the configured npm registry when you press Enter. Choose a version and optionally mark the package as a development dependency.
- Use **Prerelease** to include preview versions. Refresh after external changes. **Log** opens the extension's Output channel.

## CLI

Run these commands in the directory containing the target `package.json`, or supply `--cwd path/to/project`.

```sh
node-nuget list
node-nuget list --all
node-nuget updates
node-nuget versions typescript --prerelease
node-nuget upgrade typescript --dry-run
node-nuget upgrade typescript 5.9.3
node-nuget search fastify
node-nuget add @types/node --dev
```

Without a global install, use `./bin/node-nuget.js` from this checkout after `npm ci`. Use `--json` for machine-readable output. Changes require confirmation or `--yes`. The `--dry-run` option prints the proposed command without running an install.

## Behavior and limits

- The local list follows declared dependencies in `node_modules`, including hoisted packages and nested copies, and groups duplicates by name and version. It excludes unrelated files and extraneous installations. The Requested field comes from the manifest.
- The extension automatically checks registry-backed direct dependencies with `npm view`. Transitive versions load on selection. CLI `list` works offline. Registry requests follow npm's project, user and scoped settings. Configure private scopes before opening the panel.
- By default the target is npm's stable `latest` tag, falling back to the highest stable release. Prerelease mode uses the highest published semantic version. An explicitly specified CLI version can include a prerelease suffix.
- Changes use `npm install`, which may run lifecycle scripts and update the manifest, dependency tree and lockfile. Existing caret, tilde and exact versions retain their format. Other semver ranges become exact pins. New packages use a caret. Review major upgrades for breaking changes.
- Only npm projects support changes. Detected Yarn, pnpm and Bun projects are read-only. Browsing requires a `node_modules` installation for actual versions. Transitive, peer, linked, local and unsupported dependency specifications are read-only. Downgrades are blocked.

## Development

`npm test` runs offline tests. `npm run build` bundles the extension. `npm run test:ui` opens an isolated VS Code development host, installs a disposable npm project, performs an upgrade and verifies the manifest, lockfile and installed version. It requires registry access and defaults to the standard macOS VS Code path. Set `VSCODE_EXECUTABLE` to override the Electron binary. Screenshots and release packages go to `artifacts/`.
