import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { boot } from './entry';

test('D5: a data folder that cannot be written to is named before the app gives up', async (t) => {
  const { calls, windows, file } = await boot(t, process.platform, {}, (file) => {
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"prefs":{', '"prefs":{"locale":"zh",'));
    const { writeFileSync } = fs;
    t.mock.method(fs, 'writeFileSync', (target: string, ...rest: [string]) => {
      if (String(target).startsWith(file.replace('switchboard.json', ''))) throw new Error('EACCES: permission denied');
      return writeFileSync(target, ...rest);
    });
  }, false);
  assert.equal(windows(), 0);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /^error .*数据目录不能写入/);
  assert.ok(calls[0].includes(file.replace(/.switchboard\.json$/, '')) && calls[0].includes('EACCES'));
  assert.equal(calls[1], 'exit');
});
