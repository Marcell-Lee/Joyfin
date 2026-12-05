import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  ReaderProfileError,
  createReaderProfileStore,
} from '../reader-profile.mjs';

function database() {
  return new DatabaseSync(':memory:');
}

test('a new installation returns one unanswered profile with the daily depth', () => {
  const db = database();
  const profile = createReaderProfileStore(db, { now: () => 100 });
  assert.deepEqual(profile.get(), {
    languageDepth: 'daily',
    companionPreference: '',
    surveyStatus: 'unanswered',
    version: 1,
    updatedAt: null,
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM reader_profile').get().count, 0);
});

test('completed answers persist and reopen without creating a second row', () => {
  const db = database();
  const profile = createReaderProfileStore(db, { now: () => 200 });
  const saved = profile.update({
    surveyStatus: 'completed',
    languageDepth: 'professional',
    companionPreference: '简明直接，偶尔举例',
    version: 1,
  });
  assert.deepEqual(saved, {
    languageDepth: 'professional',
    companionPreference: '简明直接，偶尔举例',
    surveyStatus: 'completed',
    version: 2,
    updatedAt: 200,
  });
  assert.deepEqual(createReaderProfileStore(db).get(), saved);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM reader_profile').get().count, 1);
});

test('skipped state persists across a fresh store and can later be completed', () => {
  const db = database();
  const profile = createReaderProfileStore(db, { now: () => 300 });
  const skipped = profile.update({ surveyStatus: 'skipped', version: 1 });
  assert.deepEqual(skipped, {
    languageDepth: 'daily',
    companionPreference: '',
    surveyStatus: 'skipped',
    version: 2,
    updatedAt: 300,
  });
  assert.equal(createReaderProfileStore(db).get().surveyStatus, 'skipped');
  const completed = createReaderProfileStore(db, { now: () => 301 }).update({
    surveyStatus: 'completed',
    languageDepth: 'academic',
    companionPreference: '先解释术语',
    version: 2,
  });
  assert.equal(completed.surveyStatus, 'completed');
  assert.equal(completed.languageDepth, 'academic');
});

test('the profile remains a single reader-level record across multiple books', () => {
  const db = database();
  db.exec(`CREATE TABLE books (id TEXT PRIMARY KEY);
    INSERT INTO books VALUES ('book-a'), ('book-b');`);
  const profile = createReaderProfileStore(db, { now: () => 400 });
  profile.update({
    surveyStatus: 'completed',
    languageDepth: 'plain',
    companionPreference: '耐心举例',
    version: 1,
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM books').get().count, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM reader_profile').get().count, 1);
  assert.equal(profile.get().languageDepth, 'plain');
});

test('updates enforce versioning, enums and the 120-character limit without changing saved data', () => {
  const db = database();
  const profile = createReaderProfileStore(db, { now: () => 500 });
  const first = profile.update({
    surveyStatus: 'completed',
    languageDepth: 'plain',
    companionPreference: '短句',
    version: 1,
  });
  assert.throws(() => profile.update({
    surveyStatus: 'completed', languageDepth: 'daily', companionPreference: '', version: 1,
  }), error => error instanceof ReaderProfileError && error.status === 409);
  assert.throws(() => profile.update({
    surveyStatus: 'completed', languageDepth: 'doctorate', companionPreference: '', version: 2,
  }), ReaderProfileError);
  assert.throws(() => profile.update({
    surveyStatus: 'completed', languageDepth: 'daily', companionPreference: '字'.repeat(121), version: 2,
  }), ReaderProfileError);
  assert.throws(() => profile.update({ surveyStatus: 'unanswered', version: 2 }), ReaderProfileError);
  assert.deepEqual(profile.get(), first);
});

test('clearing restores the unanswered default while preserving unrelated database data', () => {
  const db = database();
  db.exec("CREATE TABLE legacy_notes (id TEXT PRIMARY KEY, body TEXT); INSERT INTO legacy_notes VALUES ('n1', 'keep');");
  const profile = createReaderProfileStore(db);
  profile.update({
    surveyStatus: 'completed',
    languageDepth: 'academic',
    companionPreference: '重视研究依据',
    version: 1,
  });
  const cleared = profile.clear({ version: 2 });
  assert.deepEqual(cleared, {
    languageDepth: 'daily',
    companionPreference: '',
    surveyStatus: 'unanswered',
    version: 1,
    updatedAt: null,
  });
  assert.equal(db.prepare('SELECT body FROM legacy_notes').get().body, 'keep');
});

test('an existing database upgrades in place and a failed write can be retried', () => {
  const db = database();
  db.exec("CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT); INSERT INTO books VALUES ('book-a', 'Keep me');");
  const profile = createReaderProfileStore(db, { now: () => 600 });
  const first = profile.update({ surveyStatus: 'skipped', version: 1 });
  db.exec(`CREATE TRIGGER block_profile_update BEFORE UPDATE ON reader_profile
    BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END;`);
  assert.throws(() => profile.update({
    surveyStatus: 'completed',
    languageDepth: 'professional',
    companionPreference: '保留输入后重试',
    version: first.version,
  }), /simulated disk failure/);
  assert.deepEqual(profile.get(), first);
  db.exec('DROP TRIGGER block_profile_update');
  const retried = profile.update({
    surveyStatus: 'completed',
    languageDepth: 'professional',
    companionPreference: '保留输入后重试',
    version: first.version,
  });
  assert.equal(retried.surveyStatus, 'completed');
  assert.equal(retried.languageDepth, 'professional');
  assert.equal(retried.companionPreference, '保留输入后重试');
  assert.equal(db.prepare('SELECT title FROM books').get().title, 'Keep me');
});

test('an older education level is ignored and the profile starts at daily', () => {
  const db = database();
  db.exec(`
    CREATE TABLE reader_profile (id INTEGER PRIMARY KEY, level TEXT);
    INSERT INTO reader_profile VALUES (1, 'graduate');
  `);
  const profile = createReaderProfileStore(db, { now: () => 700 });
  assert.deepEqual(profile.get(), {
    languageDepth: 'daily',
    companionPreference: '',
    surveyStatus: 'completed',
    version: 1,
    updatedAt: null,
  });
  const updated = profile.update({
    surveyStatus: 'completed',
    languageDepth: 'professional',
    companionPreference: '保留研究背景说明',
    version: 1,
  });
  assert.equal(updated.languageDepth, 'professional');
  assert.equal(updated.version, 2);
  assert.equal(db.prepare('SELECT language_depth FROM reader_profile WHERE id = 1').get().language_depth,
    'professional');
});

test('an older table without an education level still receives the daily default', () => {
  const db = database();
  db.exec('CREATE TABLE reader_profile (id INTEGER PRIMARY KEY, companion_preference TEXT);');
  const profile = createReaderProfileStore(db);
  assert.equal(profile.get().languageDepth, 'daily');
  const updated = profile.update({
    surveyStatus: 'completed',
    languageDepth: 'plain',
    companionPreference: '简单一点',
    version: 1,
  });
  assert.equal(updated.languageDepth, 'plain');
});
