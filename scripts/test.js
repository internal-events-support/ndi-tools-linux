// Runs the unit tests (test/*.test.ts): bundled with esbuild, run with node's test runner.
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const core = require('@neriftafu/app-core/build');

const root = path.join(__dirname, '..');
const out = path.join(root, 'test', '.out');
fs.rmSync(out, { recursive: true, force: true });
const tests = fs.readdirSync(path.join(root, 'test')).filter((f) => f.endsWith('.test.ts')).map((f) => path.join(root, 'test', f));
esbuild.buildSync({ ...core.esbuildOptions, entryPoints: tests, bundle: true, platform: 'node', format: 'cjs', target: 'node22', outdir: out, external: ['electron'], logLevel: 'warning' });
execFileSync(process.execPath, ['--test', ...fs.readdirSync(out).map((f) => path.join(out, f))], { stdio: 'inherit' });
