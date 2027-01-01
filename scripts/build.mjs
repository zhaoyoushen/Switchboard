// Bundles the three programs that make up the app and copies the page's static files.
//
//   dist/backend.js   Electron main process   (Node, CommonJS)
//   dist/preload.js   bridge into the page    (Node, CommonJS)
//   dist/ui/main.js   the page itself         (browser, IIFE)
//
// `node scripts/build.mjs --watch` keeps rebuilding the bundles on change.
import * as esbuild from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';

const OUT = 'dist';
const UI_OUT = join(OUT, 'ui');

const node = { platform: 'node', format: 'cjs' };
const bundles = [
  { entryPoints: ['src/backend/index.ts'], outfile: join(OUT, 'backend.js'), ...node, external: ['electron', 'node-pty'] },
  { entryPoints: ['src/bridge/preload.ts'], outfile: join(OUT, 'preload.js'), ...node, external: ['electron'] },
  { entryPoints: ['src/ui/main.ts'], outfile: join(UI_OUT, 'main.js'), platform: 'browser', format: 'iife' },
].map((bundle) => ({ bundle: true, target: 'es2022', sourcemap: true, logLevel: 'info', ...bundle }));

const statics = ['src/ui/index.html', 'src/ui/theme.css', 'node_modules/@xterm/xterm/css/xterm.css'];

rmSync(OUT, { recursive: true, force: true }); // never ship leftovers of an earlier build
mkdirSync(UI_OUT, { recursive: true });
for (const file of statics) copyFileSync(file, join(UI_OUT, basename(file)));
// window / taskbar icon: .ico on Windows, .png elsewhere
for (const icon of ['icon.ico', 'icon.png']) copyFileSync(join('build', icon), join(OUT, icon));

if (process.argv.includes('--watch')) {
  const contexts = await Promise.all(bundles.map((options) => esbuild.context(options)));
  await Promise.all(contexts.map((context) => context.watch()));
} else {
  await Promise.all(bundles.map((options) => esbuild.build(options)));
}
