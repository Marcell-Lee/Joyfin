// npm ci && npx playwright install chromium
// python3 -m pip install Pillow && node scripts/record-demo.mjs
// Set PYTHON to use a different interpreter. Install a Chinese font before recording.
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { isolateBrowser } from './verify.mjs';

const output = join(import.meta.dirname, '../docs/images');
const work = await mkdtemp(join(tmpdir(), 'joyfin-demo-'));

async function recordShelf(page) {
  // Add public-domain poems through the import dialog in the temporary library.
  for (const [title, author, text] of [
    ['山居秋暝', '王维', '空山新雨后，天气晚来秋。\n明月松间照，清泉石上流。\n竹喧归浣女，莲动下渔舟。\n随意春芳歇，王孙自可留。'],
    ['夜雨寄北', '李商隐', '君问归期未有期，巴山夜雨涨秋池。\n何当共剪西窗烛，却话巴山夜雨时。'],
    ['早发白帝城', '李白', '朝辞白帝彩云间，千里江陵一日还。\n两岸猿声啼不住，轻舟已过万重山。'],
  ]) {
    await page.locator('#file').setInputFiles({
      name: title + '.txt', mimeType: 'text/plain', buffer: Buffer.from(text),
    });
    await expect(page.locator('#import-title')).toHaveValue(title);
    await page.locator('#import-author').fill(author);
    await page.locator('#confirm-import').click();
    await page.locator('#reader-home').click();
    await expect(page.locator('#books').getByRole('button', { name: new RegExp('^' + title) })).toBeVisible();
  }
  await page.locator('#app-page-view').evaluate(el => { el.scrollTop = 0; });
  await page.mouse.move(5, 5);
  await page.screenshot({ path: join(output, 'bookshelf.png'), animations: 'disabled' });
}

async function recordInsight(page) {
  await page.locator('#books').getByRole('button', { name: /^读懂一句话/ }).click();
  const view = page.locator('foliate-view');
  await expect.poll(() => view.evaluate(el => el.renderer?.getContents()[0]?.overlayer
    ?.element.querySelector('line')?.getBoundingClientRect().width)).toBeGreaterThan(250);
  await page.waitForTimeout(500);
  const target = await view.evaluate(el => {
    const { overlayer } = el.renderer.getContents()[0];
    const rect = overlayer.element.querySelector('line').getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.bottom) - 4 };
  });

  // Chromium screenshots omit the OS cursor. Draw its position without intercepting input.
  await page.evaluate(() => {
    const cursor = document.createElement('div');
    cursor.id = 'demo-cursor';
    cursor.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;pointer-events:none';
    cursor.innerHTML = `<svg width="34" height="40" style="display:block;overflow:visible">
      <circle cx="0" cy="0" stroke="#157b59" stroke-width="3" r="0" fill="none"/>
      <path d="M0 0L2 28L9 21L15 33L21 30L15 18L25 18Z" fill="#17332c"
        stroke="white" stroke-linejoin="round" stroke-width="2.2" style="filter:drop-shadow(0 1px 2px #0005)"/>
      </svg>`;
    document.body.append(cursor);
  });
  const durations = [];
  async function frame({ x, y }, duration = 40, pulse = 0) {
    await page.mouse.move(x, y);
    await page.evaluate(({ x, y, pulse }) => {
      const cursor = document.querySelector('#demo-cursor');
      cursor.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      const circle = cursor.querySelector('circle');
      circle.setAttribute('r', pulse * 38);
      circle.setAttribute('opacity', 1 - pulse);
    }, { x, y, pulse });
    await page.screenshot({ path: join(work, durations.length + '.png') });
    durations.push(duration);
  }
  async function move(from, to, steps, hold) {
    for (let i = 1; i <= steps; i++) {
      const t = (1 - Math.cos(Math.PI * i / steps)) / 2;
      await frame({
        x: Math.round(from.x + (to.x - from.x) * t),
        y: Math.round(from.y + (to.y - from.y) * t - Math.sin(t * Math.PI) * 24),
      }, i === steps ? hold : 40);
    }
  }
  const start = { x: 650, y: 406 };
  await frame(start, 700);
  await move(start, target, 28, 450);
  const clickFrame = durations.length;
  await page.mouse.click(target.x, target.y);
  for (let i = 1; i <= 10; i++) await frame(target, 40, i / 10);
  await expect(page.locator('#explanation')).toContainText('买东西的人多了');
  const rest = { x: target.x + 40, y: target.y + 32 };
  await move(target, rest, 9, 4300);
  const noteFrame = durations.length - 1;
  const close = await page.locator('#close-note').boundingBox();
  const button = { x: close.x + close.width / 2, y: close.y + close.height / 2 };
  await move(rest, button, 18, 180);
  await page.mouse.click(button.x, button.y);
  await expect(page.locator('#note')).toBeHidden();
  await move(button, start, 16, 250);

  execFileSync(process.env.PYTHON || 'python3', ['-c', `
import json, sys
from PIL import Image
durations = json.loads(sys.argv[1])
frames = [Image.open(f'{i}.png').convert('RGB') for i in range(len(durations))]
# Share a palette so stationary type stays crisp and stable between frames.
palette = Image.new('RGB', (frames[0].width, 3 * frames[0].height))
for i, index in enumerate([0, int(sys.argv[3]) + 3, int(sys.argv[4])]):
    palette.paste(frames[index], (0, i * frames[0].height))
palette = palette.quantize(colors=256)
frames = [f.quantize(palette=palette, dither=Image.Dither.NONE) for f in frames]
frames[0].save(sys.argv[2], save_all=True, append_images=frames[1:], duration=durations, loop=0, disposal=1)
`, JSON.stringify(durations), join(output, 'insight.gif'), String(clickFrame), String(noteFrame)], { cwd: work });
}

try {
  await mkdir(output, { recursive: true });
  await isolateBrowser(work, AbortSignal.timeout(120_000), async url => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1120, height: 938 } });
      await page.route(/^https?:/, route => new URL(route.request().url()).origin === url
        ? route.continue() : route.abort());
      await page.addInitScript(() => {
        localStorage.setItem('app-appearance', 'day');
        localStorage.setItem('fish-display-mode', 'bubble');
        localStorage.setItem('reader-columns', 'two');
      });
      await page.goto(url);
      await recordShelf(page);
      await page.setViewportSize({ width: 1000, height: 612 });
      await recordInsight(page);
    } finally {
      await browser.close();
    }
  });
} finally {
  await rm(work, { recursive: true, force: true });
}
