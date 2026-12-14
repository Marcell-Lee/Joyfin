import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('function visibleFrameBounds('), source.indexOf('function lift('));
const stage = {};
const scope = { stage, getComputedStyle: node => node.style };
runInNewContext(functions, scope);

test('a bottom-of-page note opens above the quote when it fits', () => {
  const result = scope.notePlacement(700, 600, 630, 160);
  assert.equal(result.side, 'above');
  assert.equal(result.top, 430);
  assert.ok(result.maxHeight >= 160);
});

test('a long quote spanning the page does not collapse the note to 88 pixels', () => {
  const result = scope.notePlacement(700, 20, 660, 250);
  assert.ok(result.maxHeight >= 250);
  assert.ok(result.top >= 8 && result.top + 250 <= 692);
  const long = scope.notePlacement(400, 20, 360, 900);
  assert.equal(long.maxHeight, 384);
  assert.equal(long.top, 8);
});

test('only the visible part of an expanded EPUB frame is included', () => {
  const rect = (left, top, right, bottom) => ({ left, top, right, bottom });
  const clip = { style: { overflowX: 'hidden', overflowY: 'hidden' },
    getBoundingClientRect: () => rect(150, 30, 850, 680), parentElement: stage };
  const frame = { style: {}, getBoundingClientRect: () => rect(100, 30, 1600, 680), parentElement: clip };
  const result = scope.visibleFrameBounds(frame, rect(0, 0, 1000, 700));
  assert.equal(result.left, 150);
  assert.equal(result.right, 850);
  assert.equal(result.top, 30);
  assert.equal(result.bottom, 680);
});

test('a cross-column quote opens across the gutter from the physical click', () => {
  const visible = { left: 160, right: 1280 };
  const stageBox = { left: 80, top: 48 };
  const rects = [{ left: 200, right: 300, top: 640, bottom: 660 },
    { left: 760, right: 900, top: 80, bottom: 100 }];
  const right = scope.spreadNote(visible, stageBox, 74, rects, { x: 250, y: 650 });
  assert.equal(right.side, 'right');
  assert.equal(right.left + stageBox.left, 757);
  const left = scope.spreadNote(visible, stageBox, 74, rects, { x: 800, y: 90 });
  assert.equal(left.side, 'left');
  assert.equal(left.left + left.width + stageBox.left, 683);
  assert.equal(left.anchor, 42);
  assert.equal(scope.spreadNote(visible, stageBox, 74, rects).side, 'right');
});

test('an opposite-side note stays within the stage and points toward the clicked line', () => {
  const lower = scope.sideNotePlacement(700, 680, 300, 'right');
  assert.equal(lower.top, 392);
  assert.equal(lower.pointer, 288);
  const long = scope.sideNotePlacement(400, 110, 1000, 'left');
  assert.equal(long.maxHeight, 384);
  assert.equal(long.top, 8);
  assert.equal(long.pointer, 102);
});

test('a spread requires room for two readable columns at the current text size', () => {
  const layout = source.slice(source.indexOf('function readingColumns('), source.indexOf('function applyLayout('));
  runInNewContext(layout, scope);
  assert.equal(scope.readingColumns(375, 20), 1);
  assert.equal(scope.readingColumns(1023, 15), 1);
  assert.equal(scope.readingColumns(1024, 20), 2);
  assert.equal(scope.readingColumns(1024, 23), 1);
  assert.equal(scope.readingColumns(1280, 24), 2);
  assert.equal(scope.readingColumns(1280, 25), 1);
  assert.equal(scope.readingColumns(375, 20, true), 1);
  assert.equal(scope.readingColumns(850, 20, true), 2);
  assert.equal(scope.readingColumns(850, 24, true), 1);
  assert.equal(scope.readingColumns(1280, 20, false, 'one'), 1);
  assert.equal(scope.readingColumns(850, 20, false, 'two'), 2);
  assert.equal(scope.readingColumns(375, 20, false, 'two'), 1);
});

test('physical page numbers skip the empty half of the last spread', () => {
  const paginator = readFileSync(new URL('../app/vendor/foliate/paginator.js', import.meta.url), 'utf8');
  const code = paginator.slice(paginator.indexOf('const folios ='), paginator.indexOf('class View {'));
  const numbers = runInNewContext(code + '\nfolios');
  assert.deepEqual(Array.from(numbers(1, 2, 1000, 1480)), ['1', '2']);
  assert.deepEqual(Array.from(numbers(2, 2, 1000, 1480)), ['3', '']);
  assert.deepEqual(Array.from(numbers(1, 2, 1000, 1000.25)), ['1', '2']);
  assert.deepEqual(Array.from(numbers(2, 1, 540, 1010)), ['2']);
});

test('resizing a book expands the page measure while keeping the chosen font size', () => {
  const attributes = new Map();
  const doc = { body: {}, defaultView: { getComputedStyle: () => ({ writingMode: 'horizontal-tb' }) } };
  const renderer = {
    getContents: () => [{ doc }],
    getAttribute: name => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    toggleAttribute: (name, enabled) => enabled ? attributes.set(name, '') : attributes.delete(name),
  };
  const readerStage = { clientWidth: 1280, clientHeight: 800 };
  const context = {
    stage: readerStage, font: 20, pageTurnMode: 'auto', columnPreference: 'two',
    readerPage: { hasAttribute: () => false },
    spacing: { 'reader-page-margin': 'standard' },
    readerSpacing: { 'reader-page-margin': { standard: 26 } },
  };
  runInNewContext(source.slice(source.indexOf('function readingColumns('), source.indexOf('function applyStyles(')), context);
  const session = { view: { renderer } };
  context.applyLayout(session);
  assert.equal(session.columns, 2);
  assert.equal(attributes.get('max-inline-size'), '640px');
  readerStage.clientWidth = 1800;
  context.applyLayout(session);
  assert.equal(session.columns, 2);
  assert.equal(attributes.get('max-inline-size'), '900px');
  assert.equal(context.font, 20);
  doc.defaultView.getComputedStyle = () => ({ writingMode: 'vertical-rl' });
  context.applyLayout(session);
  assert.equal(attributes.get('max-inline-size'), '400px');
});
