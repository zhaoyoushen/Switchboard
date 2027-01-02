import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { boot } from './entry';

test('the message about a damaged state file leaves the app usable, while open and after', async (t) => {
  const { boxes, call, tell, calls, agents, quit } = await boot(t, 'linux', {}, (file) => {
    fs.copyFileSync(file, `${file}.bak`);
    fs.writeFileSync(file, '{bad');
  });
  assert.equal(boxes.length, 0); // the page shows it
  const [notice, ...more] = await call('notice.all');
  assert.match(notice.detail, /switchboard\.json\.bak/);
  assert.deepEqual(more, []);

  const use = async (text: string) => {
    await call('session.input', 'one', text);
    assert.equal(calls.at(-1), `typed ${text}`);
    const launched = await call('session.launch', { agent: 'x', title: text, dir: process.cwd(), worktree: false, extraArgs: '' });
    assert.equal(launched.ok, true);
  };
  assert.equal(agents.size, 2); // the saved sessions run although nobody has answered
  await use('while open');
  assert.deepEqual(await call('notice.all'), [notice]); // also after loading the page again
  tell('notice.dismiss', notice.id);
  assert.deepEqual(await call('notice.all'), []);
  await use('afterwards');
  assert.equal((await call('session.all')).length, 4);
  quit();
});
