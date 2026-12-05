const matchLimit = 200;
const searchDelay = 170;

function chapterLabel(item, index) {
  return item?.label || `第 ${index + 1} 节`;
}

export async function collectBookMatches(session, query, matcher, current, limit = matchLimit) {
  const chapters = new Map();
  let count = 0;
  let skipped = 0;
  let limited = false;
  const { view, book } = session;
  scan: for (const [index, section] of book.sections.entries()) {
    if (!current()) return null;
    if (!section.createDocument) continue;
    try {
      const doc = await section.createDocument();
      if (!current()) return null;
      for (const { range, excerpt } of matcher(doc, query)) {
        if (count >= limit) {
          limited = true;
          break scan;
        }
        const item = view.getTOCItem(index, range);
        const key = item ?? index;
        if (!chapters.has(key)) chapters.set(key, { label: chapterLabel(item, index), matches: [] });
        chapters.get(key).matches.push({
          cfi: view.getCFI(index, range),
          excerpt: { ...excerpt, match: range.toString().replace(/\s+/g, ' ') },
        });
        count++;
      }
    } catch {
      skipped++;
    }
  }
  return current() ? { chapters: [...chapters.values()], count, limited, skipped } : null;
}

export function initReaderSearch({
  button, panel, input, status, results, returnButton, getSession, setPanel,
  closeNote, clearSelection, leaveEvidence, saveLocation, reportError,
}) {
  let timer;
  let pending;
  let highlight;
  let highlightTimer;
  let composing = false;

  function cancel() {
    clearTimeout(timer);
    pending = null;
  }

  function clearHighlight() {
    clearTimeout(highlightTimer);
    highlight?.delete('book-search-hit');
    highlight = null;
  }

  function render(session) {
    const state = session?.bookSearch;
    status.textContent = state?.message ?? '';
    results.replaceChildren();
    for (const chapter of state?.result?.chapters ?? []) {
      const group = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = chapter.label;
      group.append(heading);
      for (const { cfi, excerpt } of chapter.matches) {
        const result = document.createElement('button');
        result.type = 'button';
        const hit = document.createElement('mark');
        hit.textContent = excerpt.match;
        result.append(excerpt.pre, hit, excerpt.post);
        result.onclick = () => void visit(session, cfi);
        group.append(result);
      }
      results.append(group);
    }
  }

  async function visit(session, cfi, returning = false) {
    if (!session || session !== getSession() || session.navigateBusy) return;
    session.navigateBusy = true;
    const previousReturn = session.searchReturn;
    if (!returning) session.searchReturn ??= session.evidenceReturn ?? session.location;
    clearSelection();
    leaveEvidence(session);
    closeNote();
    clearHighlight();
    try {
      const resolved = await session.view.goTo(cfi);
      if (session !== getSession()) return;
      if (!resolved) throw new Error('Unknown reading location');
      if (returning) {
        leave(session);
        void saveLocation(session);
      } else {
        returnButton.hidden = !session.searchReturn?.cfi;
        setPanel(null);
        session.view.focus({ preventScroll: true });
        const doc = session.view.renderer.getContents().find(content => content.index === resolved.index)?.doc;
        const range = doc && typeof resolved.anchor === 'function' && resolved.anchor(doc);
        const win = doc?.defaultView;
        if (range && win?.Highlight && win.CSS?.highlights) {
          highlight = win.CSS.highlights;
          highlight.set('book-search-hit', new win.Highlight(range));
          highlightTimer = setTimeout(clearHighlight, 2400);
        }
      }
    } catch {
      if (session === getSession()) {
        session.searchReturn = previousReturn;
        if (returning) reportError('暂时无法回到刚才的位置，请重试。');
        else status.textContent = '暂时无法定位这条原文，请重试。';
      }
    } finally {
      session.navigateBusy = false;
    }
  }

  function leave(session) {
    session.searchReturn = null;
    returnButton.hidden = true;
    clearHighlight();
  }

  function reset() {
    cancel();
    clearHighlight();
    composing = false;
    input.value = '';
    returnButton.hidden = true;
    render();
  }

  function queueSearch(delay = searchDelay) {
    cancel();
    const session = getSession();
    if (!session) return;
    const query = input.value.trim();
    if (session.bookSearch?.query === query && session.bookSearch.result) return;
    const task = {};
    pending = task;
    const current = () => pending === task && session === getSession();
    const state = { query, message: query ? '正在查找…' : '' };
    session.bookSearch = state;
    render(session);
    if (query) timer = setTimeout(async () => {
      try {
        const [{ searchMatcher }, { textWalker }] = await Promise.all([
          import('./vendor/foliate/search.js'), import('./vendor/foliate/text-walker.js'),
        ]);
        if (!current()) return;
        const matcher = searchMatcher(textWalker, { defaultLocale: session.view.language });
        const result = await collectBookMatches(session, query, matcher, current);
        if (!current()) return;
        state.result = result;
        if (result.count) state.message = result.limited ? `前 ${result.count} 处结果，缩小关键词可继续查找。` : `${result.count} 处结果`;
        else state.message = '没有找到匹配的原文。';
        if (result.skipped) state.message += ' 部分章节暂时无法读取。';
        render(session);
      } catch {
        if (!current()) return;
        state.message = '暂时无法查找。按 Enter 重试。';
        render(session);
      }
    }, delay);
  }

  button.onclick = () => {
    if (!getSession()) return;
    if (!panel.hidden) return setPanel(null);
    setPanel(panel);
    input.focus();
  };
  input.addEventListener('input', event => { if (!composing && !event.isComposing) queueSearch(); });
  input.addEventListener('compositionstart', () => { composing = true; cancel(); });
  input.addEventListener('compositionend', () => { composing = false; queueSearch(); });
  panel.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && event.target === input) {
      event.preventDefault();
      queueSearch(0);
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setPanel(null);
      button.focus({ preventScroll: true });
    }
  });
  returnButton.onclick = () => {
    const session = getSession();
    if (session?.searchReturn?.cfi) void visit(session, session.searchReturn.cfi, true);
  };

  return { reset, leave };
}
