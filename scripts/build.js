// Bundles the main process, the preload and each window's page with esbuild.
const esbuild = require('esbuild');
const path = require('path');
const core = require('@neriftafu/app-core/build');

const root = path.join(__dirname, '..');
const at = (p) => path.join(root, p);
const version = 'v' + require('../package.json').version;
const PAGES = ['launcher', 'settings', 'monitor', 'capture', 'patterns', 'webcam', 'access', 'vlc', 'discovery', 'router', 'bridge'];

const common = { ...core.esbuildOptions, bundle: true, sourcemap: true, logLevel: 'warning', define: { __APP_VERSION__: JSON.stringify(version) } };
const node = { ...common, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'] };

core.copyCss(root);
Promise.all([
  esbuild.build({ ...node, entryPoints: [at('src/main/main.ts')], outfile: at('dist/main/main.js') }),
  esbuild.build({ ...node, entryPoints: [at('src/preload.ts')], outfile: at('dist/preload.js') }),
  // Pages are modules: they wait for their settings at the top.
  esbuild.build({ ...common, entryPoints: Object.fromEntries(PAGES.map((p) => [p, at(`src/ui/${p}.ts`)])), outdir: at('dist/ui'), platform: 'browser', format: 'esm', target: 'chrome130', splitting: true, chunkNames: 'chunks/[name]-[hash]' }),
]).then(() => console.log('built', version), () => process.exit(1));
