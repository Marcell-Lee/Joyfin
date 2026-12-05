import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

const decode = value => value == null ? null : JSON.parse(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const strategy = 'page-sentence-coverage';
const sorted = iterable => [...iterable].sort();

function readEvidence(path, bookId) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const runs = database.prepare(`SELECT id, status, context_json, strategy_json, target_json,
      rule_version_json, candidates_json, incomplete
      FROM ai_trace_runs WHERE book_id = ? AND kind = 'sentence-batch' ORDER BY rowid`).all(bookId);
    const spans = database.prepare(`SELECT id, parent_id AS parentId, name, status,
      input_json AS input, error_json AS error, metadata_json AS metadata
      FROM ai_trace_spans WHERE run_id = ? ORDER BY rowid`);
    const analyzed = database.prepare(`SELECT p.cfi, a.state, a.context_json, a.items_json
      FROM paragraph_analyses a JOIN reading_paragraphs p ON p.id = a.paragraph_id
      WHERE p.book_id = ? AND json_extract(a.context_json, '$.strategy.name') = ? ORDER BY a.rowid`)
      .all(bookId, strategy);
    const results = new Map(analyzed.map(row => [row.cfi, {
      state: row.state, notes: decode(row.items_json).length, context: decode(row.context_json),
    }]));
    return {
      results,
      runs: runs.map(row => ({
        id: row.id, status: row.status, incomplete: Boolean(row.incomplete),
        context: decode(row.context_json), strategy: decode(row.strategy_json), target: decode(row.target_json),
        ruleVersion: decode(row.rule_version_json), candidates: decode(row.candidates_json),
        spans: spans.all(row.id).map(span => ({
          ...span, input: decode(span.input), error: decode(span.error), metadata: decode(span.metadata),
        })),
      })),
    };
  } finally {
    database.close();
  }
}

function requestParts(input) {
  const { messages, input: responses, ...parameters } = input;
  const sequence = responses ?? messages;
  const system = sequence.find(message => message.role === 'system')?.content;
  const originalUser = sequence.find(message => message.role === 'user')?.content;
  const user = decode(originalUser);
  return { system, parameters, user };
}

function candidateBriefsAreLinked(call, run, ids) {
  const briefs = call.parts.user.candidates;
  const upstream = call.metadata?.upstreamIds;
  if (!Array.isArray(briefs) || !briefs.length || !Array.isArray(upstream) || !upstream.length ||
      !upstream.every(id => ids.has(id))) return false;
  return briefs.every(brief => {
    const candidate = run.candidates?.find(item => item.id === brief.candidateId);
    const assessment = candidate?.assessment;
    return assessment && candidate.sentenceId === brief.sentenceId &&
      digest(candidate.passage) === digest(brief.passage) &&
      digest(candidate.evidenceAnchorIds) === digest(brief.evidenceAnchorIds) &&
      brief.readerMayMisread === assessment.obstacle && brief.plainMeaning === assessment.bridge &&
      brief.contextEvidence === assessment.basis && brief.desiredGain === assessment.gain &&
      brief.exampleHint === (assessment.exampleHint || '');
  });
}

function explanationSourceMatches(identified, source) {
  if (!identified?.context.spoilerFree) return same(identified, source);
  if (!source.context.spoilerFree) return false;
  const sourceIds = new Set(source.target.anchors.map(anchor => anchor.sentenceId));
  if (sourceIds.size !== 1) return false;
  const anchors = identified.target.anchors.filter(anchor => sourceIds.has(anchor.sentenceId));
  const preceding = identified.context.precedingBySentence.filter(entry => sourceIds.has(entry.sentenceId));
  const sourcePreceding = source.context.precedingBySentence;
  const resolvedIds = new Set([...sourceIds, ...preceding.flatMap(entry => entry.anchors.map(anchor => anchor.sentenceId))]);
  const expectedNotes = identified.sourceNotes.map(note => ({
    text: note.text, sentenceIds: note.sentenceIds.filter(id => resolvedIds.has(id)),
  })).filter(note => note.sentenceIds.length);
  const canonicalAnchor = ({ sentenceId, quote }) => ({ sentenceId, quote });
  const canonicalPreceding = ({ sentenceId, anchors }) => ({ sentenceId, anchors: anchors.map(canonicalAnchor) });
  const noteContent = ({ text, sentenceIds }) => ({ text, sentenceIds });
  return anchors.length > 0 && source.target.text === anchors.map(anchor => anchor.quote).join('\n') &&
    same(anchors.map(canonicalAnchor), source.target.anchors.map(canonicalAnchor)) &&
    same(preceding.map(canonicalPreceding), sourcePreceding.map(canonicalPreceding)) &&
    same(expectedNotes.map(digest).sort(), source.sourceNotes.map(noteContent).map(digest).sort());
}

function summarize(evidence) {
  const attempted = new Set();
  const identify = new Map();
  const explain = new Map();
  const prompts = { identify: new Set(), explain: new Set() };
  const parameters = { identify: new Set(), explain: new Set() };
  const schemas = { identify: new Set(), explain: new Set() };
  const requestSettings = { identify: new Map(), explain: new Map() };
  const sourceCounts = {
    identify: { targetAnchors: 0, precedingAnchors: 0, sourceNotes: 0 },
    explain: { targetAnchors: 0, precedingAnchors: 0, sourceNotes: 0 },
  };
  const totals = { runs: evidence.runs.length, primaryRuns: 0, retriedRuns: 0,
    failedRuns: 0, incompleteRuns: 0, identify: 0, explain: 0, calls: 0, failedCalls: 0,
    jsonRepairs: 0, validatedCandidates: 0, kept: 0, discarded: 0, unresolvedCandidates: 0,
    explanationBriefs: 0, invalidBriefs: 0, invalidExplanationSources: 0, covered: 0, cachedNotes: 0, failures: {} };
  const traceIntegrity = new Set();
  const cacheContexts = new Map();
  for (const run of evidence.runs) {
    const ids = run.target?.sentenceIds ?? [];
    const primary = ids.some(id => !attempted.has(id));
    for (const id of ids) attempted.add(id);
    totals[primary ? 'primaryRuns' : 'retriedRuns']++;
    if (run.status === 'failed') totals.failedRuns++;
    if (run.incomplete || !['ready', 'failed'].includes(run.status)) totals.incompleteRuns++;
    traceIntegrity.add(digest([run.strategy, run.ruleVersion, run.context]));
    const byId = new Map(run.spans.map(span => [span.id, span]));
    const identificationRequests = new Map();
    for (const span of run.spans) {
      if (span.name !== '模型调用' || !span.input) continue;
      totals.calls++;
      if (span.status !== 'ready') {
        totals.failedCalls++;
        const reason = span.error?.reason ?? 'unknown';
        const cause = span.error?.providerStatus ? `${reason}:${span.error.providerStatus}` : reason;
        totals.failures[cause] = (totals.failures[cause] ?? 0) + 1;
      }
      const parent = byId.get(span.parentId);
      const repair = parent?.name === '修复 JSON 输出';
      if (repair) totals.jsonRepairs++;
      const phase = repair ? byId.get(parent.parentId)?.name : parent?.name;
      const kind = phase === '识别候选' ? 'identify' : phase === '生成解释' ? 'explain' : null;
      if (!kind) continue;
      totals[kind]++;
      const parts = requestParts(span.input);
      prompts[kind].add(digest(parts.system));
      parameters[kind].add(digest(parts.parameters));
      schemas[kind].add(span.metadata?.schema ?? '未标注');
      const { model, reasoning, temperature, max_output_tokens: responsesLimit, max_tokens: chatLimit } = parts.parameters;
      const settings = { model, provider: span.metadata?.provider, protocol: span.metadata?.protocol,
        temperature, outputLimit: responsesLimit ?? chatLimit, reasoningEffort: reasoning?.effort };
      requestSettings[kind].set(digest(settings), settings);
      if (!repair) {
        sourceCounts[kind].targetAnchors += parts.user.target.anchors.length;
        sourceCounts[kind].precedingAnchors += (parts.user.context.precedingBySentence ?? [])
          .reduce((sum, entry) => sum + entry.anchors.length, 0);
        sourceCounts[kind].sourceNotes += parts.user.sourceNotes.length;
      }
      if (kind === 'identify') identificationRequests.set(span.id, parts.user);
      if (kind === 'identify' && !repair && primary) identify.set(digest(ids), digest(span.input));
      if (kind === 'explain' && !repair) {
        totals.explanationBriefs += parts.user.candidates?.length ?? 0;
        if (!candidateBriefsAreLinked({ ...span, parts }, run, identificationRequests)) totals.invalidBriefs++;
        const { candidates, ...source } = parts.user;
        if (!span.metadata?.upstreamIds?.some(id => explanationSourceMatches(identificationRequests.get(id), source))) {
          totals.invalidExplanationSources++;
        }
        const sourceIds = source.target.anchors.map(anchor => anchor.sentenceId);
        explain.set(digest(sourceIds), digest(source));
      }
    }
    for (const candidate of run.candidates ?? []) {
      totals.validatedCandidates++;
      const state = candidate.decision?.status;
      if (state === 'kept' || state === 'discarded') totals[state]++;
      else if (run.status === 'ready') totals.unresolvedCandidates++;
    }
  }
  for (const id of attempted) {
    const result = evidence.results.get(id);
    if (!result) continue;
    totals.covered++;
    totals.cachedNotes += result.notes;
    cacheContexts.set(id, digest([result.state, result.context]));
  }
  return { attempted, identify, explain, prompts, parameters, schemas, requestSettings, sourceCounts,
    traceIntegrity, cacheContexts, totals };
}

function same(left, right) {
  return digest(left) === digest(right);
}

function equalSets(left, right) {
  return same(sorted(left), sorted(right));
}

function pageTargets(manifest) {
  return manifest?.pages?.map(page => ({ number: page.number, location: page.location, chapter: page.chapter,
    request: page.request ? { spoilerFree: page.request.spoilerFree, targets: page.request.targets } : null }));
}

function displayStage(left, right, stage) {
  return {
    systemPromptSha256: { browser: sorted(left.prompts[stage]), background: sorted(right.prompts[stage]) },
    parameterSha256: { browser: sorted(left.parameters[stage]), background: sorted(right.parameters[stage]) },
    schemas: { browser: sorted(left.schemas[stage]), background: sorted(right.schemas[stage]) },
    settings: { browser: [...left.requestSettings[stage].values()], background: [...right.requestSettings[stage].values()] },
    sourceCounts: { browser: left.sourceCounts[stage], background: right.sourceCounts[stage] },
  };
}

export function comparePrecomputeTraces({ browserDatabase, backgroundDatabase, bookId, pages, browserPages, backgroundPages }) {
  const browser = summarize(readEvidence(browserDatabase, bookId));
  const background = summarize(readEvidence(backgroundDatabase, bookId));
  const identifyGroups = [...browser.identify.keys()].filter(group => background.identify.has(group));
  const explanationGroups = [...browser.explain.keys()].filter(group => background.explain.has(group));
  const compareStage = stage => ['prompts', 'parameters', 'schemas'].every(key =>
    browser[key][stage].size > 0 && equalSets(browser[key][stage], background[key][stage]));
  const expected = pages?.pages?.map(page => ({ number: page.number, targets: page.request?.targets ?? [] }));
  const expectedWritable = expected && new Set(expected.flatMap(page => page.targets.filter(target => !target.readOnly).map(target => target.id)));
  const checkManifest = browserPages || backgroundPages ? Boolean(browserPages && backgroundPages &&
    same(pageTargets(browserPages), pageTargets(backgroundPages))) : null;
  const checks = {
    sameCapturedPages: checkManifest,
    sameIdentificationRanges: identifyGroups.length > 0 && equalSets(browser.identify.keys(), background.identify.keys()),
    sameFullIdentificationRequests: identifyGroups.length > 0 && identifyGroups.every(group =>
      browser.identify.get(group) === background.identify.get(group)),
    sameIdentificationPromptsAndParameters: compareStage('identify'),
    sameExplanationPromptsAndParameters: compareStage('explain'),
    sameCommonExplanationSources: explanationGroups.length ? explanationGroups.every(group =>
      browser.explain.get(group) === background.explain.get(group)) : null,
    allExplanationSourcesScopedToIdentification: [browser, background].every(route =>
      route.explain.size > 0 && route.totals.invalidExplanationSources === 0),
    explanationBriefsFromIdentification: [browser, background].every(route =>
      route.totals.explanationBriefs > 0 && route.totals.invalidBriefs === 0),
    sameStrategyRulesAndContext: browser.traceIntegrity.size > 0 && equalSets(browser.traceIntegrity, background.traceIntegrity),
    sameCacheProfileAndContext: browser.cacheContexts.size > 0 &&
      equalSets(browser.cacheContexts.keys(), background.cacheContexts.keys()) &&
      [...browser.cacheContexts].every(([id, value]) => background.cacheContexts.get(id) === value),
    completeValidatedCache: [browser, background].every(route => route.totals.incompleteRuns === 0 &&
      route.totals.unresolvedCandidates === 0 && route.totals.covered === route.attempted.size),
    capturedWritableTargetsProcessed: expectedWritable ? [browser, background].every(route =>
      equalSets(expectedWritable, route.attempted)) : null,
  };
  return {
    passed: Object.values(checks).every(value => value !== false), checks,
    pages: expected?.map(page => ({ number: page.number, targets: page.targets.length,
      writable: page.targets.filter(target => !target.readOnly).length })),
    identification: { commonGroups: identifyGroups.length, browserGroups: browser.identify.size,
      backgroundGroups: background.identify.size, ...displayStage(browser, background, 'identify') },
    explanation: { commonGroups: explanationGroups.length, browserGroups: browser.explain.size,
      backgroundGroups: background.explain.size, ...displayStage(browser, background, 'explain') },
    browser: browser.totals, background: background.totals,
  };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    browser: { type: 'string' }, background: { type: 'string' }, book: { type: 'string' },
    pages: { type: 'string' }, 'browser-pages': { type: 'string' }, 'background-pages': { type: 'string' }, out: { type: 'string' },
  } });
  if (!values.browser || !values.background || !values.book) {
    throw new Error('用法：node scripts/compare-precompute-traces.mjs --browser <SQLite> --background <SQLite> --book <ID> [--pages <清单>] [--out <报告>]');
  }
  const [pages, browserPages, backgroundPages] = await Promise.all([values.pages, values['browser-pages'], values['background-pages']]
    .map(async path => path && decode(await readFile(path, 'utf8'))));
  const report = comparePrecomputeTraces({
    browserDatabase: values.browser, backgroundDatabase: values.background, bookId: values.book,
    pages, browserPages, backgroundPages,
  });
  const content = JSON.stringify(report, null, 2) + '\n';
  if (values.out) await writeFile(values.out, content, { mode: 0o600 });
  else process.stdout.write(content);
  if (!report.passed) process.exitCode = 1;
}
