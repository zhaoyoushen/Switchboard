import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { afterPack, inspect } from '../scripts/check-glibc.cjs';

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
  await pack('win32'); // none of Windows' business
});
