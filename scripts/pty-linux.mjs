// Compiles node-pty for Linux so that it also runs on distributions older than the build machine.
//
// A compiler links against the glibc it finds: built on a current distribution, pty.node would only load
// on equally current ones. Zig brings the symbol lists of every glibc along and can target an old one from
// any machine. Its version and checksum are fixed here, so each build gives the same requirement.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { patched } from './pty-patch.mjs';

const GLIBC = '2.28';
const ZIG = '0.17.1';
const SHA256 = '3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a';

if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('the Linux package is built on Linux x64');

const source = 'node_modules/node-pty/src/unix/pty.cc';
const { version } = JSON.parse(readFileSync('node_modules/node-pty/package.json', 'utf8'));
writeFileSync(source, patched(readFileSync(source, 'utf8'), version));

const name = `zig-x86_64-linux-${ZIG}`;
const cache = resolve('node_modules/.cache/switchboard');
const folder = join(cache, name);

if (!existsSync(folder)) {
  const url = `https://ziglang.org/download/${ZIG}/${name}.tar.xz`;
  console.log(`fetching ${url}`);
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status} ${answer.statusText}`);
  const archive = Buffer.from(await answer.arrayBuffer());
  const found = createHash('sha256').update(archive).digest('hex');
  if (found !== SHA256) throw new Error(`${url}: unexpected checksum ${found}`);

  const unpacking = join(cache, 'unpacking');
  rmSync(unpacking, { recursive: true, force: true });
  mkdirSync(unpacking, { recursive: true });
  const file = join(unpacking, 'zig.tar.xz');
  writeFileSync(file, archive);
  execFileSync('tar', ['-xJf', file, '-C', unpacking], { stdio: 'inherit' });
  renameSync(join(unpacking, name), folder);
  rmSync(unpacking, { recursive: true });
}

const zig = (tool) => `"${join(folder, 'zig')}" ${tool}`;
const target = `-target x86_64-linux-gnu.${GLIBC}`;
console.log(`compiling node-pty for glibc ${GLIBC}`);
execFileSync(process.execPath, [resolve('node_modules/node-gyp/bin/node-gyp.js'), 'rebuild'], {
  cwd: 'node_modules/node-pty',
  stdio: 'inherit',
  env: { ...process.env, CC: `${zig('cc')} ${target}`, CXX: `${zig('c++')} ${target}`, AR: zig('ar'), LDFLAGS: '-s', ZIG_GLOBAL_CACHE_DIR: join(cache, 'zig') },
});
