const messages = Object.freeze({
  bookmark_update: '暂时无法更新书签，请重试。',
  bookmark_read: '暂时无法读取书签。',
  reading_failure: '阅读操作失败。',
  companion_failure: '伴读未能完成。',
  companion_unconfigured: '伴读尚未配置模型。',
  selection_failure: '未能完成所选内容的解读。',
  reading_progress: '未能保存阅读进度。',
  annotation_failure: '未能完成批注操作。',
  navigation_failure: '未能跳转到指定的阅读位置。',
});

export function createReaderFailureStore(db, { now = Date.now } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reader_failures (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      book_id TEXT,
      code TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS reader_failure_retention AFTER INSERT ON reader_failures
    BEGIN
      DELETE FROM reader_failures WHERE id <= (
        SELECT id FROM reader_failures ORDER BY id DESC LIMIT 1 OFFSET 100
      );
    END;
  `);
  const insert = db.prepare('INSERT INTO reader_failures (at, book_id, code) VALUES (?, ?, ?)');
  const recent = db.prepare('SELECT id, at, book_id AS bookId, code FROM reader_failures ORDER BY id DESC LIMIT 100');
  return {
    record(input) {
      const { bookId = null, code } = input ?? {};
      if (typeof code !== 'string' || !Object.hasOwn(messages, code) || (bookId !== null &&
          (typeof bookId !== 'string' || (bookId !== 'sample' && !/^[a-f0-9]{64}$/.test(bookId))))) {
        throw Object.assign(new Error('阅读故障记录无效。'), { status: 400 });
      }
      insert.run(now(), bookId, code);
    },
    list() {
      return recent.all().map(entry => ({ ...entry, message: messages[entry.code] }));
    },
  };
}
