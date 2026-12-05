import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const sessionCookie = 'fish_session';

export class AuthError extends Error {
  constructor(message, status = 400, code = 'auth_error') {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

function normalizeUsername(value) {
  if (typeof value !== 'string') throw new AuthError('请输入用户名。');
  const username = value.normalize('NFKC').trim();
  if (!/^[\p{L}\p{N}_.-]{3,32}$/u.test(username)) {
    throw new AuthError('用户名需为 3–32 个字，可使用文字、数字、下划线、短横线或句点。');
  }
  return username;
}

function validatePassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 256) {
    throw new AuthError('密码长度需为 8–256 位。');
  }
  return value;
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function parseCookies(header = '') {
  return Object.fromEntries(String(header).split(';').map(part => {
    const index = part.indexOf('=');
    if (index < 0) return null;
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(Boolean));
}

export function sessionCookieHeader(token, expiresAt, { secure = true } = {}) {
  return `${sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; ` +
    `${secure ? 'Secure; ' : ''}Max-Age=${Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))}`;
}

export function clearSessionCookieHeader({ secure = true } = {}) {
  return `${sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; ${secure ? 'Secure; ' : ''}Max-Age=0`;
}

export function createAuthService(db, {
  now = Date.now,
  sessionTtlMs = 30 * 24 * 60 * 60 * 1000,
  secureCookie = true,
  rateWindowMs = 10 * 60 * 1000,
  rateLimit = 20,
} = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hosted_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hosted_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES hosted_users(id),
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS hosted_sessions_user ON hosted_sessions(user_id);
  `);
  const findUserByName = db.prepare(
    'SELECT * FROM hosted_users WHERE username_key = ?',
  );
  const insertUser = db.prepare(`
    INSERT INTO hosted_users
      (id, username, username_key, password_salt, password_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertSession = db.prepare(`
    INSERT INTO hosted_sessions (token_hash, user_id, created_at, expires_at, revoked_at)
    VALUES (?, ?, ?, ?, NULL)
  `);
  const findSession = db.prepare(`
    SELECT session.token_hash, session.user_id, session.expires_at, session.revoked_at,
      user.username
    FROM hosted_sessions session
    JOIN hosted_users user ON user.id = session.user_id
    WHERE session.token_hash = ?
  `);
  const revokeSession = db.prepare(
    'UPDATE hosted_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
  );
  const limiter = new Map();

  function checkRate(action, identity) {
    const timestamp = now();
    const key = `${action}:${identity}`;
    const state = limiter.get(key);
    if (!state || timestamp - state.startedAt >= rateWindowMs) {
      limiter.set(key, { startedAt: timestamp, count: 1 });
      return;
    }
    state.count++;
    if (state.count > rateLimit) {
      throw new AuthError('操作过于频繁，请稍后重试。', 429, 'rate_limited');
    }
  }

  async function passwordRecord(password, salt = randomBytes(16).toString('hex')) {
    const digest = await scrypt(password, salt, 64);
    return { salt, hash: Buffer.from(digest).toString('hex') };
  }

  async function verifyPassword(password, user) {
    const record = await passwordRecord(password, user.password_salt);
    const actual = Buffer.from(record.hash, 'hex');
    const expected = Buffer.from(user.password_hash, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  function createSession(user) {
    const token = randomBytes(32).toString('base64url');
    const timestamp = now();
    const expiresAt = timestamp + sessionTtlMs;
    insertSession.run(tokenHash(token), user.id, timestamp, expiresAt);
    return {
      token,
      cookie: sessionCookieHeader(token, expiresAt, { secure: secureCookie }),
      session: {
        authenticated: true,
        user: { id: user.id, username: user.username },
        expiresAt,
      },
    };
  }

  async function register(usernameValue, passwordValue, rateIdentity = '') {
    const username = normalizeUsername(usernameValue);
    const password = validatePassword(passwordValue);
    checkRate('register', rateIdentity || username.toLocaleLowerCase('zh-CN'));
    const key = username.toLocaleLowerCase('zh-CN');
    if (findUserByName.get(key)) throw new AuthError('用户名已被使用。', 409, 'username_taken');
    const record = await passwordRecord(password);
    const user = {
      id: randomBytes(16).toString('hex'),
      username,
      password_salt: record.salt,
      password_hash: record.hash,
    };
    try {
      insertUser.run(user.id, user.username, key, user.password_salt, user.password_hash, now());
    } catch (error) {
      if (/UNIQUE/.test(error.message)) throw new AuthError('用户名已被使用。', 409, 'username_taken');
      throw error;
    }
    return createSession(user);
  }

  async function login(usernameValue, passwordValue, rateIdentity = '') {
    const username = normalizeUsername(usernameValue);
    const password = validatePassword(passwordValue);
    checkRate('login', rateIdentity || username.toLocaleLowerCase('zh-CN'));
    const user = findUserByName.get(username.toLocaleLowerCase('zh-CN'));
    if (!user || !await verifyPassword(password, user)) {
      throw new AuthError('用户名或密码不正确。', 401, 'invalid_credentials');
    }
    return createSession(user);
  }

  function current(token) {
    if (!token) return null;
    const row = findSession.get(tokenHash(token));
    if (!row || row.revoked_at || row.expires_at <= now()) return null;
    return {
      authenticated: true,
      user: { id: row.user_id, username: row.username },
      expiresAt: row.expires_at,
    };
  }

  function logout(token) {
    if (token) revokeSession.run(now(), tokenHash(token));
  }

  return {
    register,
    login,
    current,
    logout,
    cookieName: sessionCookie,
    secureCookie,
  };
}
