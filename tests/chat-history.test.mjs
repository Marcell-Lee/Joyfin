import assert from 'node:assert/strict';
import test from 'node:test';
import { chatExplanationId, legacyChatEntries } from '../app/chat-history.js';

test('migration keeps a legacy question, answer, references and the last opened explanation', () => {
  const context = { key: 'explanation-1', quote: '原句', cfi: 'epubcfi(/2)', explanation: '原句解读' };
  const turn = {
    id: 'saved-turn', key: context.key, sentAt: 400, answerId: 'answer-1', reply: '回复',
    explicitReferences: [{ role: 'source', quote: context.quote, cfi: context.cfi }],
    payload: { message: '问题', quote: context.quote, cfi: context.cfi },
  };
  const legacy = { turns: [turn], context };
  const [savedTurn, savedExplanation] = legacyChatEntries(legacy);
  assert.deepEqual(savedTurn, { ...turn, type: 'turn', status: 'complete' });
  assert.deepEqual(savedExplanation, {
    id: chatExplanationId(context), type: 'explanation', sentAt: 399, text: context.explanation,
    source: { quote: context.quote, cfi: context.cfi }, context,
  });
  assert.deepEqual(legacyChatEntries(legacy), [savedTurn, savedExplanation]);
  assert.equal(turn.status, undefined);
});

test('migration handles old entries without IDs or timestamps and skips invalid questions', () => {
  const turns = [null, { payload: { message: '' } }, { payload: { message: '旧的问题' } }];
  const [entry] = legacyChatEntries({ turns, context: { references: [] } });
  assert.equal(entry.type, 'turn');
  assert.equal(entry.status, 'failed');
  assert.equal(entry.sentAt, 2);
  assert.match(entry.id, /^legacy:/);
  assert.deepEqual(legacyChatEntries({ turns }), [entry]);
  assert.deepEqual(legacyChatEntries(null), []);
});

test('an explanation identity uses the source and original key rather than presentation text', () => {
  const context = { key: 'same-note', cfi: 'epubcfi(/2)', explanation: '解读' };
  assert.equal(chatExplanationId(context), chatExplanationId({ ...context, explanation: '新版文字' }));
  assert.notEqual(chatExplanationId(context), chatExplanationId({ ...context, cfi: 'epubcfi(/4)' }));
});
