// RAW の読み込みの確認（手元専用）。test-assets/raw/ に置いた RAW（Git の対象外）を、アプリで読み込み・表示・補正・書き出しする。
// 写真が写る画面写真や画像は保存しない。RAW が無ければ何もしない。
// 使い方: npm run build && node tests/rawcheck.mjs   （DEV=1 で開発サーバーを対象にする）
import { chromium } from 'playwright-core';
import { unzipSync } from 'fflate';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const DIR = 'test-assets/raw';
const raws = (await fs.readdir(DIR).catch(() => [])).filter((f) => /\.(cr2|cr3|nef|arw|raf|orf|rw2|dng|pef|srw)$/i.test(f)).map((f) => path.join(DIR, f));
if (!raws.length) {
  console.log('test-assets/raw に RAW が無いので確かめない');
  process.exit(0);
}
const PORT = 4176;
const server = spawn('npx', process.env.DEV ? ['vite', '--port', String(PORT), '--strictPort'] : ['vite', 'preview', '--port', String(PORT), '--strictPort'], { shell: true, stdio: 'ignore' });
let ok = 0, ng = 0;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); cond ? ok++ : ng++; };
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://localhost:${PORT}/?debug`);
  await page.waitForFunction(() => window.__app?.getState().ready);
  const app = (fn, arg) => page.evaluate(fn, arg);
  const t0 = Date.now();
  await page.setInputFiles('input[type=file][accept*="tiff"]', raws);
  await page.waitForFunction((n) => window.__app.getState().order.length === n, raws.length, { timeout: 30000 });
  await page.waitForFunction((n) => Object.keys(window.__app.getState().thumbs).length === n, raws.length, { timeout: 120000 });
  const s = await app(() => { const s = window.__app.getState(); return s.order.map((id) => ({ name: s.photos[id].name, w: s.photos[id].width, h: s.photos[id].height, model: s.photos[id].exif?.model })); });
  check(`RAW ${raws.length} 枚を読み込み、サムネイルができる`, s.every((p) => p.w > 0 && p.h > 0), `${((Date.now() - t0) / 1000).toFixed(1)} 秒　${s.map((p) => `${p.name} ${p.w}×${p.h} ${p.model ?? ''}`).join('、')}`);
  // 開いて表示する
  const id0 = await app(() => window.__app.getState().order[0]);
  await app((id) => window.__app.setState({ activeId: id, selection: [id], view: 'edit' }), id0);
  const t1 = Date.now();
  await page.waitForFunction(() => { const st = window.__app.canvasStats(); return st && st.mean[1] > 1; }, null, { timeout: 60000 });
  await page.waitForTimeout(500);
  const mean = () => app(() => {
    const c = document.querySelector('.single-pane canvas.photo');
    const o = new OffscreenCanvas(c.width, c.height);
    o.getContext('2d').drawImage(c, 0, 0);
    const d = o.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 16) s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return s / (d.length / 16);
  });
  const m0 = await mean();
  check('RAW を開いて表示できる', m0 > 20 && m0 < 235, `明るさの平均 ${m0.toFixed(1)}（${((Date.now() - t1) / 1000).toFixed(1)} 秒）`);
  // 補正が効く
  await app((id) => { const s = window.__app.getState(); const e = s.photos[id].edit; window.__app.setState({ previewEdit: { ...e, light: { ...e.light, exposure: 1 } } }); }, id0);
  await page.waitForTimeout(1200);
  const m1 = await mean();
  await app(() => window.__app.setState({ previewEdit: null }));
  check('RAW に露光量 +1 が効く', m1 > m0 + 15, `明るさの平均 ${m0.toFixed(1)} → ${m1.toFixed(1)}`);
  // 色温度はケルビンで表示し、撮影時の値を出す
  const ui = await app(() => {
    const num = (label) => document.querySelector(`.slider:has(label) .slider-head`) && [...document.querySelectorAll('.slider')].find((el) => el.querySelector('label')?.textContent === label)?.querySelector('.slider-num')?.value;
    return { temp: Number(num('色温度')), tint: Number(num('色かぶり補正')), raw: !!window.__app.getState().photos[window.__app.getState().activeId].raw };
  });
  check('RAW の色温度はケルビンで、撮影時の値を表示する', ui.raw && ui.temp >= 2500 && ui.temp <= 7500 && Math.abs(ui.tint) <= 60, `色温度 ${ui.temp} K、色かぶり補正 ${ui.tint}`);
  // ホワイトバランス：低い色温度にすると青く、高い色温度にすると黄色くなる
  const tone = () => app(() => window.__app.canvasStats().mean);
  const withEdit = async (fn) => {
    await app(([id, src]) => { const s = window.__app.getState(); const e = structuredClone(s.photos[id].edit); new Function('e', src)(e); window.__app.setState({ previewEdit: e }); }, [id0, fn]);
    await page.waitForTimeout(1200);
  };
  await withEdit('e.color.rawTemp = 3000; e.color.rawTint = 0; e.color.wbMode = "custom";');
  const cool = await tone();
  await withEdit('e.color.rawTemp = 8000; e.color.rawTint = 0; e.color.wbMode = "custom";');
  const warm = await tone();
  check('RAW の色温度 3000 K で青く、8000 K で黄色くなる', cool[2] - cool[0] > 5 && warm[0] - warm[2] > 5, `3000 K 赤 ${cool[0].toFixed(0)}・青 ${cool[2].toFixed(0)}、8000 K 赤 ${warm[0].toFixed(0)}・青 ${warm[2].toFixed(0)}`);
  // 露光量 −1 で、白に張り付いていた明るい所が戻る（トーンカーブの前で光の量を減らすので、白の手前で丸められていた階調が出る）
  const nearWhite = () => app(() => {
    const c = document.querySelector('.single-pane canvas.photo');
    const o = new OffscreenCanvas(c.width, c.height);
    o.getContext('2d').drawImage(c, 0, 0);
    const d = o.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0, m = 0;
    for (let i = 0; i < d.length; i += 4) { m++; if (d[i] >= 250 && d[i + 1] >= 250 && d[i + 2] >= 250) n++; }
    return (n / m) * 100;
  });
  await app(() => window.__app.setState({ previewEdit: null }));
  await page.waitForTimeout(1200);
  const w0 = await nearWhite();
  await withEdit('e.light.exposure = -1;');
  const w1 = await nearWhite();
  check('RAW の露光量 −1 で、白に張り付いた所が減る', w0 > 0.01 && w1 < w0 * 0.3, `白に近い画素 ${w0.toFixed(2)}% → ${w1.toFixed(2)}%`);
  await app(() => window.__app.setState({ previewEdit: null }));
  // 自動ホワイトバランス
  await page.locator('.wb-row select').selectOption('auto');
  await page.waitForFunction((id) => window.__app.getState().photos[id].edit.color.wbMode === 'auto', id0);
  const awb = await app((id) => window.__app.getState().photos[id].edit.color, id0);
  check('RAW の自動ホワイトバランスはケルビンで穏やかな値になる', awb.rawTemp >= 2500 && awb.rawTemp <= 9000 && Math.abs(awb.rawTint) <= 60, `色温度 ${awb.rawTemp} K、色かぶり補正 ${awb.rawTint}`);
  // 補正したサムネイルが作られる（RAW の入口で描く）
  const thumb0 = await app((id) => window.__app.getState().thumbs[id], id0);
  await page.waitForFunction(([id, t]) => window.__app.getState().thumbs[id] !== t, [id0, thumb0], { timeout: 30000 }).catch(() => {});
  const thumb1 = await app((id) => window.__app.getState().thumbs[id], id0);
  check('補正した RAW のサムネイルが作り直される', thumb1 && thumb1 !== thumb0);
  // 100% 表示：全画素で展開した 16bit のデータを GPU に載せて描く
  const t3 = Date.now();
  await app(() => window.__app.setState({ zoom: 1, zoomCenter: { x: 0.5, y: 0.5 } }));
  await page.waitForFunction(() => { const c = document.querySelector('.single-pane canvas.photo'); const st = window.__app.canvasStats(); return c && st && st.mean[1] > 1 && !document.querySelector('.viewer-loading, .loading'); }, null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(6000);
  const z = await app(() => { const st = window.__app.canvasStats(); return st ? { w: st.width, h: st.height, g: st.mean[1] } : null; });
  check('RAW を 100% で表示できる（全画素の 16bit のデータ）', z && z.g > 10 && z.g < 245, `${z ? `${z.w}×${z.h} 明るさ ${z.g.toFixed(0)}` : '描けず'}（${((Date.now() - t3) / 1000).toFixed(1)} 秒）`);
  await app(() => window.__app.setState({ zoom: 'fit' }));
  await page.waitForTimeout(800);
  // 書き出し（ZIP、JPEG 長辺 2048）。受け取ったファイルは確かめるだけで保存しない
  await page.keyboard.press('Control+Shift+e');
  await page.locator('.export-modal').waitFor();
  await page.locator('.export-modal label', { hasText: 'ZIP でダウンロード' }).locator('input').check();
  const form = page.locator('.export-modal .form-grid');
  await form.locator('select').nth(1).selectOption('long');
  await form.locator('input[type=number]').first().fill('2048');
  const t2 = Date.now();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.locator('.export-modal .btn.primary').click()]);
  const zipped = unzipSync(new Uint8Array(await fs.readFile(await dl.path())));
  const [name, bytes] = Object.entries(zipped)[0] ?? [];
  const dims = bytes ? await app(async (b) => { const bmp = await createImageBitmap(new Blob([new Uint8Array(b)])); return [bmp.width, bmp.height]; }, [...bytes]) : [0, 0];
  const exifOk = bytes ? Buffer.from(bytes.subarray(0, 8192)).toString('latin1').includes('Canon') : false;
  // 書き出しの既定は「著作権情報だけ残す」なので、カメラ名は入らない（入っていれば知らせるだけ）
  check('RAW を JPEG（長辺 2048）に書き出せる', Math.max(...dims) === 2048, `${name} ${dims.join('×')} ${bytes ? Math.round(bytes.length / 1024) : 0}KB 撮影情報 ${exifOk ? 'あり' : 'なし'}（${((Date.now() - t2) / 1000).toFixed(1)} 秒）`);
  check('コンソールにエラーが出ていない', errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
} finally {
  server.kill();
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(server.pid), '/f', '/t'], { stdio: 'ignore' });
}
console.log(`結果: ${ok}/${ok + ng} 合格`);
process.exit(ng ? 1 : 0);
