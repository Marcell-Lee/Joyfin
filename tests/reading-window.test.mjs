import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageSentenceTargets, selectReadingAnchors, startsInsideSentence } from '../app/page-text.js';

function anchor(text) {
  return { id: -1, cfi: 'cfi:' + text, quote: text };
}

test('recognition windows stop after reaching the minimum paragraph boundary', () => {
  const groups = [
    [anchor('甲'.repeat(280)), anchor('乙'.repeat(320))],
    [anchor('丙'.repeat(380)), anchor('丁'.repeat(290))],
    [anchor('戊'.repeat(500))],
  ];

  const selected = selectReadingAnchors(groups, { min: 1000, max: 2000 });
  assert.equal(selected.length, 4);
  assert.equal(selected.reduce((sum, item, index) =>
    sum + item.quote.length + (index ? 1 : 0), 0), 1273);
  assert.deepEqual(selected.map(item => item.id), [0, 1, 2, 3]);
});

test('recognition windows do not exceed the maximum and can split a long paragraph', () => {
  const groups = [
    [anchor('甲'.repeat(700)), anchor('乙'.repeat(700))],
    [anchor('丙'.repeat(700)), anchor('丁'.repeat(700))],
  ];

  const selected = selectReadingAnchors(groups, { min: 1000, max: 2000 });
  assert.equal(selected.length, 2);
  assert.equal(selected.reduce((sum, item, index) =>
    sum + item.quote.length + (index ? 1 : 0), 0), 1401);
});

test('recognition windows return all remaining text when the book ends early', () => {
  const selected = selectReadingAnchors([[anchor('短'.repeat(200))]], { min: 1000, max: 2000 });
  assert.equal(selected.length, 1);
  assert.equal(selected[0].quote.length, 200);
});

test('the first partial page sentence advances to the first complete sentence', () => {
  const source = readFileSync(new URL('../app/page-text.js', import.meta.url), 'utf8');
  assert.match(source, /const skipPartialFirst = visible\.startContainer\.nodeType === 3/);
  assert.match(source, /advanceTextPosition\(block, visible\.startContainer, visible\.startOffset/);
});

test('page starts distinguish sentence boundaries from partial sentences', () => {
  assert.equal(startsInsideSentence('上一页完整句子。'), false);
  assert.equal(startsInsideSentence('上一页完整句子。   '), false);
  assert.equal(startsInsideSentence('上一页句子还没结'), true);
  assert.equal(startsInsideSentence('上一页句子。’'), false);
});

test('a cross-page sentence is analyzed from the page where it starts', () => {
  const source = readFileSync(new URL('../app/page-text.js', import.meta.url), 'utf8');
  assert.match(source, /const analyze = startsInPage\(range\);/);
  assert.doesNotMatch(source, /spoilerFree \? endsInPage\(range\)/);
});

test('chapter headings and navigation are excluded from prose analysis', () => {
  const source = readFileSync(new URL('../app/page-text.js', import.meta.url), 'utf8');
  assert.match(source, /const proseBlocks = 'p, li, blockquote/);
  assert.match(source, /const excludedProse = .*h1, h2, h3, h4, h5, h6, nav, header, footer/);
});

test('sentence extraction only computes CFIs for the visible block and relevant sentences', t => {
  const filters = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_SKIP: 3, FILTER_REJECT: 2 };
  const boundary = { START_TO_START: 0, END_TO_END: 2 };
  const originalGlobals = { Node: globalThis.Node, NodeFilter: globalThis.NodeFilter, Range: globalThis.Range };
  Object.assign(globalThis, { Node: { TEXT_NODE: 3 }, NodeFilter: filters, Range: boundary });
  t.after(() => Object.assign(globalThis, originalGlobals));

  const text = '第一句。第二句。第三句。第四句。第五句。';
  const nodes = Array.from({ length: 500 }, (_, index) => ({
    nodeType: 3,
    data: text,
    position: index * 100,
    parentElement: { closest: selector => selector.startsWith('p,') ? nodes[index].parentElement : null },
  }));
  const doc = {
    body: {},
    createTreeWalker(_root, _mask, { acceptNode }) {
      let index = 0;
      return {
        nextNode() {
          while (index < nodes.length) {
            const node = nodes[index++];
            if (acceptNode(node) === filters.FILTER_ACCEPT) return node;
          }
          return null;
        },
      };
    },
    createRange() {
      return {
        setStart(node, offset) { this.startContainer = node; this.start = node.position + offset; },
        setEnd(node, offset) { this.end = node.position + offset; },
        cloneRange() { return { ...this }; },
        collapse(toStart) { if (toStart) this.end = this.start; else this.start = this.end; },
        compareBoundaryPoints(which, other) {
          const field = which === boundary.START_TO_START ? 'start' : 'end';
          return Math.sign(this[field] - other[field]);
        },
      };
    },
  };
  nodes.forEach(node => { node.ownerDocument = doc; });
  const visible = doc.createRange();
  visible.setStart(nodes[250], 9);
  visible.setEnd(nodes[250], 14);
  const cfis = [];
  const view = { getCFI: (_index, range) => {
    const cfi = `${range.start}:${range.end}`;
    cfis.push(cfi);
    return cfi;
  } };

  const targets = pageSentenceTargets(view, 0, visible, { spoilerFree: true });
  assert.deepEqual(targets.map(({ text: quote, readOnly, preceding }) =>
    [quote, readOnly, preceding.map(sentence => sentence.quote)]), [
    ['第三句。', true, ['第一句。', '第二句。']],
    ['第四句。', false, ['第二句。', '第三句。']],
  ]);
  assert.deepEqual(cfis, ['25000:25020', '25008:25012', '25000:25004', '25004:25008', '25012:25016']);
});
