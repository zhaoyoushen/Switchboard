// Bundles test/*.test.ts (the sources use extensionless imports, which Node does not resolve) and runs
// them with Node's own test runner.
import * as esbuild from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const suites = readdirSync('test').filter((name) => name.endsWith('.test.ts'));
// Inside the project, so that the bundles still find the packages left external.
const out = mkdtempSync('.test-');
try {
  await esbuild.build({
    entryPoints: suites.map((name) => join('test', name)),
    outdir: out,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'es2022',
    external: ['electron', 'node-pty'],
    sourcemap: 'inline',
    logLevel: 'warning',
  });
  const files = suites.map((name) => join(out, name.replace(/\.ts$/, '.js')));
  process.exitCode = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
