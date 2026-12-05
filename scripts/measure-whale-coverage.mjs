import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { servePublicBuild } from './check-public.mjs';

async function measure(directory) {
  const read = path => readFile(resolve(directory, path));
  const { publicBookId: bookId, guestInsights } = JSON.parse(await read('build.json'));
  if (!bookId || !guestInsights) throw new Error('需要含共享解读的访客构建。');
  const raw = await read(guestInsights.url);
  const insightsSha256 = createHash('sha256').update(raw).digest('hex');
  const bundle = JSON.parse(raw);
  if (bundle.bookId !== bookId || insightsSha256 !== guestInsights.sha256) {
    throw new Error('共享解读文件与构建记录不匹配。');
  }
  const notes = Object.entries(bundle.entries).flatMap(([cfi, { quote, analysis }]) =>
    analysis.state === 'ready' && analysis.items.length ? [{
      cfi, quote, passages: analysis.items.filter(item => item.explanation.trim()).map(item => item.passage),
    }] : []);

  const preview = await servePublicBuild(directory);
  let browser;
  try {
    browser = await chromium.launch();
    const viewport = { width: 1440, height: 1000 };
    const page = await browser.newPage({ viewport, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await page.addInitScript(() => {
      localStorage.setItem('reader-font', '20');
      localStorage.setItem('reader-columns', 'one');
      localStorage.setItem('fish-display-mode', 'bubble');
      localStorage.setItem('inkfin-guest-model-v1', '{"automatic":false}');
    });
    const origin = new URL(preview.address).origin;
    const insightPath = new URL(guestInsights.url, preview.address).pathname;
    await page.route(/^https?:\/\//, route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || request.method() !== 'GET' || url.pathname === insightPath) return route.abort();
      return route.continue();
    });
    await page.goto(preview.address);
    await page.getByRole('button', { name: '跳过引导' }).click();
    await page.locator('#books .book-cover').first().click();
    await page.waitForFunction(() => {
      const view = document.querySelector('foliate-view');
      const current = view?.renderer?.getContents()[0];
      return view?.renderer?.scrolled && current?.index === EASY2READ_PUBLIC_CONFIG.firstChapterIndex &&
        current.overlayer?.element.querySelector('line');
    });

    const measured = await page.evaluate(async notes => {
      const { pageSentenceTargets, locatePassage } = await import('/page-text.js');
      const view = document.querySelector('foliate-view');
      const { renderer } = view;
      const { firstChapterIndex } = EASY2READ_PUBLIC_CONFIG;
      const bySection = Map.groupBy(notes, note => view.resolveCFI(note.cfi).index);
      const sections = [];
      for (const [index, section] of view.book.sections.entries()) {
        if (index < firstChapterIndex || section.linear === 'no' || section.excludeFromAnalysis) continue;
        if (index !== firstChapterIndex) await renderer.goTo({ index, anchor: 0 });
        const { doc, overlayer, index: loaded } = renderer.getContents()[0];
        if (loaded !== index) throw new Error(`无法定位正文第 ${index} 节。`);
        await doc.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const { size, viewSize } = renderer;
        if (!(size > 0 && viewSize > 0)) throw new Error(`无法测量正文第 ${index} 节。`);
        const pageCount = Math.max(1, Math.ceil((viewSize - 2) / size));
        const padding = parseFloat(getComputedStyle(doc.defaultView.frameElement.parentElement).paddingTop) || 0;
        const covered = new Set();
        const mark = (top, bottom) => {
          const first = Math.max(0, Math.floor((top + padding) / size));
          const last = Math.min(pageCount - 1, Math.ceil((bottom + padding) / size) - 1);
          for (let page = first; page <= last; page++) covered.add(page + 1);
        };
        // During measurement only the built-in explanations are drawn.
        if (index === firstChapterIndex) {
          for (const line of overlayer.element.querySelectorAll('line')) {
            const y = Number(line.getAttribute('y1'));
            mark(y, y + 1);
          }
        }
        const sectionNotes = bySection.get(index);
        let located = 0;
        let unresolved = 0;
        if (sectionNotes) {
          const chapter = doc.createRange();
          chapter.selectNodeContents(doc.body);
          const targets = new Map(pageSentenceTargets(view, index, chapter, { spoilerFree: true })
            .map(target => [target.cfi, target.anchors[0]]));
          for (const { cfi, quote, passages } of sectionNotes) {
            const anchor = targets.get(cfi);
            for (const passage of passages) {
              const locatedPassage = anchor?.quote === quote && locatePassage(view, anchor, passage);
              const rects = locatedPassage && [...locatedPassage.range.getClientRects()]
                .filter(rect => rect.width && rect.height);
              if (!rects?.length) {
                unresolved++;
                continue;
              }
              located++;
              for (const rect of rects) mark(rect.top, rect.bottom);
            }
          }
        }
        sections.push({ index, pageCount, covered: [...covered].sort((a, b) => a - b), located, unresolved });
      }
      return sections;
    }, notes);
    return {
      bookId,
      insightsSha256,
      coveredPages: measured.reduce((count, section) => count + section.covered.length, 0),
      totalPages: measured.reduce((count, section) => count + section.pageCount, 0),
      reference: { viewport, fontSize: 20, columns: 1, chromium: browser.version() },
      sections: measured,
    };
  } finally {
    await browser?.close();
    await preview.close();
  }
}

const directory = process.argv[2];
if (!directory) throw new Error('用法：node scripts/measure-whale-coverage.mjs <访客构建目录>');
console.log(JSON.stringify(await measure(directory), null, 2));
