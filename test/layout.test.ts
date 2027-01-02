import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { en } from '../src/common/locale/en';
import { zh } from '../src/common/locale/zh';
import { showTop } from '../src/ui/dom';

/**
 * What the style sheet and the page say about small windows. This is no browser: it reads the rules that
 * apply at a width, in the order they are written. How it looks has to be checked in the app.
 */
const PAGE = readFileSync('src/ui/index.html', 'utf8');
const CSS = readFileSync('src/ui/theme.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

interface Rule {
  within: string;
  selectors: string[];
  body: Record<string, string>;
}

/** Split a selector list at the commas that are not inside brackets. */
const selectorsOf = (list: string) => list.split(/,(?![^(]*\))/).map((one) => one.trim().replace(/\s+/g, ' '));

function parse(css: string, within = ''): Rule[] {
  const rules: Rule[] = [];
  for (let at = 0; ; ) {
    const open = css.indexOf('{', at);
    if (open < 0) return rules;
    let end = open + 1;
    for (let depth = 1; depth; end++) depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0;
    const head = css.slice(at, open).trim();
    const inner = css.slice(open + 1, end - 1);
    if (/^@(media|container)/.test(head)) rules.push(...parse(inner, head));
    else if (!head.startsWith('@')) {
      const body = inner.split(';').map((line) => line.split(/:(.*)/s).map((part) => part.trim()));
      rules.push({ within, selectors: selectorsOf(head), body: Object.fromEntries(body.filter(([name, value]) => name && value)) });
    }
    at = end;
  }
}

const RULES = parse(CSS);

/** What applies to exactly this selector in a window, or a tile, of that width. */
function style(selector: string, { window = 1400, tile = 1000 } = {}): Record<string, string> {
  const applies = ({ within }: Rule) => {
    if (!within) return true;
    const limit = Number(/(\d+)px/.exec(within)![1]);
    return within.startsWith('@media') ? window < limit : tile <= limit;
  };
  return Object.assign({}, ...RULES.filter((rule) => rule.selectors.includes(selector) && applies(rule)).map((rule) => rule.body));
}

const shown = (selector: string, size: { window?: number; tile?: number }) => style(selector, size).display !== 'none';

/** The markup of one dialog. */
const dialog = (id: string) => new RegExp(`<dialog id="${id}"[\\s\\S]*?</dialog>`).exec(PAGE)![0];

test('D11: a long session name is cut short; the state and the buttons keep their room', () => {
  const name = style('.tile-name');
  assert.equal(name.overflow, 'hidden');
  assert.equal(name['text-overflow'], 'ellipsis');
  assert.match(name.flex, /^0 1 /);
  assert.ok(name['min-width'] && name['max-width']);
  for (const fixed of ['.tile-tools', '.tile-clock', '.ordinal']) assert.equal(style(fixed).flex, 'none', fixed);
  for (const first of ['.tile-dir', '.tile-heading', '.tile-note']) assert.ok(Number(style(first)['flex-shrink']) > 1, first);
});

test('D12: a narrow tile sheds its details in order, and keeps the lamp and the close button', () => {
  const parts = ['.tile-dir', '.tile-clock', '.agent-tag', '.tile-tools .zoom', '.tile-name', '.tile-tools .reboot'];
  const left = (tile: number) => parts.filter((part) => shown(part, { tile }));
  assert.deepEqual(left(600), parts);
  assert.deepEqual(left(300), parts.slice(1));
  assert.deepEqual(left(200), parts.slice(2));
  assert.deepEqual(left(150), parts.slice(4));
  assert.deepEqual(left(90), parts.slice(5));
  assert.deepEqual(left(43), []);
  for (const kept of ['.lamp', '.tile-tools', '.tile-tools button', '.tile-tools .danger']) assert.ok(shown(kept, { tile: 43 }), kept);
});

test('D12: an ended session can be restarted from a narrow tile', () => {
  const look = (tile: number) => [shown('.tile-ended > .wide', { tile }), shown('.tile-ended .wide', { tile }), shown('.tile-ended .narrow', { tile })];
  assert.deepEqual(look(600), [true, true, false]);
  assert.deepEqual(look(200), [false, true, false], 'the button alone');
  assert.deepEqual(look(90), [false, false, true], 'the arrow alone');
  for (const tile of [600, 90, 43]) assert.ok(shown('.tile-ended', { tile }) && shown('.tile-ended button', { tile }));
});

test('D13: the bar stays on one line, and only the note about the filter gives way', () => {
  assert.equal(style('#bar > *').flex, 'none');
  assert.equal(style('#bar > *')['white-space'], 'nowrap');
  const note = style('#bar > #filter-note');
  assert.match(note.flex, /^0 1 /);
  assert.equal(note['min-width'], '0');
  assert.equal(note.overflow, 'hidden');
  assert.equal(note['text-overflow'], 'ellipsis');

  const maximised = '#bar:has(~ #board.zooming) :is(#matrix-box, #row-height-box)';
  const at = (window: number) => ['#matrix-presets', '#view-switch span', maximised].map((part) => shown(part, { window }));
  assert.deepEqual(at(1400), [true, true, true]);
  assert.deepEqual(at(950), [true, true, false]);
  assert.deepEqual(at(800), [false, true, false]);
  assert.deepEqual(at(640), [false, false, false]);
  for (const view of ['rows', 'matrix', 'fit']) assert.match(PAGE, new RegExp(`<button data-view="${view}">\\S<span data-t=`), 'the sign stays');
});

test('D14: the tools of the skills panel take a second line instead of running out of it', () => {
  assert.equal(style('.ext-tools')['flex-wrap'], 'wrap');
  assert.equal(style('.ext-side').flex, 'none');
  assert.match(style('.ext-top > #ext-search').flex, /^1 1 /);
  assert.ok(Number.parseInt(style('.ext-tools select')['max-width']) <= 160);
  assert.deepEqual([1400, 640].map((window) => shown('.ext-top h3', { window })), [true, false]);
  assert.match(dialog('ext-dlg'), /^<dialog id="ext-dlg" data-t-label="ext.heading">/, 'named even without its heading');
  assert.deepEqual([1400, 640].map((window) => shown('#market-range', { window })), [true, false]);
  assert.equal(style('.row.plugin .row-acts', { window: 640 })['grid-column'], '1 / -1');
  const side = /<span class="ext-side">([\s\S]*?)<\/div>/.exec(dialog('ext-dlg'))![1];
  for (const id of ['market-range', 'market-pager', 'market-sync']) assert.ok(side.includes(`id="${id}"`), id);
});

test('D16: the button for the shortcuts has a short name', () => {
  assert.equal(zh.toolbar.help, '快捷键');
  assert.equal(en.toolbar.help, 'Shortcuts');
  assert.match(PAGE, /id="open-help"[^>]*>[^<]*<span data-t="toolbar.help">/);
});

for (const id of ['settings-dlg', 'launch-dlg', 'agents-dlg', 'help-dlg']) {
  test(`D17, D21: in a low window only the middle of ${id} scrolls; messages and buttons stay in view`, () => {
    const markup = dialog(id);
    assert.match(markup, /^<dialog id="[^"]+" class="framed">/);
    const from = markup.indexOf('<div class="scroll"');
    assert.ok(from > 0);
    // Where that part ends: count the divs.
    let end = from;
    for (let depth = 0; ; ) {
      const tag = /<(\/?)div\b/g;
      tag.lastIndex = end;
      const found = tag.exec(markup)!;
      depth += found[1] ? -1 : 1;
      end = tag.lastIndex;
      if (!depth) break;
    }
    const inside = markup.slice(from, end);
    const after = markup.slice(end);
    assert.doesNotMatch(inside, /class="(problem|buttons|accent)"/);
    assert.match(after, /class="accent"/);
    if (id === 'launch-dlg' || id === 'agents-dlg') assert.match(after, /class="problem"[\s\S]*class="buttons"/);
  });
}

test('D17, D21: such a dialog is never higher than the window', () => {
  const frame = style('dialog.framed[open]');
  assert.equal(frame['max-height'], 'calc(100vh - 32px)');
  assert.equal(frame['flex-direction'], 'column');
  assert.equal(style('.framed form > *').flex, 'none');
  for (const middle of ['dialog.framed > :is(.scroll, .split, #launch-form)', '.framed form > .scroll']) {
    assert.match(style(middle).flex, /^0 1 /);
    assert.equal(style(middle)['min-height'], '0');
  }
  assert.equal(style('.scroll')['overflow-y'], 'auto');
  assert.equal(style('dialog .problem')['overflow-wrap'], 'anywhere');
});

test('D17: a dialog opens at its top, wherever the focus goes', () => {
  const part = { scrollTop: 0 };
  const box = { open: false, showModal: () => ((box.open = true), (part.scrollTop = 40)), querySelectorAll: () => [part] };
  const field = { focus: () => (part.scrollTop = 90) };
  showTop(box as unknown as HTMLDialogElement, field as unknown as HTMLElement);
  assert.ok(box.open);
  assert.equal(part.scrollTop, 0);
});
