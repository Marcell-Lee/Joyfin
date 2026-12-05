export const LANGUAGE_DEPTHS = Object.freeze([
  'plain',
  'daily',
  'professional',
  'academic',
]);

export const DEFAULT_LANGUAGE_DEPTH = 'daily';

export const SURVEY_STATUSES = Object.freeze([
  'unanswered',
  'skipped',
  'completed',
]);

const DEFAULT_PROFILE = Object.freeze({
  languageDepth: DEFAULT_LANGUAGE_DEPTH,
  companionPreference: '',
  surveyStatus: 'unanswered',
  version: 1,
  updatedAt: null,
});

export class ReaderProfileError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ReaderProfileError';
    this.status = status;
  }
}

function normalizedPreference(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ReaderProfileError('陪伴偏好必须是文字。');
  const text = value.trim();
  if ([...text].length > 120) throw new ReaderProfileError('陪伴偏好不能超过 120 个字。');
  return text;
}

function normalizedLanguageDepth(value, fallback = DEFAULT_LANGUAGE_DEPTH) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!LANGUAGE_DEPTHS.includes(value)) throw new ReaderProfileError('语言深度无效。');
  return value;
}

function expectedVersion(value, current) {
  if (value === undefined) return current.version;
  if (!Number.isInteger(value) || value < 1) throw new ReaderProfileError('偏好版本无效。');
  if (value !== current.version) throw new ReaderProfileError('阅读偏好已在其他页面更新。', 409);
  return value;
}

function rowProfile(row) {
  if (!row) return { ...DEFAULT_PROFILE };
  return {
    languageDepth: row.language_depth || DEFAULT_LANGUAGE_DEPTH,
    companionPreference: row.companion_preference || '',
    surveyStatus: row.survey_status,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

export function createReaderProfileStore(db, { now = Date.now } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reader_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      language_depth TEXT NOT NULL DEFAULT 'daily'
        CHECK (language_depth IN ('plain', 'daily', 'professional', 'academic')),
      companion_preference TEXT NOT NULL DEFAULT '',
      survey_status TEXT NOT NULL DEFAULT 'unanswered'
        CHECK (survey_status IN ('unanswered', 'skipped', 'completed')),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
      updated_at INTEGER
    );
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(reader_profile)').all()
    .map(column => column.name));
  for (const [name, definition] of [
    ['language_depth', "TEXT NOT NULL DEFAULT 'daily'"],
    ['companion_preference', "TEXT NOT NULL DEFAULT ''"],
    ['survey_status', "TEXT NOT NULL DEFAULT 'unanswered'"],
    ['version', 'INTEGER NOT NULL DEFAULT 1'],
    ['updated_at', 'INTEGER'],
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE reader_profile ADD COLUMN ${name} ${definition}`);
  }
  // Older installations used an education level. Its value is intentionally
  // ignored; the new preference starts at the daily default.
  if (columns.has('level')) {
    db.exec(`UPDATE reader_profile
      SET survey_status = 'completed'
      WHERE level IS NOT NULL AND level != '' AND survey_status = 'unanswered';`);
  }
  db.exec(`UPDATE reader_profile
    SET language_depth = 'daily'
    WHERE language_depth IS NULL OR language_depth = ''
      OR language_depth NOT IN ('plain', 'daily', 'professional', 'academic');`);

  const selectProfile = db.prepare(`SELECT language_depth, companion_preference, survey_status,
    version, updated_at FROM reader_profile WHERE id = 1`);
  const insertProfile = db.prepare(`INSERT INTO reader_profile
    (id, language_depth, companion_preference, survey_status, version, updated_at)
    VALUES (1, ?, ?, ?, ?, ?)`);
  const updateProfile = db.prepare(`UPDATE reader_profile
    SET language_depth = ?, companion_preference = ?, survey_status = ?, version = ?, updated_at = ?
    WHERE id = 1`);
  const deleteProfile = db.prepare('DELETE FROM reader_profile WHERE id = 1');

  function get() {
    return rowProfile(selectProfile.get());
  }

  function update(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ReaderProfileError('阅读偏好内容无效。');
    }
    const current = get();
    const version = expectedVersion(payload.version, current);
    const surveyStatus = payload.surveyStatus;
    if (!SURVEY_STATUSES.includes(surveyStatus) || surveyStatus === 'unanswered') {
      throw new ReaderProfileError('问卷状态无效。');
    }
    const completed = surveyStatus === 'completed';
    const languageDepth = normalizedLanguageDepth(
      payload.languageDepth,
      current.languageDepth || DEFAULT_LANGUAGE_DEPTH,
    );
    const companionPreference = completed ? normalizedPreference(payload.companionPreference) : '';
    const next = {
      languageDepth,
      companionPreference,
      surveyStatus,
      version: version + 1,
      updatedAt: now(),
    };

    db.exec('BEGIN IMMEDIATE');
    try {
      if (selectProfile.get()) {
        updateProfile.run(
          next.languageDepth,
          next.companionPreference,
          next.surveyStatus,
          next.version,
          next.updatedAt,
        );
      } else {
        insertProfile.run(
          next.languageDepth,
          next.companionPreference,
          next.surveyStatus,
          next.version,
          next.updatedAt,
        );
      }
      db.exec('COMMIT');
      return next;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function clear(payload = {}) {
    const current = get();
    expectedVersion(payload.version, current);
    deleteProfile.run();
    return get();
  }

  return { get, update, clear };
}
