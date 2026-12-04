// 性能計測（目標値との比較）。
// 使い方: npm run build && node tests/perf.mjs
import { chromium } from 'playwright-core';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const OUT = process.env.E2E_OUT || 'e2e-out';
const PORT = 4178;
const N = Number(process.env.N_PHOTOS || 50);
await fs.mkdir(OUT, { recursive: true });

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { shell: true, stdio: 'ignore' });
const stopServer = () => {
  try {
    execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: 'ignore' });
  } catch {
    server.kill();
  }
};
const report = [];
const say = (s) => {
  report.push(s);
  console.log(s);
};

let browser;
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://localhost:${PORT}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  const infos = [];
  page.on('console', (m) => m.type() === 'info' && infos.push(m.text()));
  const exportInfos = () => infos.filter((t) => t.startsWith('書き出し '));
  await page.goto(`http://localhost:${PORT}/?debug`);
  await page.waitForFunction(() => window.__app?.getState().ready);

  const makeJpeg = (W, H) =>
    page.evaluate(
      async ([W, H]) => {
        const c = new OffscreenCanvas(W, H);
        const g = c.getContext('2d');
        const grad = g.createLinearGradient(0, 0, W, H);
        grad.addColorStop(0, '#8fb4e0');
        grad.addColorStop(0.5, '#c9a46a');
        grad.addColorStop(1, '#2c3a28');
        g.fillStyle = grad;
        g.fillRect(0, 0, W, H);
        for (let i = 0; i < 4000; i++) {
          g.fillStyle = `hsla(${(i * 37) % 360},60%,${20 + (i % 60)}%,0.5)`;
          g.fillRect((i * 7919) % W, (i * 104729) % H, 20 + (i % 200), 10 + (i % 120));
        }
        const img = g.getImageData(0, 0, W, H);
        for (let i = 0; i < img.data.length; i += 4) {
          const n = (Math.random() - 0.5) * 30;
          img.data[i] += n;
          img.data[i + 1] += n;
          img.data[i + 2] += n;
        }
        g.putImageData(img, 0, 0);
        const buf = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
        let s = '';
        for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return btoa(s);
      },
      [W, H],
    );

  const dir = path.join(OUT, 'perf-photos');
  await fs.mkdir(dir, { recursive: true });
  const one = Buffer.from(await makeJpeg(4000, 3000), 'base64');
  const files = [];
  for (let i = 0; i < N; i++) {
    const f = path.join(dir, `photo_${String(i + 1).padStart(3, '0')}.jpg`);
    await fs.writeFile(f, one);
    files.push(f);
  }
  say(`■ 1200万画素（4000×3000、${(one.length / 1024 / 1024).toFixed(1)}MB）× ${N}枚`);
  const t0 = Date.now();
  await page.setInputFiles('input[type=file][accept*="heic"]', files);
  await page.waitForFunction((n) => document.querySelectorAll('.grid-cell').length === n, N);
  say(`  グリッドに並ぶまで ${Date.now() - t0}ms（目標 1秒以内）`);
  await page.waitForFunction((n) => Object.keys(window.__app.getState().thumbs).length === n, N, { timeout: 120000 });
  say(`  全サムネイル ${((Date.now() - t0) / 1000).toFixed(1)}秒（目標 15秒以内）`);

  // 編集表示で → キーを押してから写真が表示されるまで
  await page.locator('.grid-cell').first().dblclick();
  const visible = () =>
    page.waitForFunction(() => {
      const c = document.querySelector('.single-pane canvas.photo');
      return c && c.style.visibility === 'visible';
    });
  const tf = Date.now();
  await visible();
  say(`  最初の写真の表示 ${Date.now() - tf}ms（先読みなし。目標 1秒以内）`);
  await page.waitForTimeout(800);
  const times = [];
  for (let i = 0; i < 10; i++) {
    const ts = Date.now();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => {
      const id = window.__app.getState().activeId;
      const c = document.querySelector('.single-pane canvas.photo');
      return c && c.dataset.photoId === id && c.style.visibility === 'visible';
    });
    times.push(Date.now() - ts);
    await page.waitForTimeout(500);
  }
  say(`  写真の切替（先読み済み）平均 ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(0)}ms、最大 ${Math.max(...times)}ms（目標 0.3秒以内）`);

  // スライダー操作中の描画（露光量を連続で動かす）
  const fps = await page.evaluate(async () => {
    const s = window.__app;
    const id = s.getState().activeId;
    let frames = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 2000) {
      s.editing.updateEdits([id], (e) => ({ ...e, light: { ...e.light, exposure: Math.sin(frames / 10) }, effects: { ...e.effects, clarity: 30, texture: 20, dehaze: 20 }, ...{} }), 'test', { txn: 'perf' });
      await new Promise((r) => requestAnimationFrame(r));
      frames++;
    }
    return frames / 2;
  });
  say(`  補正を連続で変えたときの画面更新 毎秒${fps.toFixed(0)}回（効果を含む。目標 30回以上）`);
  // 補正の効果（ノイズ軽減・シャープ・粒子・周辺光量補正）もすべて使ったとき
  const fps2 = await page.evaluate(async () => {
    const s = window.__app;
    const id = s.getState().activeId;
    let frames = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 2000) {
      s.editing.updateEdits(
        [id],
        (e) => ({
          ...e,
          light: { ...e.light, exposure: Math.sin(frames / 10) },
          effects: { ...e.effects, clarity: 30, texture: 20, dehaze: 20, vignetteAmount: -30, grainAmount: 20 },
          detail: { ...e.detail, sharpenAmount: 40, noiseLuminance: 30, noiseColor: 30 },
        }),
        'test',
        { txn: 'perf2' },
      );
      await new Promise((r) => requestAnimationFrame(r));
      frames++;
    }
    s.editing.resetEdits([id]);
    return frames / 2;
  });
  say(`  同上、ノイズ軽減・シャープ・粒子・周辺光量補正も使ったとき 毎秒${fps2.toFixed(0)}回`);

  // 一括書き出し（長辺 2048px JPEG、ZIP）
  await page.keyboard.press('g');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+Shift+e');
  await page.locator('.export-modal').waitFor();
  await page.locator('.export-modal .preset-item', { hasText: 'Web用（標準）' }).click();
  await page.locator('.export-modal label', { hasText: 'ZIP でダウンロード' }).locator('input').check();
  const te = Date.now();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.locator('.export-modal .btn.primary').click()]);
  await dl.path();
  const sec = (Date.now() - te) / 1000;
  say(`  一括書き出し ${N}枚 ${sec.toFixed(1)}秒（1枚 ${(sec / N).toFixed(2)}秒。目標 1.5秒以内）`);

  // 2400万画素を元のサイズで書き出し
  const big = Buffer.from(await makeJpeg(6000, 4000), 'base64');
  const bigPath = path.join(dir, 'big24mp.jpg');
  await fs.writeFile(bigPath, big);
  await page.setInputFiles('input[type=file][accept*="heic"]', [bigPath]);
  await page.waitForFunction(() => Object.keys(window.__app.getState().thumbs).length === 1, null, { timeout: 60000 });
  await page.keyboard.press('Control+Shift+e');
  await page.locator('.export-modal').waitFor();
  await page.locator('.export-modal .preset-item', { hasText: '元のサイズ JPEG' }).click();
  await page.locator('.export-modal label', { hasText: 'ZIP でダウンロード' }).locator('input').check();
  const tb = Date.now();
  const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 600000 }), page.locator('.export-modal .btn.primary').click()]);
  await dl2.path();
  say(`■ 2400万画素（6000×4000）を元のサイズで JPEG 書き出し ${((Date.now() - tb) / 1000).toFixed(1)}秒（目標 5秒以内）`);
  say('  内訳 ' + exportInfos().pop());
  say('  （参考）長辺2048px の内訳 ' + exportInfos()[0]);
  const mem = await page.evaluate(() => performance.memory?.usedJSHeapSize);
  if (mem) say(`  JS ヒープ使用量 ${(mem / 1024 / 1024).toFixed(0)}MB`);
  const thumbsInfo = infos.filter((t) => t.startsWith('サムネイル'));
  if (thumbsInfo.length) say(`  （記録）${thumbsInfo.join(' / ')}`);
} catch (e) {
  say('計測に失敗: ' + (e.stack || e));
} finally {
  await browser?.close();
  stopServer();
  await fs.writeFile(path.join(OUT, 'perf-report.txt'), report.join('\n'));
}
