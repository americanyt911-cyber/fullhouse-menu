// Собирает заставку бота: public/banner.png (кадр) и public/banner.mp4 (зацикленный ролик). Запуск: node tools/render-banner.mjs
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright'); // нужен установленный Playwright
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = process.env.FRAMES_DIR || path.join(root, '.frames'), FPS = 30, SECONDS = 5, N = FPS * SECONDS;
rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true }); mkdirSync(path.join(root, 'public'), { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
await page.goto('file://' + path.join(root, 'tools/banner.html'));
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
for (let i = 0; i < N; i++) {
  await page.evaluate((t) => window.render(t), i / N);
  await page.screenshot({ path: path.join(tmp, `f${String(i).padStart(4, '0')}.png`) });
}
await page.evaluate(() => window.render(0.14));
await page.screenshot({ path: path.join(root, 'public/banner.png') });
await browser.close();
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(tmp, 'f%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '21', '-preset', 'slow', '-movflags', '+faststart', '-an', path.join(root, 'public/banner.mp4')]);
rmSync(tmp, { recursive: true, force: true });
console.log('готово: public/banner.png, public/banner.mp4');
