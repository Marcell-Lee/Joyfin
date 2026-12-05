import { randomBytes } from 'node:crypto';

const pageSize = 30;
const newId = () => randomBytes(32).toString('hex');
const clientStatuses = new Set(['applied', 'stale', 'failed', 'skipped']);
const runStatuses = new Set(['running', 'ready', 'insufficient', 'failed', 'idle', 'unconfigured', 'interrupted']);
const redactedRunText = new Set(['bookTitle', 'chapter', 'summary']);
const runColumns = {
  bookId: 'book_id', bookTitle: 'book_title', chapter: 'chapter', kind: 'kind', summary: 'summary',
  status: 'status', reuse: 'reuse', sourceTraceId: 'source_trace_id', analysisId: 'analysis_id',
  candidateCount: 'candidate_count', noteCount: 'note_count', clientStatus: 'client_status',
  target: 'target_json', context: 'context_json', strategy: 'strategy_json',
  ruleVersion: 'rule_version_json', model: 'model_json', batchId: 'batch_id',
};
const runSummary = `id, book_id AS bookId, book_title AS bookTitle, chapter, kind, summary,
  status, reuse, started_at AS startedAt, ended_at AS endedAt, candidate_count AS candidateCount,
  note_count AS noteCount,
  (SELECT CASE WHEN COUNT(*) = COUNT(json_extract(output_json, '$.usage.total_tokens'))
    THEN SUM(json_extract(output_json, '$.usage.total_tokens')) END
    FROM ai_trace_spans WHERE run_id = ai_trace_runs.id
      AND (name = '模型调用' OR json_extract(metadata_json, '$.kind') = 'model')) AS totalTokens`;
const spanSummary = `id, parent_id AS parentId, name, status,
  started_at AS startedAt, ended_at AS endedAt, duration_ms AS durationMs`;
const callCondition = "s.name = '模型调用' OR json_extract(s.metadata_json, '$.kind') = 'model'";
const callRole = `CASE WHEN p.name = '生成解释' THEN 'explain'
  WHEN p.name = '识别候选' OR g.name = '识别候选' THEN 'identify'
  WHEN r.kind = 'background' THEN 'background' ELSE 'model' END`;
const callTables = `FROM ai_trace_spans s JOIN ai_trace_runs r ON r.id = s.run_id
  LEFT JOIN ai_trace_spans p ON p.id = s.parent_id LEFT JOIN ai_trace_spans g ON g.id = p.parent_id`;
const callSummary = `s.id, s.run_id AS runId, s.status, s.started_at AS startedAt,
  s.ended_at AS endedAt, s.duration_ms AS durationMs, r.summary, r.chapter, r.book_title AS bookTitle,
  r.status AS runStatus, ${callRole} AS role, json_extract(s.input_json, '$.model') AS model,
  json_extract(s.output_json, '$.usage.total_tokens') AS totalTokens,
  json_extract(r.strategy_json, '$.name') AS strategy, s.input_json AS inputJson`;

function userMessageContent(input) {
  const messages = Array.isArray(input?.input) ? input.input :
    Array.isArray(input?.messages) ? input.messages : [];
  const message = messages.findLast(item => item?.role === 'user');
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  return content.findLast(item => typeof item?.text === 'string')?.text ?? null;
}

function explanationCandidateSummary(inputJson) {
  const content = userMessageContent(decode(inputJson));
  if (!content) return null;
  let payload;
  try {
    payload = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    return null;
  }
  const quotes = [...new Set((Array.isArray(payload?.candidates) ? payload.candidates : [])
    .map(candidate => candidate?.passage?.quote)
    .filter(quote => typeof quote === 'string' && quote.trim())
    .map(quote => quote.trim()))];
  if (!quotes.length) return null;
  const text = quotes.join('；');
  return '候选：' + (text.length > 360 ? text.slice(0, 359) + '…' : text);
}

function callListView(call) {
  const { inputJson, ...visible } = call;
  if (visible.role !== 'explain') return visible;
  const summary = explanationCandidateSummary(inputJson);
  return summary ? { ...visible, summary } : visible;
}

function callRelations(spans) {
  const ids = new Set(spans.map(call => call.id));
  const roots = spans.filter(call => call.role === 'identify');
  return spans.map(({ upstream, ...call }) => ({
    ...call,
    upstreamIds: decode(upstream)?.filter(id => ids.has(id)) ??
      (call.role === 'explain' && roots.length === 1 ? [roots[0].id] : []),
  }));
}

function scrub(value, secret) {
  if (typeof value === 'string') return secret ? value.replaceAll(secret, '[已隐藏]') : value;
  if (Array.isArray(value)) return value.map(item => scrub(item, secret));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (/^(api[_-]?key|authorization|proxy-authorization|cookie|set-cookie)$/i.test(key)) return [];
    return [[scrub(key, secret), scrub(item, secret)]];
  }));
}

const encode = (value, secret) => value == null ? null : JSON.stringify(scrub(value, secret));
const decode = value => value == null ? null : JSON.parse(value);

export function createTraceStore(db, { onError = () => {} } = {}) {
  const incomplete = new Set();
  let ready = false;

  function report(operation, error) {
    try {
      onError(operation, error);
    } catch {
      // Diagnostic callbacks cannot fail the reading request.
    }
  }

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_trace_runs (
        id TEXT PRIMARY KEY, book_id TEXT NOT NULL, book_title TEXT NOT NULL, chapter TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', batch_id TEXT,
        status TEXT NOT NULL DEFAULT 'running', started_at INTEGER NOT NULL, ended_at INTEGER,
        reuse TEXT, source_trace_id TEXT, analysis_id TEXT,
        candidate_count INTEGER, note_count INTEGER, client_status TEXT,
        target_json TEXT, context_json TEXT, strategy_json TEXT, rule_version_json TEXT, model_json TEXT,
        candidates_json TEXT, incomplete INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS ai_trace_spans (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES ai_trace_runs(id),
        parent_id TEXT, name TEXT NOT NULL, status TEXT NOT NULL,
        started_at INTEGER NOT NULL, ended_at INTEGER, duration_ms REAL,
        input_json TEXT, output_json TEXT, error_json TEXT, metadata_json TEXT
      );
      CREATE INDEX IF NOT EXISTS ai_trace_recent ON ai_trace_runs(started_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS ai_trace_book ON ai_trace_runs(book_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS ai_trace_analysis ON ai_trace_runs(analysis_id) WHERE reuse IS NULL;
      CREATE INDEX IF NOT EXISTS ai_trace_span_run ON ai_trace_spans(run_id);
    `);
    const now = Date.now();
    db.prepare(`UPDATE ai_trace_spans SET status = 'interrupted', ended_at = ? WHERE status = 'running'`).run(now);
    db.prepare(`UPDATE ai_trace_runs SET status = 'interrupted', ended_at = ?, incomplete = 1 WHERE status = 'running'`).run(now);
    ready = true;
  } catch (error) {
    report('initialize', error);
  }

  function markIncomplete(id) {
    if (!id) return;
    try {
      db.prepare('UPDATE ai_trace_runs SET incomplete = 1 WHERE id = ?').run(id);
      incomplete.delete(id);
    } catch {
      incomplete.add(id);
      if (incomplete.size > 1024) incomplete.delete(incomplete.values().next().value);
    }
  }

  function write(operation, id, fn) {
    if (!ready) return false;
    try {
      fn();
      if (incomplete.has(id)) markIncomplete(id);
      return true;
    } catch (error) {
      markIncomplete(id);
      report(operation, error);
      return false;
    }
  }

  function start(fields) {
    const secret = fields.secret || '';
    const requestedId = fields.id || newId();
    function valuesFor(input) {
      return Object.entries(runColumns).flatMap(([field, column]) => {
        if (!Object.hasOwn(input, field)) return [];
        const value = input[field];
        if (column.endsWith('_json')) return [[column, encode(value, secret)]];
        return [[column, redactedRunText.has(field) ? scrub(value ?? null, secret) : value ?? null]];
      });
    }
    const inserted = write('start', null, () => {
      const entries = [['id', requestedId], ['started_at', Date.now()], ...valuesFor(fields)];
      db.prepare(`INSERT INTO ai_trace_runs (${entries.map(([column]) => column).join(', ')})
        VALUES (${entries.map(() => '?').join(', ')})`).run(...entries.map(([, value]) => value));
    });
    const id = inserted ? requestedId : null;

    function update(operation, fields, ending = false) {
      if (!id) return;
      write(operation, id, () => {
        const entries = valuesFor(fields);
        if (ending) entries.push(['ended_at', Date.now()]);
        if (!entries.length) return;
        db.prepare(`UPDATE ai_trace_runs SET ${entries.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`)
          .run(...entries.map(([, value]) => value), id);
      });
    }

    return {
      id,
      patch(fields) { update('patch', fields); },
      finish(fields = {}) { update('finish', fields, true); },
      candidates(candidates) {
        if (!id) return;
        write('candidates', id, () => {
          db.prepare('UPDATE ai_trace_runs SET candidates_json = ?, candidate_count = ? WHERE id = ?')
            .run(encode(candidates, secret), candidates.length, id);
        });
      },
      span(name, { parentId = null, input, metadata, startedAt = Date.now() } = {}) {
        const spanId = newId();
        const saved = id && write('start_span', id, () => {
          db.prepare(`INSERT INTO ai_trace_spans
            (id, run_id, parent_id, name, status, started_at, input_json, metadata_json)
            VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`)
            .run(spanId, id, parentId, name, startedAt, encode(input, secret), encode(metadata, secret));
        });
        return {
          id: saved ? spanId : null,
          end({ status = 'ready', output, error, metadata: endMetadata, durationMs, endedAt = Date.now() } = {}) {
            if (!saved) return;
            write('end_span', id, () => {
              const combined = endMetadata === undefined ? metadata : { ...metadata, ...endMetadata };
              db.prepare(`UPDATE ai_trace_spans SET status = ?, ended_at = ?, duration_ms = ?,
                output_json = ?, error_json = ?, metadata_json = ? WHERE id = ?`)
                .run(status, endedAt, durationMs ?? Math.max(0, endedAt - startedAt),
                  encode(output, secret), encode(error, secret), encode(combined, secret), spanId);
            });
          },
        };
      },
    };
  }

  function list(params) {
    const conditions = [];
    const args = [];
    const bookId = params.get('bookId');
    if (bookId) { conditions.push('book_id = ?'); args.push(bookId); }
    const status = params.get('status');
    if (runStatuses.has(status)) { conditions.push('status = ?'); args.push(status); }
    for (const [key, comparison] of [['from', '>='], ['to', '<=']]) {
      const value = params.get(key);
      if (value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) {
        conditions.push(`started_at ${comparison} ?`);
        args.push(Number(value));
      }
    }
    const cache = params.get('cache');
    if (cache === 'hit') conditions.push("reuse = 'cache'");
    if (cache === 'miss') conditions.push("reuse IS NOT 'cache'");
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS total FROM ai_trace_runs${where}`).get(...args).total;
    const requestedPage = Number(params.get('page'));
    const page = Number.isSafeInteger(requestedPage)
      ? Math.max(1, Math.min(requestedPage, Math.ceil(total / pageSize))) : 1;
    const runs = db.prepare(`SELECT ${runSummary} FROM ai_trace_runs${where}
      ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
    const books = db.prepare(`SELECT book_id AS id, MAX(book_title) AS title FROM ai_trace_runs
      GROUP BY book_id ORDER BY title, id`).all();
    return { runs, books, page, total, pageSize };
  }

  function detail(id) {
    const row = db.prepare(`SELECT ${runSummary}, source_trace_id AS sourceTraceId, analysis_id AS analysisId,
      client_status AS clientStatus, batch_id AS batchId, incomplete, target_json, context_json,
      strategy_json, rule_version_json, model_json, candidates_json FROM ai_trace_runs WHERE id = ?`).get(id);
    if (!row) return null;
    const { target_json, context_json, strategy_json, rule_version_json, model_json, candidates_json, ...run } = row;
    return {
      ...run, incomplete: Boolean(run.incomplete) || incomplete.has(id),
      target: decode(target_json), context: decode(context_json), strategy: decode(strategy_json),
      ruleVersion: decode(rule_version_json), model: decode(model_json), candidates: decode(candidates_json) ?? [],
      spans: db.prepare(`SELECT ${spanSummary} FROM ai_trace_spans WHERE run_id = ? ORDER BY rowid`).all(id),
      calls: callRelations(db.prepare(`SELECT s.id, ${callRole} AS role,
        json_extract(s.metadata_json, '$.upstreamIds') AS upstream
        ${callTables} WHERE s.run_id = ? AND (${callCondition}) ORDER BY s.rowid`).all(id)),
    };
  }

  function listCalls(params) {
    const conditions = [`(${callCondition})`];
    const args = [];
    const bookId = params.get('bookId');
    if (bookId) { conditions.push('r.book_id = ?'); args.push(bookId); }
    const status = params.get('status');
    if (runStatuses.has(status)) { conditions.push('s.status = ?'); args.push(status); }
    const strategy = params.get('strategy');
    if (['page-sentence-coverage', 'forward-reading-window', 'spoiler-safe-sentence', 'visible-paragraph'].includes(strategy)) {
      conditions.push("json_extract(r.strategy_json, '$.name') = ?");
      args.push(strategy);
    }
    for (const [key, comparison] of [['from', '>='], ['to', '<=']]) {
      const value = Number(params.get(key));
      if (value > 0 && Number.isSafeInteger(value)) {
        conditions.push(`s.started_at ${comparison} ?`);
        args.push(value);
      }
    }
    const where = ' WHERE ' + conditions.join(' AND ');
    const { total } = db.prepare(`SELECT COUNT(*) AS total ${callTables}${where}`).get(...args);
    const tree = params.get('tree') === '1';
    const groupTotal = tree
      ? db.prepare(`SELECT COUNT(DISTINCT s.run_id) AS count ${callTables}${where}`).get(...args).count
      : total;
    const requested = Number(params.get('page'));
    const page = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, Math.ceil(groupTotal / pageSize))) : 1;
    const limit = [pageSize, (page - 1) * pageSize];
    let runs;
    if (tree) {
      // Keep all calls for a matching run together, including related calls that do not match the filter.
      const groups = db.prepare(`SELECT s.run_id AS id ${callTables}${where}
        GROUP BY s.run_id ORDER BY MAX(s.started_at) DESC, s.run_id DESC LIMIT ? OFFSET ?`).all(...args, ...limit);
      const groupCalls = db.prepare(`SELECT ${callSummary},
        json_extract(s.metadata_json, '$.upstreamIds') AS upstream
        ${callTables} WHERE s.run_id = ? AND (${callCondition}) ORDER BY s.rowid`);
      runs = groups.flatMap(({ id }) => callRelations(groupCalls.all(id).map(callListView)));
    } else {
      runs = db.prepare(`SELECT ${callSummary} ${callTables}${where}
        ORDER BY s.started_at DESC, s.rowid DESC LIMIT ? OFFSET ?`).all(...args, ...limit).map(callListView);
    }
    const books = db.prepare(`SELECT book_id AS id, MAX(book_title) AS title FROM ai_trace_runs
      GROUP BY book_id ORDER BY title, id`).all();
    return { runs, books, page, total, pageSize, ...(tree && { groupTotal }) };
  }

  function span(id, spanId) {
    const row = db.prepare(`SELECT ${spanSummary}, input_json, output_json, error_json, metadata_json
      FROM ai_trace_spans WHERE run_id = ? AND id = ?`).get(id, spanId);
    if (!row) return null;
    const { input_json, output_json, error_json, metadata_json, ...data } = row;
    return { ...data, input: decode(input_json), output: decode(output_json),
      error: decode(error_json), metadata: decode(metadata_json) };
  }

  function clientEvent(id, { status, durationMs }) {
    if (!clientStatuses.has(status)) return false;
    let changed = false;
    const saved = write('client_event', id, () => {
      db.exec('SAVEPOINT ai_trace_client_event');
      try {
        const result = db.prepare(`UPDATE ai_trace_runs SET client_status = ?
          WHERE id = ? AND client_status = 'awaiting' AND status NOT IN ('running', 'interrupted')`).run(status, id);
        changed = result.changes > 0;
        if (changed) {
          const now = Date.now();
          db.prepare(`INSERT INTO ai_trace_spans
            (id, run_id, name, status, started_at, ended_at, duration_ms, output_json, metadata_json)
            VALUES (?, ?, '阅读页应用', ?, ?, ?, ?, ?, ?)`)
            .run(newId(), id, status, now, now, durationMs ?? null, encode({ status }), encode({ clock: 'client' }));
        }
        db.exec('RELEASE ai_trace_client_event');
      } catch (error) {
        db.exec('ROLLBACK TO ai_trace_client_event; RELEASE ai_trace_client_event');
        throw error;
      }
    });
    return saved && changed;
  }

  function source(analysisId) {
    if (!ready || !analysisId) return null;
    try {
      return db.prepare(`SELECT id FROM ai_trace_runs WHERE analysis_id = ? AND reuse IS NULL
        AND status IN ('ready', 'insufficient') ORDER BY started_at DESC LIMIT 1`).get(analysisId)?.id ?? null;
    } catch (error) {
      report('source', error);
      return null;
    }
  }

  return { start, list, listCalls, detail, span, clientEvent, source };
}
