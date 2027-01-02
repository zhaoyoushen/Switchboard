import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import type { Notice } from '../src/common/ipc';
import { DEFAULT_PREFS } from '../src/common/model';

/** As much of an element as the notices touch. */
class FakeElement {
  textContent = '';
  hidden = true;
  children: FakeElement[] = [];
  click = () => {};
  constructor(readonly tag = '') {}
  addEventListener(_name: string, listener: () => void) {
    this.click = listener;
  }
  append(child: FakeElement) {
    this.children.push(child);
  }
  replaceChildren(...children: FakeElement[]) {
    if (this.all().includes(page.activeElement as FakeElement)) page.activeElement = body; // as a browser does
    this.children = children;
  }
  all(): FakeElement[] {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
  contains(other: FakeElement) {
    return other === this || this.all().includes(other);
  }
  querySelector(tag: string) {
    return this.all().find((element) => element.tag === tag) ?? null;
  }
  focus() {
    page.activeElement = this;
  }
}
const key = (name: string, held: Partial<KeyboardEvent> = {}) => ({ key: name, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...held }) as KeyboardEvent;
const body = new FakeElement('body');
const root = new FakeElement('div');
const page = {
  activeElement: body,
  dialogOpen: false,
  getElementById: () => root,
  createElement: (tag: string) => new FakeElement(tag),
  querySelector: () => (page.dialogOpen ? {} : null),
};

test('D24: the page shows all notices, takes no focus by itself, and can be worked with the keyboard', async () => {
  let notices: Notice[] = [1, 2].map((id) => ({ id, message: `m${id}`, detail: `d${id}\n/a/long/path${id}` }));
  const feeds: Record<string, (arg: any) => void> = {};
  const bridge = {
    call: async (name: string) => (name === 'notice.all' ? notices : name === 'prefs.get' ? structuredClone(DEFAULT_PREFS) : []),
    cast: (name: string, id: number) => {
      assert.equal(name, 'notice.dismiss');
      notices = notices.filter((notice) => notice.id !== id);
      feeds['notice.changed'](notices);
    },
    feed: (name: string, listener: (arg: any) => void) => (feeds[name] = listener),
  };
  Object.assign(globalThis, { window: { switchboard: bridge }, document: page });
  await (require('../src/ui/app') as typeof import('../src/ui/app')).loadState();
  const { Notices }: typeof import('../src/ui/notices') = require('../src/ui/notices');
  const panel = new Notices();
  const texts = (tag: string) => root.all().filter((element) => element.tag === tag).map((element) => element.textContent);
  const terminal = new FakeElement('textarea');
  terminal.focus();

  assert.equal(panel.toggleFocus(key('F6')), false, 'F6 is for the agent while there is nothing to confirm');
  await panel.refresh(); // as after loading the page, again or for the first time
  assert.equal(root.hidden, false);
  assert.deepEqual(texts('strong'), ['m1', 'm2']);
  assert.deepEqual(texts('p'), ['d1\n/a/long/path1', 'd2\n/a/long/path2']);
  assert.equal(page.activeElement, terminal);

  for (const other of [key('F5'), key('F6', { shiftKey: true }), key('F6', { ctrlKey: true }), key('F6', { altKey: true }), key('F6', { metaKey: true })]) {
    assert.equal(panel.toggleFocus(other), false, 'any other key is for the agent');
  }
  page.dialogOpen = true;
  assert.equal(panel.toggleFocus(key('F6')), false, 'a dialog keeps the focus');
  page.dialogOpen = false;
  assert.equal(panel.toggleFocus(key('F6')), true);
  assert.equal(page.activeElement.tag, 'button');
  panel.toggleFocus(key('F6'));
  assert.equal(page.activeElement, terminal);

  panel.toggleFocus(key('F6'));
  page.activeElement.click();
  assert.deepEqual(texts('strong'), ['m2']);
  assert.equal(page.activeElement.tag, 'button', 'on to the next');
  page.activeElement.click();
  assert.equal(root.hidden, true);
  assert.equal(page.activeElement, terminal);
  assert.equal(panel.toggleFocus(key('F6')), false, 'the agent gets it again');

  feeds['notice.changed']([{ id: 3, message: 'm3', detail: '' }]);
  assert.equal(root.hidden, false);
  assert.equal(page.activeElement, terminal);
  root.querySelector('button')!.click(); // with the mouse
  assert.equal(page.activeElement, terminal);
});

test('D24: the notices take room from the board, they never cover it', () => {
  const css = fs.readFileSync('src/ui/theme.css', 'utf8');
  const rule = (selector: string) => new RegExp(`^${selector} \\{([^}]*)\\}`, 'm').exec(css)![1];
  assert.match(rule('#stage'), /display: grid;\s+grid-template: auto minmax\(0, 1fr\) auto \//);
  assert.match(rule('#board'), /grid-area: 2 \/ 1;/);
  assert.match(rule('#notices'), /grid-area: 3 \/ 1;[\s\S]*max-height: 45vh;/);
  assert.doesNotMatch(rule('#notices'), /position:|z-index:/);
  assert.match(rule('#notices p'), /overflow-y: auto;\s+overflow-wrap: anywhere;/);
  assert.match(rule('#notices header'), /flex: none;/); // heading and button stay when the text has to scroll
});
