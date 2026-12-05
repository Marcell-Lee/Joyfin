import './build-refresh.js';
import { createValueBlock, parseJsonContent } from './json-view.js';

const $ = id => document.getElementById(id);
const base = '/api/ai-traces';
const labels = {
  running: '分析中', ready: '已完成', insufficient: '上下文不足', failed: '失败',
  idle: '未触发生成', unconfigured: '模型未配置', interrupted: '已中断', ok: '成功',
  success: '成功', skipped: '已跳过', error: '失败', kept: '保留', keep: '保留',
  discarded: '舍弃', discard: '舍弃', dropped: '舍弃', rejected: '舍弃',
  pending: '待处理', applied: '已应用', stale: '翻页后未应用', missing: '客户端未回报',
  awaiting: '等待阅读页回报',
  not_reported: '客户端未回报', not_applied: '未应用', unknown: '未知',
};
const sourceLabels = { model: '模型决策', program: '程序判定', rule: '程序判定', system: '程序判定' };
const reuseLabels = { cache: '缓存命中', concurrent: '并发复用' };
const callLabels = { identify: '识别候选', explain: '生成解释', background: '生成书籍背景', model: '模型调用' };
const dateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
const smallScreen = matchMedia('(max-width: 800px)');
const clientReportWindow = 15_000;

let runId = null;
let run;
let selectedSpanId;
let node;
let openedFrom;
let page = 1;
let filters = new URLSearchParams();
let list;
let pollTimer;
let listVersion = 0;
let detailVersion = 0;
let nodeVersion = 0;
let retryRequest;
let view = 'flow';
let adminView = 'calls';
let feedbackVersion = 0;
let readerFailuresVersion = 0;
const collapsed = new Set();
const callExpansion = new Map();

function el(tag, content, className) {
  const element = document.createElement(tag);
  if (content != null) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function label(status) {
  return Object.hasOwn(labels, status) ? labels[status] : status || '未知';
}

function pill(status, text = label(status)) {
  const item = el('span', text, 'status-pill');
  item.dataset.status = status || 'unknown';
  return item;
}

function formatDate(value) {
  const date = new Date(value);
  return value != null && Number.isFinite(date.getTime()) ? dateFormatter.format(date) : '—';
}

function duration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60_000) return (ms / 1000).toFixed(2) + ' s';
  return Math.floor(ms / 60_000) + ' 分 ' + Math.floor(ms / 1000 % 60) + ' 秒';
}

function runDuration(item) {
  if (!Number.isFinite(item.startedAt)) return '—';
  const end = item.endedAt ?? (item.status === 'running' ? Date.now() : null);
  return end == null ? '—' : duration(Math.max(0, end - item.startedAt));
}

function origin(item) {
  return [item.bookTitle || item.bookId, item.chapter].filter(Boolean).join(' / ');
}

function traceUrl(id, spanId) {
  return '/admin/ai?' + new URLSearchParams({ run: id, ...(spanId && { call: spanId }) });
}

async function get(url) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) throw new Error('这条分析记录或执行步骤已找不到。');
  if (!response.ok) throw new Error('服务暂时无法加载追踪数据。');
  return response.json();
}

function showError(message, retry) {
  $('error-message').textContent = message;
  $('request-error').hidden = false;
  retryRequest = retry;
  $('retry-request').hidden = !retry;
}

function clearError() {
  $('request-error').hidden = true;
  retryRequest = null;
}

function readFilters() {
  const values = new FormData($('filters'));
  const query = new URLSearchParams();
  for (const name of ['bookId', 'status', 'strategy']) {
    const value = values.get(name);
    if (value) query.set(name, value);
  }
  for (const [name, suffix] of [['from', 'T00:00:00.000'], ['to', 'T23:59:59.999']]) {
    const value = values.get(name);
    if (value) query.set(name, String(new Date(value + suffix).getTime()));
  }
  return query;
}

async function loadList() {
  clearTimeout(pollTimer);
  const version = ++listVersion;
  const query = new URLSearchParams(filters);
  query.set('page', String(page));
  query.set('tree', '1');
  try {
    const result = await get('/api/ai-calls?' + query);
    if (version !== listVersion || runId) return;
    list = result;
    clearError();
    renderList();
    schedulePoll();
  } catch (error) {
    if (version !== listVersion || runId) return;
    if (!list) $('list-status').textContent = '分析记录暂不可用。';
    showError(error.message || '加载分析记录失败。', loadList);
  }
}

function visibleCallRows(items) {
  const children = new Map();
  for (const item of items) {
    const parents = item.upstreamIds.length ? item.upstreamIds : [null];
    for (const parent of parents) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(item);
    }
  }
  const revealMatches = ['status', 'from', 'to'].some(name => filters.has(name));
  function branch(parent, path) {
    return (children.get(parent) ?? []).flatMap(item => {
      if (path.includes(item.id)) return [];
      const nextPath = [...path, item.id];
      const key = nextPath.join('/');
      const hasChildren = children.has(item.id);
      const expanded = callExpansion.get(key) ?? revealMatches;
      return [{ item, level: path.length, key, hasChildren, expanded },
        ...(hasChildren && expanded ? branch(item.id, nextPath) : [])];
    });
  }
  return branch(null, []);
}

function renderList() {
  const selectedBook = $('book-filter').value;
  const options = list.books.map(book => {
    const option = el('option', book.title);
    option.value = book.id;
    return option;
  });
  $('book-filter').replaceChildren(el('option', '全部书籍'), ...options);
  $('book-filter').firstElementChild.value = '';
  $('book-filter').value = list.books.some(book => book.id === selectedBook) ? selectedBook : '';
  const focusedHref = $('run-rows').contains(document.activeElement) ? document.activeElement.href : null;
  const focusedToggle = document.activeElement.dataset.callToggle;
  const links = [];
  const toggles = new Map();
  const rows = visibleCallRows(list.runs);
  $('run-rows').replaceChildren(...rows.map(({ item, level, key, hasChildren, expanded }) => {
    const row = el('tr');
    const identity = el('div', null, 'run-identity');
    const id = item.runId;
    const spanId = item.id;
    const link = el('a', callLabels[item.role]);
    link.href = traceUrl(id, spanId);
    links.push(link);
    link.onclick = event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openedFrom = link.getAttribute('href');
      history.pushState(null, '', link.href);
      void navigate(id, true, spanId);
    };
    identity.append(link, el('span', origin(item), 'origin'));
    if (item.summary) identity.append(el('span', item.summary, 'origin'));
    const firstCell = row.insertCell();
    const treeCell = el('div', null, 'call-tree-cell');
    treeCell.style.setProperty('--call-level', level);
    const toggle = el(hasChildren ? 'button' : 'span', hasChildren ? '▾' : '', 'call-toggle');
    if (hasChildren) {
      toggle.type = 'button';
      toggle.dataset.callToggle = key;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-label', (expanded ? '折叠' : '展开') + callLabels[item.role] + '的子调用');
      toggle.onclick = () => {
        callExpansion.set(key, !expanded);
        renderList();
      };
      toggles.set(key, toggle);
    }
    treeCell.append(toggle, identity);
    firstCell.append(treeCell);
    row.onclick = event => {
      if (event.target.closest('a, button') || window.getSelection()?.toString()) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      link.click();
    };
    const badges = el('div', null, 'status-stack');
    badges.append(pill(item.status));
    if (item.strategy && item.strategy !== 'forward-reading-window') {
      const strategy = item.strategy === 'page-sentence-coverage' ? '当前页句级' :
        item.strategy === 'spoiler-safe-sentence' ? '旧版逐句' : '旧版段落';
      badges.append(el('span', strategy, 'reuse-pill'));
    }
    if (item.status === 'ready' && item.runStatus === 'failed') {
      badges.append(el('span', '片段处理失败', 'reuse-pill'));
    }
    if (reuseLabels[item.reuse]) badges.append(el('span', reuseLabels[item.reuse], 'reuse-pill'));
    row.insertCell().append(badges);
    for (const [name, value] of [
      ['开始', formatDate(item.startedAt)], ['耗时', Number.isFinite(item.durationMs) ? duration(item.durationMs) : runDuration(item)],
      ['模型', item.model ?? '—'], ['总 Token', item.totalTokens ?? '未知'],
    ]) {
      const cell = row.insertCell();
      cell.dataset.label = name;
      cell.className = 'numeric';
      cell.textContent = value;
    }
    return row;
  }));
  if (focusedHref) links.find(link => link.href === focusedHref)?.focus({ preventScroll: true });
  if (focusedToggle) toggles.get(focusedToggle)?.focus({ preventScroll: true });
  const pageCount = Math.max(1, Math.ceil((list.groupTotal ?? list.total) / list.pageSize));
  page = list.page;
  $('runs-count').textContent = list.total + ' 条' + (filters.size && list.total ? '匹配 · 保留同组调用' : '');
  $('list-status').hidden = list.runs.length > 0;
  $('list-status').textContent = filters.size
    ? '没有符合筛选条件的记录。'
    : '还没有模型调用。打开书籍触发新分析后，调用会出现在这里。';
  $('runs-table').hidden = !list.runs.length;
  $('pagination').hidden = pageCount < 2;
  $('page-number').textContent = '第 ' + page + ' / ' + pageCount + ' 页';
  $('previous-page').disabled = page <= 1;
  $('next-page').disabled = page >= pageCount;
}

function metric(name, value) {
  const pair = el('div');
  pair.append(el('dt', name), el('dd', value ?? '—'));
  return pair;
}

function textBlock(title, value) {
  return createValueBlock(title, value);
}

function contextSection(title, content) {
  const section = el('section', null, 'context-section');
  section.append(el('h3', title), el('p', content));
  return section;
}

function showRunSummary() {
  const target = run.target;
  const targetText = typeof target === 'string' ? target : target?.text;
  $('run-title').textContent = run.kind === 'background' ? '书籍背景生成' : '片段分析';
  $('run-location').textContent = origin(run);
  $('run-status').textContent = label(run.status);
  $('run-status').dataset.status = run.status;
  $('target-title').textContent = run.kind === 'background' ? '背景任务' : '目标片段';
  const bookText = run.kind === 'background' && [target?.title, target?.author].filter(Boolean).join(' / ');
  $('target-text').textContent = targetText || bookText || run.summary || '未记录目标文本';
  $('target-text').tabIndex = 0;
  const position = target?.cfi || target?.location;
  $('target-location').textContent = position || '';
  $('target-location').hidden = !position;
  $('run-metrics').replaceChildren(
    metric('开始时间', formatDate(run.startedAt)),
    metric('服务端耗时', runDuration(run)),
    metric('模型', typeof run.model === 'string' ? run.model : run.model?.name),
    metric('分析规则', run.ruleVersion),
    metric('总 Token', run.totalTokens ?? '未知'),
    metric('取文策略', typeof run.strategy === 'object' && run.strategy
      ? [run.strategy.name || run.strategy.id, run.strategy.version].filter(part => part != null).join(' / ')
      : run.strategy),
    ...(run.kind === 'background' ? [] : [metric('阅读页', label(
      run.clientStatus === 'awaiting' && !awaitingClientReport(run) ? 'not_reported' : run.clientStatus || 'not_reported',
    ))]),
    metric('运行 ID', run.id),
  );

  const message = [];
  if (run.incomplete) message.push('这次运行的追踪记录不完整。');
  if (run.reuse) message.push(reuseLabels[run.reuse] || run.reuse);
  if (run.reuse && !run.sourceTraceId) message.push('原执行过程没有追踪记录。');
  const notice = $('trace-notice');
  notice.hidden = !message.length && !run.sourceTraceId;
  notice.replaceChildren();
  if (message.length) notice.append(el('span', message.join(' ')));
  if (run.sourceTraceId) {
    const source = el('a', '查看原执行记录');
    source.href = traceUrl(run.sourceTraceId);
    notice.append(source);
  }
  const context = run.context;
  const sections = [];
  if (context && typeof context === 'object') {
    const preceding = context.preceding ?? context.anchors;
    const precedingText = Array.isArray(preceding) ? preceding.map(item => item.quote ?? item.text ?? item).join('\n') : preceding;
    if (precedingText) sections.push(contextSection('片段前文 · 本书原文', precedingText));
    const background = typeof context.background === 'string' ? context.background : context.background?.text;
    if (background) sections.push(contextSection('书籍背景 · ' + (context.background?.used === false ? '未使用' : '已纳入上下文'), background));
    if (context.backgroundTraceId) {
      const link = el('a', '查看书籍背景生成记录');
      link.href = traceUrl(context.backgroundTraceId);
      sections.push(link);
    }
    const { preceding: _preceding, anchors: _anchors, background: _background, backgroundTraceId: _trace, ...other } = context;
    if (Object.keys(other).length) sections.push(textBlock('上下文信息', other));
  } else if (context) {
    sections.push(contextSection('上下文', context));
  }
  $('context-label').textContent = sections.length ? '' : '本次没有记录';
  $('context-body').replaceChildren(...(sections.length ? sections : [el('p', '本次没有可显示的上下文。')]));
}

function renderSpans() {
  const tree = $('span-tree');
  const spans = run.spans || [];
  const active = document.activeElement;
  const focusSelector = tree.contains(active) && active.dataset.spanAction
    ? [active.dataset.spanId, active.dataset.spanAction] : null;
  if (!spans.length) {
    tree.replaceChildren(el('p', '暂无步骤记录。', 'empty'));
    return;
  }
  const ids = new Set(spans.map(span => span.id));
  const children = new Map();
  for (const span of spans) {
    const parent = ids.has(span.parentId) ? span.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(span);
  }
  const start = run.startedAt;
  const total = Math.max(1, (run.endedAt ?? Date.now()) - start);
  const controls = new Map();

  function branch(parent, visited) {
    const group = el('ul');
    for (const span of children.get(parent) || []) {
      if (visited.has(span.id)) continue;
      visited.add(span.id);
      const item = el('li');
      const row = el('div', null, 'span-row');
      const hasChildren = children.has(span.id);
      const isCollapsed = collapsed.has(span.id);
      const expand = el(hasChildren ? 'button' : 'span', hasChildren ? '▾' : '', 'span-toggle');
      if (hasChildren) {
        expand.type = 'button';
        expand.dataset.spanId = span.id;
        expand.dataset.spanAction = 'toggle';
        expand.setAttribute('aria-label', (isCollapsed ? '展开' : '折叠') + span.name);
        expand.setAttribute('aria-expanded', String(!isCollapsed));
        expand.onclick = () => {
          if (isCollapsed) collapsed.delete(span.id);
          else collapsed.add(span.id);
          renderSpans();
        };
        controls.set(span.id + '/toggle', expand);
      }
      const button = el('button', null, 'span-select');
      button.type = 'button';
      button.dataset.spanId = span.id;
      button.dataset.spanAction = 'select';
      button.setAttribute('aria-current', String(span.id === selectedSpanId));
      const dot = pill(span.status, '');
      dot.setAttribute('aria-hidden', 'true');
      button.append(dot, el('span', span.name));
      button.setAttribute('aria-label', span.name + '，' + label(span.status));
      button.onclick = () => void selectSpan(span.id, true);
      controls.set(span.id + '/select', button);
      const track = el('span', null, 'span-track');
      const bar = el('span', null, 'span-bar');
      bar.dataset.status = span.status;
      const elapsed = Number.isFinite(span.durationMs) ? span.durationMs
        : Math.max(0, (span.endedAt ?? Date.now()) - span.startedAt);
      const offset = Math.max(0, span.startedAt - start);
      const left = Math.min(99, offset / total * 100);
      const width = Math.min(100 - left, elapsed / total * 100);
      bar.style.left = left + '%';
      bar.style.width = width + '%';
      track.title = '开始后 ' + duration(offset);
      track.append(bar);
      row.append(expand, button, track, el('span', duration(elapsed), 'span-duration'));
      item.append(row);
      if (hasChildren && !isCollapsed) item.append(branch(span.id, visited));
      group.append(item);
    }
    return group;
  }
  tree.replaceChildren(branch(null, new Set()));
  if (focusSelector) controls.get(focusSelector.join('/'))?.focus({ preventScroll: true });
}

function renderCandidates() {
  const values = run.candidates || [];
  const opened = new Set([...$('candidate-list').querySelectorAll('details[open]')].map(details => details.dataset.id));
  $('candidate-tab-count').textContent = '(' + values.length + ')';
  $('candidates-count').textContent = values.length + ' 个候选';
  if (!values.length) {
    const text = run.status === 'running' ? '候选识别尚未完成。' : '本次没有记录候选。';
    $('candidate-list').replaceChildren(el('p', text, 'empty'));
    return;
  }
  const contextAnchors = run.context?.preceding || run.context?.anchors;
  const anchors = [
    ...(Array.isArray(run.target?.anchors) ? run.target.anchors : []),
    ...(Array.isArray(contextAnchors) ? contextAnchors : []),
  ];
  const quotes = new Map(anchors.map(anchor => [anchor.id, anchor.quote ?? anchor.text]));
  const evidence = ids => Array.isArray(ids) ? ids.map(id => quotes.get(id) || '#' + id).join('\n') : ids;
  $('candidate-list').replaceChildren(...values.map(candidate => {
    const item = el('details', null, 'candidate');
    item.dataset.id = candidate.id;
    item.open = opened.has(String(candidate.id));
    const decisions = Array.isArray(candidate.decisions) && candidate.decisions.length
      ? candidate.decisions : candidate.decision ? [candidate.decision] : [];
    const final = decisions.at(-1);
    const title = candidate.passage?.quote || evidence(candidate.primaryAnchorIds);
    const heading = el('summary', title?.slice(0, 120) || '候选 ' + candidate.id);
    heading.append(pill(final?.status || 'pending'));
    const rows = el('dl', null, 'candidate-data');
    const entries = [
      ['候选 ID', candidate.id],
      ['补充位置', title],
      ['命中规则', candidate.ruleId],
      ['类型', candidate.types?.join('、')],
      ['理解障碍', candidate.assessment?.obstacle],
      ['原文依据', candidate.assessment?.basis],
      ['证据位置', evidence(candidate.evidenceAnchorIds)],
      ['预期收获', candidate.assessment?.gain],
    ];
    for (const decision of decisions) {
      const name = Object.hasOwn(sourceLabels, decision.source) ? sourceLabels[decision.source] : decision.source || '处理决定';
      const decisionText = [label(decision.status), decision.reason].filter(Boolean).join(' · ');
      entries.push([name, decisionText]);
      if (decision.explanation) entries.push(['解释', decision.explanation]);
    }
    if (candidate.explanation && !decisions.some(decision => decision.explanation)) entries.push(['解释', candidate.explanation]);
    for (const [name, value] of entries) {
      if (value != null && value !== '') rows.append(el('dt', name), el('dd', value));
    }
    item.append(heading, rows);
    return item;
  }));
}

function updateView() {
  $('flow-view').hidden = !run || view !== 'flow';
  $('candidates-view').hidden = !run || view !== 'candidates';
  $('show-flow').setAttribute('aria-pressed', String(view === 'flow'));
  $('show-candidates').setAttribute('aria-pressed', String(view === 'candidates'));
}

function renderNode() {
  const span = run?.spans?.find(item => item.id === selectedSpanId);
  $('node-title').textContent = span?.name || '步骤详情';
  $('node-status').textContent = span ? label(span.status) : '';
  if (!node) {
    $('node-content').replaceChildren(el('p', span ? '正在加载步骤详情…' : '选择一个步骤查看输入、输出和错误。', 'empty'));
    return;
  }
  const blocks = [];
  const call = run.calls?.find(item => item.id === node.id);
  if (call) {
    const metrics = el('dl', null, 'run-metrics');
    metrics.append(metric('开始时间', formatDate(node.startedAt)), metric('耗时', duration(node.durationMs)),
      metric('模型', node.input?.model ?? run.model ?? '未知'));
    blocks.push(metrics);
    for (const [title, linked] of [
      ['上游调用', run.calls.filter(item => call.upstreamIds.includes(item.id))],
      ['下游调用', run.calls.filter(item => item.upstreamIds.includes(call.id))],
    ]) {
      if (!linked.length && !(title === '上游调用' && call.role === 'explain')) continue;
      const group = el('section', null, 'node-block');
      group.append(el('h3', title));
      if (!linked.length) group.append(el('p', '没有可核对的上游记录。'));
      for (const item of linked) {
        const link = el('a', callLabels[item.role]);
        link.href = traceUrl(runId, item.id);
        link.onclick = event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          history.pushState(null, '', link.href);
          void selectSpan(item.id, true);
        };
        const line = el('p');
        line.append(link, document.createTextNode(' · ' + formatDate(run.spans.find(span => span.id === item.id)?.startedAt)));
        group.append(line);
      }
      blocks.push(group);
    }
  }
  const input = node.input;
  const messages = input?.messages || (Array.isArray(input) ? input : null);
  if (messages?.length && messages.every(message => typeof message?.role === 'string')) {
    const group = el('section', null, 'node-block');
    group.append(el('h3', '模型提示词'));
    for (const message of messages) {
      const part = el('div', null, 'node-message');
      part.append(el('h4', message.role));
      const structured = parseJsonContent(message.content);
      if (structured) {
        part.append(createValueBlock('', message.content, { openDepth: 2 }));
      } else {
        const content = el('pre', typeof message.content === 'string'
          ? message.content : JSON.stringify(message.content, null, 2));
        content.tabIndex = 0;
        part.append(content);
      }
      group.append(part);
    }
    blocks.push(group);
  }
  if (input != null) {
    const { messages: _messages, ...parameters } = input;
    if (Object.keys(parameters).length) blocks.push(textBlock('请求参数', parameters));
    else if (!messages?.length) blocks.push(textBlock('输入', input));
  }
  if (node.output != null && Object.hasOwn(node.output, 'content')) {
    if (node.output.content != null) blocks.push(textBlock('输出内容', node.output.content));
    const response = Object.fromEntries(Object.entries(node.output)
      .filter(([key]) => key !== 'content' && node.output[key] != null));
    if (Object.keys(response).length) blocks.push(textBlock('响应信息', response));
  } else if (node.output != null) {
    blocks.push(textBlock('输出', node.output));
  }
  if (node.error != null) blocks.push(textBlock('错误', node.error));
  const metadata = node.metadata;
  const usage = node.output?.usage ?? metadata?.usage ?? metadata?.tokens;
  if (messages?.length || usage) {
    const entries = [
      ['输入 Token', usage?.prompt_tokens ?? usage?.inputTokens ?? usage?.input_tokens],
      ['输出 Token', usage?.completion_tokens ?? usage?.outputTokens ?? usage?.output_tokens],
      ['总 Token', usage?.total_tokens ?? usage?.totalTokens],
    ];
    const metrics = el('dl', null, 'run-metrics');
    metrics.append(...entries.map(([name, value]) => metric(name, value ?? '未知')));
    blocks.push(metrics);
  }
  if (metadata != null && (typeof metadata !== 'object' || Object.keys(metadata).length)) {
    blocks.push(textBlock('元数据', metadata));
  }
  $('node-content').replaceChildren(...(blocks.length ? blocks : [el('p', '这一步没有记录输入、输出或错误。', 'empty')]));
}

async function selectSpan(id, focus = false) {
  selectedSpanId = id;
  node = null;
  $('flow-view').dataset.nodeOpen = 'true';
  renderSpans();
  renderNode();
  if (focus && smallScreen.matches) {
    $('node-title').focus();
    $('node-title').scrollIntoView({ block: 'start' });
  }
  await loadNode();
}

async function loadNode() {
  const trace = runId;
  const span = selectedSpanId;
  const version = ++nodeVersion;
  if (!trace || !span) return;
  try {
    const result = await get(base + '/' + encodeURIComponent(trace) + '/spans/' + encodeURIComponent(span));
    if (version !== nodeVersion || trace !== runId || span !== selectedSpanId) return;
    node = result;
    clearError();
    renderNode();
  } catch (error) {
    if (version !== nodeVersion || trace !== runId || span !== selectedSpanId) return;
    if (!node) $('node-content').replaceChildren(el('p', '步骤详情暂不可用。', 'empty'));
    showError(error.message || '加载步骤详情失败。', loadNode);
  }
}

async function loadDetail() {
  clearTimeout(pollTimer);
  const id = runId;
  const version = ++detailVersion;
  try {
    const result = await get(base + '/' + encodeURIComponent(id));
    if (version !== detailVersion || id !== runId) return;
    run = result;
    clearError();
    $('detail-status').hidden = true;
    $('run-overview-body').hidden = false;
    showRunSummary();
    renderSpans();
    renderCandidates();
    updateView();
    if (selectedSpanId) await loadNode();
    if (version === detailVersion && id === runId) schedulePoll();
  } catch (error) {
    if (version !== detailVersion || id !== runId) return;
    if (!run) $('detail-status').textContent = '运行详情暂不可用。';
    showError(error.message || '加载运行详情失败。', loadDetail);
  }
}

function awaitingClientReport(item) {
  return item?.clientStatus === 'awaiting' && Date.now() - item.endedAt < clientReportWindow;
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (document.hidden || adminView !== 'calls') return;
  if (!runId) {
    const active = list?.runs.some(item => item.status === 'running');
    pollTimer = setTimeout(loadList, active ? 2000 : 5000);
    return;
  }
  if (run?.status === 'running' || awaitingClientReport(run)) {
    pollTimer = setTimeout(loadDetail, 2000);
  }
}

async function navigate(id, focus = false, spanId) {
  if (adminView !== 'calls') showCallsView();
  clearTimeout(pollTimer);
  clearError();
  ++listVersion;
  ++detailVersion;
  ++nodeVersion;
  runId = id;
  run = undefined;
  selectedSpanId = spanId;
  node = undefined;
  view = 'flow';
  collapsed.clear();
  $('runs-view').hidden = Boolean(id);
  $('run-view').hidden = !id;
  if (!id) {
    if (focus) {
      const link = [...$('run-rows').querySelectorAll('a')].find(item => item.getAttribute('href') === openedFrom);
      (link || $('runs-title')).focus();
    }
    await loadList();
    return;
  }
  $('run-title').textContent = '片段分析';
  $('run-location').textContent = '';
  $('run-status').textContent = '';
  $('run-overview-body').hidden = true;
  $('context-details').open = false;
  $('candidate-list').replaceChildren();
  $('detail-status').textContent = '正在加载运行详情…';
  $('detail-status').hidden = false;
  $('flow-view').dataset.nodeOpen = String(Boolean(spanId));
  renderNode();
  updateView();
  if (focus) $('run-title').focus();
  await loadDetail();
}

async function loadFeedback() {
  const version = ++feedbackVersion;
  $('feedback-status').hidden = false;
  $('feedback-status').textContent = '正在加载反馈…';
  try {
    const response = await fetch('/api/app-feedback', {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('反馈暂时无法加载。');
    const result = await response.json();
    if (version !== feedbackVersion || adminView !== 'feedback') return;
    clearError();
    const items = Array.isArray(result.items) ? result.items : [];
    $('feedback-list').replaceChildren(...items.map(item => {
      const card = el('article', null, 'feedback-card');
      card.append(el('h2', `#${item.id} · ${formatDate(item.createdAt)}`));
      card.append(el('p', item.message));
      if (item.contact) {
        const contact = el('p', null, 'feedback-contact-line');
        contact.append(document.createTextNode('联系方式：'), el('code', item.contact, 'numeric'));
        card.append(contact);
      } else {
        card.append(el('p', '未留联系方式', 'feedback-empty-contact'));
      }
      return card;
    }));
    $('feedback-status').hidden = items.length > 0;
    $('feedback-status').textContent = items.length ? '' : '还没有收到反馈。';
  } catch (error) {
    if (version !== feedbackVersion || adminView !== 'feedback') return;
    $('feedback-status').hidden = false;
    $('feedback-status').textContent = error.message || '反馈暂时无法加载。';
    showError(error.message || '反馈暂时无法加载。', loadFeedback);
  }
}

function showCallsView() {
  adminView = 'calls';
  $('tab-calls').setAttribute('aria-pressed', 'true');
  $('tab-feedback').setAttribute('aria-pressed', 'false');
  $('feedback-view').hidden = true;
  $('tab-reader-failures').setAttribute('aria-pressed', 'false');
  $('reader-failures-view').hidden = true;
}

async function loadReaderFailures() {
  const version = ++readerFailuresVersion;
  const status = $('reader-failures-status');
  const isCurrent = () => version === readerFailuresVersion && adminView === 'reader-failures';
  const unavailable = '阅读故障暂时无法加载。';
  clearError();
  status.hidden = false;
  status.textContent = '正在加载阅读故障…';
  try {
    const response = await fetch('/api/reader-failures', {
      cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(unavailable);
    const { items } = await response.json();
    if (!Array.isArray(items)) throw new Error(unavailable);
    if (!isCurrent()) return;
    $('reader-failures-list').replaceChildren(...items.map(item => {
      const card = el('article', null, 'feedback-card');
      const book = item.bookTitle || (item.bookId === 'sample' ? '读懂一句话' : item.bookId);
      card.append(el('h2', formatDate(item.at)), el('p', item.message));
      if (book) card.append(el('p', book, 'feedback-contact-line'));
      return card;
    }));
    status.hidden = items.length > 0;
    status.textContent = items.length ? '' : '暂无阅读故障。';
  } catch {
    if (!isCurrent()) return;
    status.hidden = true;
    showError(unavailable, loadReaderFailures);
  }
}

function setAdminView(name, focus = true) {
  if (name === 'feedback' || name === 'reader-failures') {
    adminView = name;
    clearError();
    $('tab-calls').setAttribute('aria-pressed', 'false');
    for (const view of ['feedback', 'reader-failures']) {
      $(`tab-${view}`).setAttribute('aria-pressed', String(name === view));
      $(`${view}-view`).hidden = name !== view;
    }
    clearTimeout(pollTimer);
    ++listVersion;
    ++detailVersion;
    ++nodeVersion;
    $('runs-view').hidden = true;
    $('run-view').hidden = true;
    history.replaceState(null, '', name === 'reader-failures' ? '/admin/ai?view=reader-failures' : '/admin/ai');
    if (focus) $(`${name}-title`).focus();
    return name === 'reader-failures' ? loadReaderFailures() : loadFeedback();
  }
  if (adminView === 'reader-failures') history.replaceState(null, '', '/admin/ai');
  showCallsView();
  clearError();
  void openLocation(true);
}

$('tab-calls').onclick = () => setAdminView('calls');
$('tab-feedback').onclick = () => setAdminView('feedback');
$('refresh-feedback').onclick = loadFeedback;
$('tab-reader-failures').onclick = () => setAdminView('reader-failures');
$('refresh-reader-failures').onclick = loadReaderFailures;

$('filters').onsubmit = event => {
  event.preventDefault();
  filters = readFilters();
  const from = Number(filters.get('from'));
  const to = Number(filters.get('to'));
  if (from && to && from > to) {
    showError('结束日期需要晚于或等于开始日期。');
    return;
  }
  page = 1;
  callExpansion.clear();
  void loadList();
};
$('filters').onreset = () => {
  page = 1;
  callExpansion.clear();
  setTimeout(() => {
    filters = readFilters();
    void loadList();
  }, 0);
};
$('previous-page').onclick = () => {
  page -= 1;
  void loadList();
};
$('next-page').onclick = () => {
  page += 1;
  void loadList();
};
$('refresh-runs').onclick = loadList;
$('retry-request').onclick = () => void retryRequest?.();
$('back-runs').onclick = () => {
  history.replaceState(null, '', '/admin/ai');
  void navigate(null, true);
};
$('back-steps').onclick = () => {
  $('flow-view').dataset.nodeOpen = 'false';
  const button = [...$('span-tree').querySelectorAll('.span-select')].find(item => item.dataset.spanId === selectedSpanId);
  button?.focus();
};
$('show-flow').onclick = () => {
  view = 'flow';
  updateView();
};
$('show-candidates').onclick = () => {
  view = 'candidates';
  updateView();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(pollTimer);
    return;
  }
  if (adminView !== 'calls') return;
  if (runId) schedulePoll();
  else void loadList();
});
function openLocation(focus = false) {
  const query = new URLSearchParams(location.search);
  if (query.get('view') === 'reader-failures') return setAdminView('reader-failures', focus);
  return navigate(query.get('run'), focus, query.get('call') || undefined);
}
window.addEventListener('popstate', () => void openLocation(true));
filters = readFilters();
void openLocation();
