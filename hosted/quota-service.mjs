import { randomUUID } from 'node:crypto';

const timeZone = 'Asia/Shanghai';
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export class QuotaError extends Error {
  constructor(message, status, code, { resetAt = null } = {}) {
    super(message);
    this.name = 'QuotaError';
    this.status = status;
    this.code = code;
    this.resetAt = resetAt;
  }
}

function shanghaiDate(now) {
  return dateFormatter.format(new Date(now));
}

function resetAt(now) {
  const date = shanghaiDate(now);
  const next = new Date(`${date}T00:00:00+08:00`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

function normalizedLimit(value) {
  const limit = Number(value ?? 100);
  if (!Number.isInteger(limit) || limit < 0) throw new TypeError('Daily insight limit must be a non-negative integer.');
  return limit;
}

export function createQuotaService(db, { dailyLimit = 100, now = Date.now } = {}) {
  const limit = normalizedLimit(dailyLimit);
  db.exec(`
    CREATE TABLE IF NOT EXISTS insight_quota_ledger (
      user_id TEXT NOT NULL,
      date_key TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, date_key)
    );
    CREATE TABLE IF NOT EXISTS insight_quota_reservations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      generation_key TEXT NOT NULL,
      date_key TEXT NOT NULL,
      reserved_count INTEGER NOT NULL CHECK (reserved_count > 0),
      settled_count INTEGER,
      state TEXT NOT NULL CHECK (state IN ('reserved', 'settled', 'released')),
      result_json TEXT,
      execution_token TEXT,
      lease_expires_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (user_id, generation_key)
    );
    CREATE INDEX IF NOT EXISTS insight_quota_reservations_user
      ON insight_quota_reservations(user_id, date_key, state);
  `);
  const reservationColumns = new Set(
    db.prepare('PRAGMA table_info(insight_quota_reservations)').all().map(column => column.name),
  );
  if (!reservationColumns.has('execution_token')) {
    db.exec('ALTER TABLE insight_quota_reservations ADD COLUMN execution_token TEXT');
  }
  if (!reservationColumns.has('lease_expires_at')) {
    db.exec('ALTER TABLE insight_quota_reservations ADD COLUMN lease_expires_at INTEGER NOT NULL DEFAULT 0');
  }
  const getLedger = db.prepare(
    'SELECT used FROM insight_quota_ledger WHERE user_id = ? AND date_key = ?',
  );
  const putLedger = db.prepare(`
    INSERT INTO insight_quota_ledger (user_id, date_key, used, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, date_key) DO UPDATE SET used = excluded.used, updated_at = excluded.updated_at
  `);
  const getReservationByKey = db.prepare(
    'SELECT * FROM insight_quota_reservations WHERE user_id = ? AND generation_key = ?',
  );
  const getReservation = db.prepare('SELECT * FROM insight_quota_reservations WHERE id = ?');
  const putReservation = db.prepare(`
    INSERT INTO insight_quota_reservations
      (id, user_id, generation_key, date_key, reserved_count, state,
       execution_token, lease_expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?, ?, ?)
  `);
  const updateReservation = db.prepare(`
    UPDATE insight_quota_reservations
    SET settled_count = ?, state = ?, result_json = ?, updated_at = ?
    WHERE id = ?
  `);
  const retryReservation = db.prepare(`
    UPDATE insight_quota_reservations
    SET date_key = ?, reserved_count = ?, settled_count = NULL, state = 'reserved',
      result_json = NULL, execution_token = ?, lease_expires_at = ?, updated_at = ?
    WHERE id = ?
  `);
  const claimReservation = db.prepare(`
    UPDATE insight_quota_reservations
    SET execution_token = ?, lease_expires_at = ?, updated_at = ?
    WHERE id = ? AND state = 'reserved'
  `);

  function quotaFor(userId) {
    const date = shanghaiDate(now());
    const used = getLedger.get(userId, date)?.used ?? 0;
    return {
      limit,
      used,
      remaining: Math.max(0, limit - used),
      resetAt: resetAt(now()),
    };
  }

  function exhausted() {
    return new QuotaError('今日会意额度已用完。', 429, 'quota_exhausted', {
      resetAt: resetAt(now()),
    });
  }

  function reserve(userId, generationKey, count = 1, {
    executionToken = randomUUID(),
    leaseMs = 120_000,
  } = {}) {
    if (typeof userId !== 'string' || !userId || typeof generationKey !== 'string' ||
        !generationKey || !Number.isInteger(count) || count < 1 ||
        typeof executionToken !== 'string' || !executionToken ||
        !Number.isInteger(leaseMs) || leaseMs < 1_000) {
      throw new TypeError('Invalid quota reservation.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = getReservationByKey.get(userId, generationKey);
      if (existing) {
        if (existing.state === 'settled') {
          db.exec('COMMIT');
          return {
            id: existing.id,
            existing: true,
            state: existing.state,
            result: existing.result_json ? JSON.parse(existing.result_json) : null,
            quota: quotaFor(userId),
          };
        }
        if (existing.state === 'reserved' && existing.execution_token &&
            existing.execution_token !== executionToken &&
            existing.lease_expires_at > now()) {
          db.exec('COMMIT');
          return {
            id: existing.id,
            existing: true,
            claimed: false,
            state: 'reserved',
            result: null,
            quota: quotaFor(userId),
          };
        }
        if (existing.state === 'reserved') {
          const timestamp = now();
          claimReservation.run(executionToken, timestamp + leaseMs, timestamp, existing.id);
          db.exec('COMMIT');
          return {
            id: existing.id,
            existing: true,
            claimed: true,
            state: 'reserved',
            result: null,
            quota: quotaFor(userId),
          };
        }
      }
      const date = shanghaiDate(now());
      const used = getLedger.get(userId, date)?.used ?? 0;
      if (limit === 0 || used + count > limit) throw exhausted();
      const timestamp = now();
      const id = existing?.id || randomUUID();
      putLedger.run(userId, date, used + count, timestamp);
      if (existing) {
        retryReservation.run(date, count, executionToken, timestamp + leaseMs, timestamp, id);
      } else {
        putReservation.run(
          id, userId, generationKey, date, count,
          executionToken, timestamp + leaseMs, timestamp, timestamp,
        );
      }
      db.exec('COMMIT');
      return {
        id,
        existing: false,
        claimed: true,
        state: 'reserved',
        result: null,
        quota: quotaFor(userId),
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function settle(id, count, result = null) {
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('Invalid settled count.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const reservation = getReservation.get(id);
      if (!reservation) throw new QuotaError('额度预留不存在。', 404, 'reservation_missing');
      if (reservation.state === 'settled') {
        db.exec('COMMIT');
        return {
          state: 'settled',
          count: reservation.settled_count,
          result: reservation.result_json ? JSON.parse(reservation.result_json) : null,
          quota: quotaFor(reservation.user_id),
        };
      }
      if (reservation.state !== 'reserved') {
        throw new QuotaError('额度预留已释放。', 409, 'reservation_released');
      }
      const used = getLedger.get(reservation.user_id, reservation.date_key)?.used ?? 0;
      const difference = count - reservation.reserved_count;
      if (difference > 0 && used + difference > limit) throw exhausted();
      const nextUsed = Math.max(0, used + difference);
      putLedger.run(reservation.user_id, reservation.date_key, nextUsed, now());
      updateReservation.run(count, 'settled', result === null ? null : JSON.stringify(result), now(), id);
      db.exec('COMMIT');
      return { state: 'settled', count, result, quota: quotaFor(reservation.user_id) };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function release(id) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const reservation = getReservation.get(id);
      if (!reservation) throw new QuotaError('额度预留不存在。', 404, 'reservation_missing');
      if (reservation.state !== 'reserved') {
        db.exec('COMMIT');
        return { state: reservation.state, quota: quotaFor(reservation.user_id) };
      }
      const used = getLedger.get(reservation.user_id, reservation.date_key)?.used ?? 0;
      putLedger.run(reservation.user_id, reservation.date_key,
        Math.max(0, used - reservation.reserved_count), now());
      updateReservation.run(null, 'released', null, now(), id);
      db.exec('COMMIT');
      return { state: 'released', quota: quotaFor(reservation.user_id) };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  function find(userId, generationKey) {
    const row = getReservationByKey.get(userId, generationKey);
    return row ? {
      id: row.id,
      state: row.state,
      result: row.result_json ? JSON.parse(row.result_json) : null,
      quota: quotaFor(userId),
    } : null;
  }

  return { quotaFor, reserve, settle, release, find, limit, timeZone };
}
