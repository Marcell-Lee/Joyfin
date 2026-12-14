import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/reader.js', import.meta.url), 'utf8');

function trackpad({ dir = 'ltr', view, pageTurnMode = 'auto' } = {}) {
  const handlers = new Map();
  const turns = [];
  const session = { book: { dir }, view };
  const target = {
    getSelection: () => null,
    addEventListener: (name, callback) => handlers.set(name, callback),
  };
  const code = source.slice(source.indexOf('function bindPageGestures('), source.indexOf('function turn(next)'));
  const navigation = view ? [
    source.slice(source.indexOf('async function navigate('), source.indexOf('function keyboard(')),
    source.slice(source.indexOf('function turnAcross('), source.indexOf('function bindPageGestures(')),
    source.slice(source.indexOf('function turn(next)'), source.indexOf('function resizeText(')),
  ].join('\n') : '';
  runInNewContext(navigation + code + '\nbindPageGestures(target, () => session);', {
    target, session, pageTurnMode, window: {}, canGestureTurn: () => true,
    active: session, clearPersonalSelection() {}, leaveEvidence() {}, closeNote() {}, setToc() {},
    readerSearch: { leave() {} },
    turn: next => turns.push(next),
    turnAcross: (_, right) => turns.push(right !== (dir === 'rtl')),
  });
  const wheel = (timeStamp, deltaY, deltaX = 0, deltaMode = 0) => {
    let prevented = false;
    handlers.get('wheel')({ timeStamp, deltaY, deltaX, deltaMode, clientX: 300, clientY: 200,
      preventDefault() { prevented = true; } });
    return prevented;
  };
  const swipe = (x, y) => {
    const finger = { identifier: 1, clientX: 0, clientY: 0 };
    handlers.get('touchstart')({ touches: [finger], target });
    handlers.get('touchend')({ changedTouches: [{ ...finger, clientX: x, clientY: y }], preventDefault() {} });
  };
  return { wheel, turns, session, swipe };
}

test('wheel momentum turns once and a deliberate reversal can turn back', () => {
  const { wheel, turns } = trackpad();
  wheel(0, 120);
  wheel(16, 50);
  wheel(40, 3, 30);
  assert.deepEqual(turns, [true]);
  wheel(140, -120);
  assert.deepEqual(turns, [true, false]);
  wheel(300, 3, 0, 1);
  wheel(440, 3, 0, 1);
  assert.deepEqual(turns, [true, false, true, true]);
});

test('a second two-finger swipe in the same direction turns at the same pointer position', () => {
  const { wheel, turns } = trackpad();
  for (const [time, delta] of [[0, 32], [16, 55], [48, 24], [80, 7], [112, 3], [144, 2]]) wheel(time, delta);
  assert.deepEqual(turns, [true]);

  wheel(160, 4);
  wheel(176, 7);
  wheel(192, 11);
  wheel(208, 16);
  wheel(224, 19);
  wheel(240, 10);
  wheel(256, 5);
  assert.deepEqual(turns, [true, true]);
});

test('a late larger event in the momentum tail does not trigger another page', () => {
  const { wheel, turns } = trackpad();
  for (const [time, delta] of [[0, 32], [16, 45], [48, 22], [110, 12], [175, 31]]) wheel(time, delta);
  assert.deepEqual(turns, [true]);
});

test('a distinct horizontal swipe during a turn is performed once the reader is ready', async () => {
  const firstTurn = Promise.withResolvers();
  const navigations = [];
  const view = {
    prev() {
      navigations.push('previous');
      return navigations.length === 1 ? firstTurn.promise : Promise.resolve();
    },
  };
  const { wheel, session } = trackpad({ dir: 'rtl', view });
  wheel(0, 0, 45);
  wheel(70, 0, 5);
  wheel(85, 0, 32);
  wheel(101, 0, 16);
  assert.deepEqual(navigations, ['previous']);

  firstTurn.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(navigations, ['previous', 'previous']);
  assert.equal(session.navigateBusy, false);
});

test('single-column scrolling leaves wheel deltas to the reader overflow container', () => {
  const { wheel, turns } = trackpad({ view: { renderer: { scrolled: true } } });
  assert.equal(wheel(0, 120), false);
  assert.equal(wheel(20, 3, 0, 1), false);
  assert.deepEqual(turns, []);
});

test('selected page axis ignores perpendicular and diagonal swipes, and vertical is independent of RTL', () => {
  for (const pageTurnMode of ['horizontal', 'vertical']) {
    const { swipe, turns } = trackpad({ pageTurnMode, dir: 'rtl' });
    swipe(-100, 0);
    swipe(100, 0);
    swipe(0, -100);
    swipe(0, 100);
    swipe(100, 100);
    swipe(20, 20);
    assert.deepEqual(turns, pageTurnMode === 'vertical' ? [true, false] : [false, true]);
  }
});

test('vertical mode ignores horizontal trackpad gestures but preserves the mouse wheel', () => {
  const { wheel, turns } = trackpad({ pageTurnMode: 'vertical' });
  assert.equal(wheel(0, 0, 80), false);
  assert.equal(wheel(20, 120), true);
  assert.deepEqual(turns, [true]);
});
