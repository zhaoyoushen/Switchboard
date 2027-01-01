import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import check, { afterPack, closesOnExec, inspect } from '../scripts/check-glibc.cjs';
import { patched, VERSION } from '../scripts/pty-patch.mjs';

/** The least of an ELF file that names one symbol version: header, two sections (strings, versions needed). */
function elf(version: string) {
  const strings = Buffer.from(`\0${version}\0`);
  const needs = Buffer.alloc(32);
  needs.writeUInt16LE(1, 0);
  needs.writeUInt32LE(16, 8); // the first (and only) entry follows
  needs.writeUInt32LE(1, 16 + 8); // where its name is
  const head = Buffer.alloc(64);
  head.write('\x7fELF\x02\x01', 'latin1');
  head.writeBigUInt64LE(64n, 40);
  head.writeUInt16LE(64, 58);
  head.writeUInt16LE(2, 60);
  const table = Buffer.alloc(128);
  const put = (at: number, type: number, offset: number, size: number) => {
    table.writeUInt32LE(type, at + 4);
    table.writeBigUInt64LE(BigInt(offset), at + 24);
    table.writeBigUInt64LE(BigInt(size), at + 32);
  };
  put(0, 3, 192, strings.length);
  put(64, 0x6ffffffe, 192 + strings.length, needs.length); // its strings are in section 0
  return Buffer.concat([head, table, strings, needs]);
}

test('the Linux package is refused when a file needs a newer glibc than Ubuntu 22.04', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'swb-elf-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  t.mock.method(console, 'log', () => {});
  let corrected = true;
  t.mock.method(check, 'terminalsArePrivate', () => corrected);
  const pack = (electronPlatformName: string) => afterPack({ electronPlatformName, appOutDir: folder });
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'GLIBC_2.99');

  await assert.rejects(pack('linux'), /pty\.node is missing/);
  fs.writeFileSync(path.join(folder, 'pty.node'), elf('GLIBC_2.35'));
  assert.deepEqual(inspect(folder), [{ file: 'pty.node', needs: { GLIBC: '2.35' }, tooNew: [] }]);
  await pack('linux');
  fs.writeFileSync(path.join(folder, 'other.so'), elf('GLIBC_2.100'));
  await assert.rejects(pack('linux'), /other\.so: GLIBC 2\.100/);
  fs.writeFileSync(path.join(folder, 'other.so'), elf('GLIBC_ABI_DT_RELR'));
  await assert.rejects(pack('linux'), /other\.so: GLIBC_ABI_DT_RELR/);
  fs.rmSync(path.join(folder, 'other.so'));
  corrected = false;
  await assert.rejects(pack('linux'), /pty-patch\.mjs/);
  await pack('win32'); // none of Windows' business
});

test('D18: node-pty is corrected once, and only the version this was written for', () => {
  const source = fs.readFileSync('node_modules/node-pty/src/unix/pty.cc', 'utf8');
  const { version } = JSON.parse(fs.readFileSync('node_modules/node-pty/package.json', 'utf8'));
  const result = patched(source, version);
  assert.match(result, /forkpty\(&master[^\n]*\n  if \(pid > 0\) fcntl\(master, F_SETFD, FD_CLOEXEC\);/);
  assert.equal(patched(result, version), result);
  assert.throws(() => patched(source, '1.2.0'), /node-pty is 1\.2\.0/);
  assert.throws(() => patched(source.replace('forkpty(&master', 'forkpty( &master'), VERSION), /does not fit/);
});

test('D18: what later programs inherit is told apart', (t) => {
  for (const [flags, expected] of [['02100002', true], ['0100002', false]] as const) {
    const reading = t.mock.method(fs, 'readFileSync', () => `pos:\t0\nflags:\t${flags}\nmnt_id:\t15\n`);
    assert.equal(closesOnExec(5), expected);
    reading.mock.restore();
  }
});

test('D19: source maps stay out of every package', () => {
  const lists = fs.readFileSync('electron-builder.yml', 'utf8').split(/^ *files:/m).slice(1);
  assert.equal(lists.length, 2);
  for (const list of lists) assert.match(list, /- "!dist\/\*\*\/\*\.map"/);
});
