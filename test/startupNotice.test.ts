import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { boot } from './entry';

test('the message about a damaged state file leaves the app usable, while open and after', async (t) => {
  const { boxes, call, calls, agents, quit } = await boot(t, 'linux', {}, (file) => {
    fs.copyFileSync(file, `${file}.bak`);
    fs.writeFileSync(file, '{bad');
  });
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].args.length, 1); // a parent window would make it modal

  const use = async (text: string) => {
    await call('session.input', 'one', text);
    assert.equal(calls.at(-1), `typed ${text}`);
    const launched = await call('session.launch', { agent: 'x', title: text, dir: process.cwd(), worktree: false, extraArgs: '' });
    assert.equal(launched.ok, true);
  };
  assert.equal(agents.size, 2); // the saved sessions run although nobody has answered
  await use('while open');
  assert.equal(boxes[0].open, true);
  boxes[0].dismiss();
  await use('afterwards');
  assert.equal((await call('session.all')).length, 4);
  assert.equal(boxes.length, 1);
  quit();
});
