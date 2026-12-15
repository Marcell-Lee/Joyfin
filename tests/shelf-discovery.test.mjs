import assert from 'node:assert/strict';
import test from 'node:test';
import { shelfSelection } from '../app/shelf.js';

const books = [
  {id:'a', title:'新书', author:'甲'},
  {id:'b', title:'A Tale of Two Cities', englishOriginal:{ title:'双城记' }, author:'Dickens', progress:.3, opened:25},
  {id:'c', title:'读完', progress:.995, opened:45},
  {id:'d', title:'呐喊', author:'鲁迅', progress:0, location:'cfi', opened:28},
];
test('续读使用实际打开顺序，首屏已有位置也计入在读', () => {
  assert.equal(shelfSelection(books).featured.id, 'd');
  assert.equal(shelfSelection(books.map(({opened, ...book}) => book)).featured.id, 'b');
  assert.deepEqual(shelfSelection(books,'reading').visible.map(b => b.id), ['b','d']);
  assert.deepEqual(shelfSelection(books,'unread').visible.map(b => b.id), ['a']);
  assert.deepEqual(shelfSelection(books,'done').visible.map(b => b.id), ['c']);
  assert.equal(shelfSelection([]).featured, undefined);
  assert.equal(shelfSelection(books.slice(0,1)).featured.id,'a');
});
test('书名、英文名、译名与作者可以和阅读状态联合过滤', () => {
  for (const term of ['  双城 ', 'DICKENS','two cities']) {
    assert.deepEqual(shelfSelection(books,'reading',term).visible, [books[1]]);
  }
  assert.deepEqual(shelfSelection(books,'done','鲁迅').visible, []);
  assert.deepEqual(shelfSelection(books,'all','鲁迅').visible, [books[3]]);
});
