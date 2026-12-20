// 画面操作の自動検証。ビルド済みのアプリを vite preview で配信し、インストール済みの Chrome で操作する。
// 使い方: npm run build && node tests/e2e.mjs   （DEV=1 で開発サーバーを対象にする）
import { chromium } from 'playwright-core';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import UTIF from 'utif';

const OUT = process.env.E2E_OUT || 'e2e-out';
const PORT = 4175;
const BASE = `http://localhost:${PORT}/?debug`;
await fs.mkdir(OUT, { recursive: true });

const server = spawn('npx', process.env.DEV ? ['vite', '--port', String(PORT), '--strictPort'] : ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
  shell: true,
  stdio: 'ignore',
});
const stopServer = () => {
  try {
    execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: 'ignore' });
  } catch {
    server.kill();
  }
};

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

let browser;
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://localhost:${PORT}/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  browser = await chromium.launch({ channel: 'chrome', headless: !process.env.HEADED, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11'] });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  const consoleMsgs = [];
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && consoleMsgs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => consoleMsgs.push(`[pageerror] ${e.message}`));
  page.on('response', (r) => r.status() >= 400 && consoleMsgs.push(`[http ${r.status()}] ${r.url()}`));

  const app = (fn, arg) => page.evaluate(fn, arg);
  const st = () => app(() => {
    const s = window.__app.getState();
    return { view: s.view, order: s.order, activeId: s.activeId, selection: s.selection, photos: s.photos, zoom: s.zoom, clipWarn: s.clipWarn, history: Object.fromEntries(Object.entries(s.history).map(([k, v]) => [k, { n: v.entries.length, index: v.index }])), exportProgress: s.exportProgress, thumbs: Object.keys(s.thumbs).length, permission: s.permission, sessions: s.sessions.length };
  });
  const waitFor = (fn, arg, timeout = 30000) => page.waitForFunction(fn, arg, { timeout });

  await page.goto(BASE);
  await waitFor(() => window.__app && window.__app.getState().ready);
  check('起動して、空の状態の案内が出る', await page.locator('.empty-state h2').isVisible());

  // 合成写真を用意する（横長の風景・縦長・透明のある PNG）
  const make = (kind) =>
    app(async (kind) => {
      const [W, H] = kind === 'portrait' ? [1800, 2400] : kind === 'png' ? [800, 600] : [3000, 2000];
      const c = new OffscreenCanvas(W, H);
      const g = c.getContext('2d');
      if (kind === 'png') {
        g.clearRect(0, 0, W, H);
        g.fillStyle = 'rgba(220,40,40,0.8)';
        g.beginPath();
        g.arc(400, 300, 200, 0, Math.PI * 2);
        g.fill();
      } else {
        const sky = g.createLinearGradient(0, 0, 0, H * 0.5);
        sky.addColorStop(0, 'rgb(236,242,250)');
        sky.addColorStop(1, 'rgb(150,190,235)');
        g.fillStyle = sky;
        g.fillRect(0, 0, W, H * 0.5);
        g.fillStyle = 'rgb(60,70,55)';
        g.fillRect(0, H * 0.5, W, H * 0.5);
        ['#c33', '#3a3', '#36c', '#e0ac8a'].forEach((col, i) => {
          g.fillStyle = col;
          g.fillRect(W * 0.1 + i * W * 0.2, H * 0.6, W * 0.12, H * 0.15);
        });
        for (let i = 0; i < 16; i++) {
          const v = Math.round((i / 15) * 255);
          g.fillStyle = `rgb(${v},${v},${v})`;
          g.fillRect(W * 0.1 + i * (W * 0.05), H * 0.82, W * 0.05, H * 0.08);
        }
        g.fillStyle = '#fff';
        g.font = `${H * 0.08}px sans-serif`;
        g.fillText(kind === 'portrait' ? 'PORTRAIT ↑' : 'TOP ↑', W * 0.05, H * 0.12);
      }
      const blob = await c.convertToBlob({ type: kind === 'png' ? 'image/png' : 'image/jpeg', quality: 0.92 });
      const b = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
      return btoa(s);
    }, kind);
  const files = [];
  for (const [kind, name] of [['landscape', 'a_landscape.jpg'], ['portrait', 'b_portrait.jpg'], ['png', 'c_alpha.png']]) {
    const f = path.join(OUT, name);
    await fs.writeFile(f, Buffer.from(await make(kind), 'base64'));
    files.push(f);
  }
  // TIFF（UTIF で作る、800×500 のグラデーション）
  {
    const W = 800;
    const H = 500;
    const rgba = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = (x / W) * 255;
      rgba[i + 1] = (y / H) * 255;
      rgba[i + 2] = 128;
      rgba[i + 3] = 255;
    }
    const f = path.join(OUT, 'd_tiff.tif');
    await fs.writeFile(f, Buffer.from(UTIF.encodeImage(rgba, W, H)));
    files.push(f);
  }
  try {
    await fs.access('test-assets/sample.jpg');
    files.push('test-assets/sample.jpg');
  } catch {}

  await page.setInputFiles('input[type=file][accept*="tiff"]', files);
  await waitFor((n) => window.__app.getState().order.length === n, files.length);
  check(`${files.length}枚を読み込んでグリッドに並ぶ`, (await page.locator('.grid-cell').count()) === files.length);
  await waitFor((n) => Object.keys(window.__app.getState().thumbs).length === n, files.length, 60000);
  check('サムネイルがすべて作られる（JPEG・PNG・TIFF）', true);
  let s = await st();
  const ids = s.order;
  const dims = ids.map((id) => `${s.photos[id].name}:${s.photos[id].width}×${s.photos[id].height}`);
  check('元画像の大きさが記録される', ids.every((id) => s.photos[id].width > 0), dims.join(' '));
  await page.screenshot({ path: path.join(OUT, 'p1-grid.png') });

  // 編集表示へ
  await page.locator('.grid-cell').first().dblclick();
  await waitFor(() => window.__app.getState().view === 'edit');
  await page.waitForTimeout(800);
  const base = await app(() => window.__app.canvasStats());
  check('ダブルクリックで編集表示になり、写真が表示される', base && base.width > 0, JSON.stringify(base));

  // ハイライト ±100・シャドウ ±100：効く範囲だけが動き、明るい順は入れ替わらない。
  // 下の16段の灰色の帯で確かめる。履歴を増やさないよう、試し表示（previewEdit）で描く
  {
    const wedge = () =>
      app(() => {
        const c = document.querySelector('.single-pane canvas.photo');
        const o = new OffscreenCanvas(c.width, c.height);
        const g = o.getContext('2d');
        g.drawImage(c, 0, 0);
        const at = (x, y) => g.getImageData(Math.round(c.width * x), Math.round(c.height * y), 1, 1).data[1];
        // 16段の灰色の帯と、空の上（明るい）・中ほど・下（青、明るさ 0.75 ほど）
        return [...Array.from({ length: 16 }, (_, i) => at(0.1 + (i + 0.5) * 0.05, 0.86)), at(0.7, 0.03), at(0.7, 0.25), at(0.7, 0.45)];
      });
    const w0 = await wedge();
    const withHighlights = async (v) => {
      await app((v) => {
        const s = window.__app.getState();
        const e = s.photos[s.activeId].edit;
        window.__app.setState({ previewEdit: { ...e, light: { ...e.light, highlights: v } } });
      }, v);
      await page.waitForTimeout(600);
      return wedge();
    };
    const w1 = await withHighlights(-100);
    const w2 = await withHighlights(100);
    const withShadows = async (v) => {
      await app((v) => {
        const s = window.__app.getState();
        const e = s.photos[s.activeId].edit;
        window.__app.setState({ previewEdit: { ...e, light: { ...e.light, shadows: v } } });
      }, v);
      await page.waitForTimeout(600);
      return wedge();
    };
    const w3 = await withShadows(100);
    const w4 = await withShadows(-100);
    const withWhites = async (v) => {
      await app((v) => {
        const s = window.__app.getState();
        const e = s.photos[s.activeId].edit;
        window.__app.setState({ previewEdit: { ...e, light: { ...e.light, whites: v } } });
      }, v);
      await page.waitForTimeout(600);
      return wedge();
    };
    const w5 = await withWhites(100);
    const w6 = await withWhites(-100);
    const withBlacks = async (v) => {
      await app((v) => {
        const s = window.__app.getState();
        const e = s.photos[s.activeId].edit;
        window.__app.setState({ previewEdit: { ...e, light: { ...e.light, blacks: v } } });
      }, v);
      await page.waitForTimeout(600);
      return wedge();
    };
    const w7 = await withBlacks(100);
    const w8 = await withBlacks(-100);
    // 色温度：中間の灰色はしっかり青く・黄色くなり、白に近いほど色づきが弱く、白は白のまま（JPEG の色温度の動きを測って合わせた形）
    const rgbAt = (pts) =>
      app((pts) => {
        const c = document.querySelector('.single-pane canvas.photo');
        const o = new OffscreenCanvas(c.width, c.height);
        const g = o.getContext('2d');
        g.drawImage(c, 0, 0);
        return pts.map(([x, y]) => [...g.getImageData(Math.round(c.width * x), Math.round(c.height * y), 1, 1).data.slice(0, 3)]);
      }, pts);
    // 灰色の帯の 8 段目（中間）・14 段目（白に近い）・15 段目（白）
    const wbPts = [8, 14, 15].map((i) => [0.1 + (i + 0.5) * 0.05, 0.86]);
    const withTemp = async (v) => {
      await app((v) => {
        const s = window.__app.getState();
        const e = s.photos[s.activeId].edit;
        window.__app.setState({ previewEdit: { ...e, color: { ...e.color, temp: v } } });
      }, v);
      await page.waitForTimeout(600);
      return rgbAt(wbPts);
    };
    const tCool = await withTemp(-30);
    const tWarm = await withTemp(30);
    // ソフトフォーカス（レンズ風）：灰色の帯の 8 段目と 9 段目の境目のすぐ両側
    const edge = () =>
      app(() => {
        const c = document.querySelector('.single-pane canvas.photo');
        const o = new OffscreenCanvas(c.width, c.height);
        const g = o.getContext('2d');
        g.drawImage(c, 0, 0);
        const at = (x) => g.getImageData(Math.round(c.width * x), Math.round(c.height * 0.86), 1, 1).data[1];
        return [at(0.494), at(0.506)];
      });
    await app(() => window.__app.setState({ previewEdit: null }));
    await page.waitForTimeout(400);
    const sf0 = await edge();
    await app(() => {
      const s = window.__app.getState();
      const e = s.photos[s.activeId].edit;
      window.__app.setState({ previewEdit: { ...e, effects: { ...e.effects, softFocus: 100 } } });
    });
    await page.waitForTimeout(600);
    const sf1 = await edge();
    const wSoft = await wedge();
    check(
      '色温度 ±30：中間の灰色はしっかり色づき、白に近いほど色づきが弱く、白は白のまま',
      tCool[0][2] - tCool[0][0] > 45 && tCool[1][2] - tCool[1][0] < 25 && tCool[2].every((v) => v >= 254) && tWarm[0][0] - tWarm[0][2] > 35 && tWarm[2].every((v) => v >= 254),
      `−30：中間 ${tCool[0]}・白に近い ${tCool[1]}・白 ${tCool[2]}、+30：中間 ${tWarm[0]}・白 ${tWarm[2]}`,
    );
    await app(() => window.__app.setState({ previewEdit: null }));
    await page.waitForTimeout(300);
    const ordered = (w) => w.slice(0, 16).every((v, i) => i === 0 || v >= w[i - 1] - 2);
    check(
      'ハイライト −100（JPEG の動きを測って合わせた形）：明るい空と白に近い所が下がり（白も少し下がる）、暗い所はほとんど動かず、明るい順は入れ替わらない',
      ordered(w1) && w1[16] < w0[16] - 8 && w1[14] < w0[14] - 8 && w1[15] < w0[15] - 5 && Math.abs(w1[2] - w0[2]) <= 3,
      `元 ${[2, 5, 9, 12, 14, 15, 16, 17].map((i) => w0[i]).join(',')} → ${[2, 5, 9, 12, 14, 15, 16, 17].map((i) => w1[i]).join(',')}`,
    );
    check(
      'ハイライト ＋100（JPEG の動きを測って合わせた形）：明るい空と中間から上が明るくなり、暗い所はほとんど動かず、明るい順は入れ替わらない',
      ordered(w2) && w2[16] > w0[16] + 5 && w2[12] > w0[12] + 5 && Math.abs(w2[2] - w0[2]) <= 3,
      `元 ${[2, 5, 9, 12, 14, 15, 16, 17].map((i) => w0[i]).join(',')} → ${[2, 5, 9, 12, 14, 15, 16, 17].map((i) => w2[i]).join(',')}`,
    );
    check(
      '白レベル ±100（JPEG の動きを測って合わせた形）：＋では中間から上が大きく明るくなって白に寄り、−では明るい所が下がるが真っ白は白のまま、暗い所はほとんど動かない',
      ordered(w5) && ordered(w6) && w5[9] > w0[9] + 25 && w5[15] >= 254 && w6[13] < w0[13] - 15 && w6[15] >= 250 && Math.abs(w6[5] - w0[5]) <= 6,
      `元 ${[5, 9, 11, 13, 15, 16].map((i) => w0[i]).join(',')} → ＋100 ${[5, 9, 11, 13, 15, 16].map((i) => w5[i]).join(',')}／−100 ${[5, 9, 11, 13, 15, 16].map((i) => w6[i]).join(',')}`,
    );
    check(
      '黒レベル ±100（JPEG の動きを測って合わせた形）：＋では暗い所が持ち上がり（黒は黒のまま）、−では暗い所が黒につぶれ中間も下がる。明るい所はあまり動かない',
      ordered(w7) && ordered(w8) && w7[1] > w0[1] + 5 && w7[3] > w0[3] + 10 && Math.abs(w7[12] - w0[12]) <= 6 && w8[2] === 0 && w8[5] < w0[5] - 30 && w8[12] > 180,
      `元 ${[0, 1, 2, 3, 5, 12].map((i) => w0[i]).join(',')} → ＋100 ${[0, 1, 2, 3, 5, 12].map((i) => w7[i]).join(',')}／−100 ${[0, 1, 2, 3, 5, 12].map((i) => w8[i]).join(',')}`,
    );
    check(
      'シャドウ ±100 で暗い所（暗いまとまりの中の明るめの所も）が上下し、明るい空は動かず、黒は黒のままで明るい順も入れ替わらない',
      ordered(w3) && ordered(w4) && w3[0] <= 3 && w4[0] <= 3 && w3[2] > w0[2] + 8 && w4[2] < w0[2] - 5 && Math.abs(w3[16] - w0[16]) <= 3 && Math.abs(w4[16] - w0[16]) <= 3,
      `元 ${[0, 1, 2, 3, 4, 5, 6, 16].map((i) => w0[i]).join(',')} → ＋100 ${[0, 1, 2, 3, 4, 5, 6, 16].map((i) => w3[i]).join(',')}／−100 ${[0, 1, 2, 3, 4, 5, 6, 16].map((i) => w4[i]).join(',')}`,
    );
    check(
      'ソフトフォーカス 100（レンズ風）：明暗の境目がなだらかになり（境目のすぐ両側の差が縮む）、明るい順は保たれる',
      sf1[1] - sf1[0] < (sf0[1] - sf0[0]) * 0.75 && ordered(wSoft),
      `境目の両側 ${sf0.join(',')} → ${sf1.join(',')}、帯 ${w0.slice(0, 16).join(',')} → ${wSoft.slice(0, 16).join(',')}`,
    );
  }

  const setNum = async (label, value) => {
    const input = page.locator('.slider', { has: page.locator(`label:text-is("${label}")`) }).locator('.slider-num');
    await input.click();
    await input.fill(String(value));
    await input.press('Enter');
    await page.evaluate(() => document.activeElement?.blur());
  };
  await setNum('露光量', 1);
  await page.waitForTimeout(400);
  const brighter = await app(() => window.__app.canvasStats());
  s = await st();
  check('露光量 +1 で明るくなる', brighter.mean[1] > base.mean[1] + 10, `G ${base.mean[1].toFixed(1)}→${brighter.mean[1].toFixed(1)}`);
  check('補正が保存用の状態に入り、履歴が残る', s.photos[ids[0]].edit.light.exposure === 1 && s.history[ids[0]]?.n === 2);

  await page.keyboard.press('Control+z');
  s = await st();
  check('Ctrl+Z で取り消せる', s.photos[ids[0]].edit.light.exposure === 0);
  await page.keyboard.press('Control+Shift+z');
  s = await st();
  check('Ctrl+Shift+Z でやり直せる', s.photos[ids[0]].edit.light.exposure === 1);

  // コピー＆ペースト
  await page.keyboard.press('Control+c');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Control+v');
  s = await st();
  check('Ctrl+C → 次の写真で Ctrl+V で設定が写る', s.photos[ids[1]].edit.light.exposure === 1);

  // 同期（Ctrl+A → 同期… → 露光量だけ）
  await setNum('コントラスト', 30);
  await page.keyboard.press('Control+a');
  await page.locator('button:has-text("同期…")').click();
  await page.locator('.modal button:has-text("すべて解除")').click();
  await page.locator('.items-item', { hasText: 'コントラスト' }).locator('input').check();
  await page.locator('.modal .btn.primary').click();
  s = await st();
  check('同期で選択中の全写真にコントラストが写る', ids.every((id) => s.photos[id].edit.light.contrast === 30));
  check('同期した項目以外は変わらない', s.photos[ids[2]].edit.light.exposure === 0);
  await page.keyboard.press('Control+z');
  s = await st();
  check('複数枚への同期を Ctrl+Z 一回で取り消せる', ids.filter((id) => id !== s.activeId).every((id) => s.photos[id].edit.light.contrast === 0), ids.map((id) => s.photos[id].edit.light.contrast).join(','));
  await page.keyboard.press('Control+Shift+z');

  // 自動同期
  await page.locator('label.switch input').check();
  await setNum('自然な彩度', 20);
  s = await st();
  check('自動同期オンで、動かした項目が選択中の全写真に入る', ids.every((id) => s.photos[id].edit.color.vibrance === 20));
  await page.locator('label.switch input').uncheck();

  // 1枚だけ選び直してプリセット
  await page.locator('.film-item').nth(2).click();
  await page.keyboard.press('Shift+P');
  await page.locator('.preset-item', { hasText: '白黒' }).click();
  s = await st();
  check('プリセット「白黒」を適用できる（含めた項目だけ上書き）', s.photos[ids[2]].edit.color.monochrome === true && s.photos[ids[2]].edit.color.vibrance === 20);
  await page.keyboard.press('e');

  // 自動・白黒・かすみの除去・周辺光量補正・粒子・シャープ・ノイズ軽減（5枚目の見本写真。無ければ最後の写真）
  const p2 = Math.min(4, files.length - 1);
  await page.locator('.film-item').nth(p2).click();
  await app((id) => window.__app.editing.resetEdits([id]), ids[p2]);
  await page.waitForTimeout(800);
  const imgStats = () =>
    app(() => {
      const c = document.querySelector('.single-pane canvas.photo');
      const w = c.width;
      const h = c.height;
      const o = new OffscreenCanvas(w, h);
      const g = o.getContext('2d');
      g.drawImage(c, 0, 0);
      const d = g.getImageData(0, 0, w, h).data;
      const L = new Float32Array(w * h);
      let sum = 0, sq = 0, hi = 0, lo = 0, chroma = 0, corner = 0, cn = 0, center = 0, ce = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        L[y * w + x] = l;
        sum += l;
        sq += l * l;
        const mx = Math.max(d[i], d[i + 1], d[i + 2]);
        const mn = Math.min(d[i], d[i + 1], d[i + 2]);
        if (mn >= 250) hi++;
        if (mx <= 5) lo++;
        chroma += mx - mn;
        if (x < w * 0.08 && y < h * 0.08) { corner += l; cn++; }
        if (Math.abs(x - w / 2) < w * 0.1 && Math.abs(y - h / 2) < h * 0.1) { center += l; ce++; }
      }
      let lap = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const k = y * w + x;
        lap += Math.abs(4 * L[k] - L[k - 1] - L[k + 1] - L[k - w] - L[k + w]);
      }
      // 局所的なコントラスト：32px 四方ごとの明るさの標準偏差の平均
      let local = 0;
      let blocks = 0;
      for (let by = 0; by + 32 <= h; by += 32) for (let bx = 0; bx + 32 <= w; bx += 32) {
        let s1 = 0, s2 = 0;
        for (let y = by; y < by + 32; y++) for (let x = bx; x < bx + 32; x++) {
          const l = L[y * w + x];
          s1 += l;
          s2 += l * l;
        }
        const m = s1 / 1024;
        local += Math.sqrt(Math.max(0, s2 / 1024 - m * m));
        blocks++;
      }
      // 明るい側の 1% の明るさ
      const hist = new Uint32Array(256);
      for (const l of L) hist[Math.min(255, Math.round(l))]++;
      let acc = 0;
      let p99 = 255;
      for (let v = 255; v >= 0; v--) {
        acc += hist[v];
        if (acc >= L.length * 0.01) {
          p99 = v;
          break;
        }
      }
      const n = w * h;
      const mean = sum / n;
      return { mean, p99, std: Math.sqrt(sq / n - mean * mean), local: local / blocks, hi: hi / n, lo: lo / n, chroma: chroma / n, corner: corner / cn, center: center / ce, lap: lap / ((w - 2) * (h - 2)) };
    });
  const fmt = (o) => Object.entries(o).map(([k, v]) => `${k} ${v < 1 ? v.toFixed(4) : v.toFixed(1)}`).join(', ');
  const settle = () => page.waitForTimeout(500);

  const notInVersion = await app(() =>
    ['カーブ', 'カラーミキサー', 'カラーグレーディング'].map((t) => {
      const b = [...document.querySelectorAll('.right-panel button')].find((x) => x.textContent.trim() === t);
      return b ? (b.disabled ? b.title : '押せる') : 'なし';
    }),
  );
  check('作らない機能（カーブ・カラーミキサー・カラーグレーディング）はボタンだけ置いて押せない', notInVersion.every((t) => t === 'この版では使えません'), notInVersion.join(','));

  const b0 = await imgStats();
  await setNum('かすみの除去', 100);
  await settle();
  const dzP = await imgStats();
  check(
    'かすみの除去 +100：局所的なコントラスト（明るさとの比）と色の濃さが上がり、白飛び・黒つぶれはほとんど増えない',
    dzP.local / dzP.mean > (b0.local / b0.mean) * 1.1 && dzP.chroma > b0.chroma && dzP.hi <= b0.hi + 0.01 && dzP.lo <= b0.lo + 0.01,
    `前 ${fmt({ local: b0.local / b0.mean, chroma: b0.chroma, hi: b0.hi, lo: b0.lo })} → 後 ${fmt({ local: dzP.local / dzP.mean, chroma: dzP.chroma, hi: dzP.hi, lo: dzP.lo })}`,
  );
  await setNum('かすみの除去', -100);
  await settle();
  const dzN = await imgStats();
  check(
    'かすみの除去 −100：明るくなり、コントラストが下がり、色が淡くなる',
    dzN.mean > b0.mean + 10 && dzN.std < b0.std * 0.85 && dzN.local < b0.local && dzN.chroma < b0.chroma,
    `前 ${fmt({ mean: b0.mean, std: b0.std, local: b0.local, chroma: b0.chroma })} → 後 ${fmt({ mean: dzN.mean, std: dzN.std, local: dzN.local, chroma: dzN.chroma })}`,
  );
  await setNum('かすみの除去', 0);

  // 露光量（JPEG の露光量の動きを測って合わせた形）：明るい所はなだらかに白へ近づく。−1 段では白に近い所はほぼ残り、−2 段では白も下がる
  await setNum('露光量', 2);
  await settle();
  const ev2 = await imgStats();
  await setNum('露光量', -1);
  await settle();
  const evm1 = await imgStats();
  await setNum('露光量', -2);
  await settle();
  const evm2 = await imgStats();
  await setNum('露光量', 0);
  check(
    '露光量 ±2：中間が大きく明るく・暗くなり、＋でも白飛びは少し増える程度。−1 では白に近い所はほぼ残り、−2 では白も下がる',
    ev2.mean > b0.mean + 30 && ev2.hi <= b0.hi + 0.06 && evm2.mean < b0.mean - 30 && evm1.p99 >= b0.p99 * 0.88 && evm2.p99 < b0.p99 * 0.85,
    `+2 ${fmt({ mean: ev2.mean, hi: ev2.hi })}、−1 ${fmt({ p99: evm1.p99 })}、−2 ${fmt({ mean: evm2.mean, p99: evm2.p99 })}（前 ${fmt({ mean: b0.mean, hi: b0.hi, p99: b0.p99 })}）`,
  );

  await page.locator('.right-panel .panel-buttons button', { hasText: /^自動$/ }).click();
  await waitFor((id) => Object.values(window.__app.getState().photos[id].edit.light).some((v) => v !== 0), ids[p2]);
  s = await st();
  const autoLight = s.photos[ids[p2]].edit.light;
  await page.keyboard.press('Control+z');
  s = await st();
  check('「自動」でライトが自動で設定され、Ctrl+Z 一回で戻せる', Object.values(s.photos[ids[p2]].edit.light).every((v) => v === 0), JSON.stringify(autoLight));

  // ホワイトバランスの「自動」：色温度・色かぶり補正が穏やかな値になり、写真が真っ白にならない（以前は明るい写真で −100・−100 を選んでいた）
  await page.locator('.wb-row select').selectOption('auto');
  await waitFor((id) => window.__app.getState().photos[id].edit.color.wbMode === 'auto', ids[p2]);
  await settle();
  s = await st();
  const autoWb = s.photos[ids[p2]].edit.color;
  const awb = await imgStats();
  await page.keyboard.press('Control+z');
  await settle();
  check(
    'ホワイトバランスの「自動」：色温度・色かぶり補正が穏やかな値になり、写真が真っ白にならない',
    Math.abs(autoWb.temp) <= 40 && Math.abs(autoWb.tint) <= 40 && awb.mean < 235 && Math.abs(awb.mean - b0.mean) < 40,
    `色温度 ${autoWb.temp}・色かぶり補正 ${autoWb.tint}、明るさ ${b0.mean.toFixed(1)} → ${awb.mean.toFixed(1)}`,
  );

  // モザイク：M キーで入り、写真の上をドラッグして塗る。塗りつぶしは指定した色になり、Ctrl+Z で 1 筆ずつ戻せる
  {
    await page.keyboard.press('m');
    await waitFor(() => window.__app.getState().view === 'redact');
    const panelOk = (await page.locator('.right-panel .panel-title', { hasText: 'モザイク' }).count()) === 1;
    const box = await page.locator('.single-pane canvas.photo').boundingBox();
    const drag = async (x0, y0, x1, y1) => {
      await page.mouse.move(box.x + box.width * x0, box.y + box.height * y0);
      await page.mouse.down();
      for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + box.width * (x0 + ((x1 - x0) * i) / 6), box.y + box.height * (y0 + ((y1 - y0) * i) / 6));
      await page.mouse.up();
    };
    await drag(0.25, 0.3, 0.45, 0.3);
    await page.locator('.right-panel .btn', { hasText: '塗りつぶし' }).click();
    await page.locator('.redact-swatch[title="白"]').click();
    await drag(0.7, 0.6, 0.72, 0.6);
    await settle();
    s = await st();
    const strokes = s.photos[ids[p2]].edit.redact.strokes;
    const fillPx = await app(() => {
      const c = document.querySelector('.single-pane canvas.photo');
      const o = new OffscreenCanvas(c.width, c.height);
      o.getContext('2d').drawImage(c, 0, 0);
      return [...o.getContext('2d').getImageData(Math.round(c.width * 0.71), Math.round(c.height * 0.6), 1, 1).data.slice(0, 3)];
    });
    await page.keyboard.press('Control+z');
    s = await st();
    const afterUndo = s.photos[ids[p2]].edit.redact.strokes.length;
    await page.keyboard.press('Escape');
    await waitFor(() => window.__app.getState().view === 'edit');
    check(
      'モザイク：M で入り、ドラッグで塗れる。塗りつぶしは指定した色（白）になり、Ctrl+Z で 1 筆戻り、Esc で編集へ戻る',
      panelOk && strokes.length === 2 && strokes[0].kind === 'mosaic' && strokes[1].kind === 'fill' && fillPx.every((v) => v >= 252) && afterUndo === 1,
      `筆 ${strokes.map((x) => x.kind).join(',')}、塗りつぶしの所 ${fillPx.join(',')}、取り消し後 ${afterUndo} 筆`,
    );
    // 後の確認に影響しないよう消しておく
    await app((id) => window.__app.editing.updateEdits([id], (e) => ({ ...e, redact: { ...e.redact, strokes: [] } }), 'モザイクをすべて消す'), ids[p2]);
    await settle();
  }

  await page.locator('.right-panel .panel-buttons button', { hasText: '白黒' }).click();
  await settle();
  const mono = await imgStats();
  const vibDisabled = await page.locator('.slider.is-disabled', { has: page.locator('label:text-is("自然な彩度")') }).count();
  check('「白黒」で無彩色になり、自然な彩度・彩度は使えなくなる', mono.chroma < 1.5 && vibDisabled === 1, `色の差 ${mono.chroma.toFixed(2)}`);
  await page.locator('.right-panel .panel-buttons button', { hasText: '白黒' }).click();

  await page.locator('.slider-group', { has: page.locator('label:text-is("周辺光量補正")') }).locator('.disclosure').click();
  const sub = await page.locator('.slider', { has: page.locator('label:text-is("中心点")') }).isVisible();
  await setNum('周辺光量補正', -80);
  await settle();
  const vig = await imgStats();
  check(
    '周辺光量補正 −80：四隅が暗くなり、中央はほとんど変わらない（詳細の「中心点」なども開ける）',
    sub && vig.corner < b0.corner - 15 && Math.abs(vig.center - b0.center) < 4,
    `四隅 ${b0.corner.toFixed(1)}→${vig.corner.toFixed(1)}、中央 ${b0.center.toFixed(1)}→${vig.center.toFixed(1)}`,
  );

  await setNum('シャープ', 120);
  await settle();
  const sh = await imgStats();
  // ぼかし（周辺光量補正の詳細にも「ぼかし」があるので、詳細の中ではないほうを使う）
  const setBlur = async (value) => {
    const input = page.locator('.slider-group > .slider', { has: page.locator('label:text-is("ぼかし")') }).locator('.slider-num');
    await input.click();
    await input.fill(String(value));
    await input.press('Enter');
    await page.evaluate(() => document.activeElement?.blur());
  };
  await setBlur(50);
  await settle();
  const bl50 = await imgStats();
  await setBlur(100);
  await settle();
  const bl100 = await imgStats();
  await setBlur(0);
  await setNum('シャープ', 0);
  await setNum('ノイズ軽減', 100);
  await setNum('カラーノイズ軽減', 100);
  await settle();
  const nr = await imgStats();
  await setBlur(100);
  await settle();
  const nrbl = await imgStats();
  await setBlur(0);
  s = await st();
  check(
    'ぼかしでシャープの効きすぎを和らげられ、明るさは変わらない（ノイズ軽減と一緒でも効く）',
    bl50.lap < sh.lap * 0.75 && bl100.lap < bl50.lap * 0.7 && Math.abs(bl100.mean - sh.mean) < 1.5 && nrbl.lap < nr.lap * 0.8 && s.photos[ids[p2]].edit.detail.blur === 0,
    `細部の量 シャープ ${sh.lap.toFixed(2)} → ぼかし50 ${bl50.lap.toFixed(2)}、100 ${bl100.lap.toFixed(2)}／ノイズ軽減 ${nr.lap.toFixed(2)} → ぼかし100 ${nrbl.lap.toFixed(2)}`,
  );
  await setNum('粒子', 60);
  await settle();
  const gr = await imgStats();
  check(
    'シャープで細部が強まり、ノイズ軽減で弱まり、粒子で細かな凹凸が加わる',
    sh.lap > vig.lap * 1.15 && nr.lap < vig.lap * 0.9 && gr.lap > nr.lap * 1.3,
    `細部の量 ${vig.lap.toFixed(2)} → シャープ ${sh.lap.toFixed(2)}、ノイズ軽減 ${nr.lap.toFixed(2)}、粒子 ${gr.lap.toFixed(2)}`,
  );
  // 書き出しでも使われるよう、控えめな値にしておく
  await setNum('粒子', 20);
  await setNum('ノイズ軽減', 30);
  await setNum('カラーノイズ軽減', 30);
  await setBlur(20);
  await setNum('シャープ', 50);
  await setNum('かすみの除去', 30);
  await page.screenshot({ path: path.join(OUT, 'p2-edit.png') });

  // 切り抜き（1枚目）：1:1 → 角度 10 → 確定
  await page.locator('.film-item').nth(0).click();
  await page.keyboard.press('c');
  await waitFor(() => window.__app.getState().view === 'crop');
  await page.locator('.crop-row select').first().selectOption('1:1');
  await setNum('角度', 10);
  s = await st();
  const g0 = s.photos[ids[0]].edit.geometry;
  const p0 = s.photos[ids[0]];
  const ratio = (g0.crop.w * p0.width) / (g0.crop.h * p0.height);
  check('縦横比 1:1 と角度 10° を設定できる', Math.abs(ratio - 1) < 0.01 && g0.angle === 10, `比率 ${ratio.toFixed(3)}、角度 ${g0.angle}`);
  await page.screenshot({ path: path.join(OUT, 'p1-crop.png') });
  await page.keyboard.press('Enter');
  s = await st();
  check('Enter で切り抜きを確定して編集表示に戻る', s.view === 'edit');

  // 2枚目を右に回転
  await page.locator('.film-item').nth(1).click();
  await page.keyboard.press('Control+]');
  s = await st();
  check('Ctrl+] で右に90度回転', s.photos[ids[1]].edit.geometry.rotate90 === 1);

  // 表示まわり
  await page.keyboard.press('j');
  s = await st();
  check('J で白飛び・黒つぶれの警告を切替', s.clipWarn === true);
  await page.keyboard.press('j');
  await page.keyboard.press('z');
  await page.waitForTimeout(1200);
  s = await st();
  check('Z で100%表示', s.zoom === 1);
  await page.screenshot({ path: path.join(OUT, 'p1-zoom.png') });
  // さらに拡大：ホイール4目盛りで200%（画素は四角のまま）、長押ししてから右へ250pxで400%、Ctrl+－で全体まで
  {
    const vb = await page.locator('.single-pane').boundingBox();
    const cx = vb.x + vb.width / 2;
    const cy = vb.y + vb.height / 2;
    await page.mouse.move(cx, cy);
    const wheelZ = [];
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(150);
      wheelZ.push(Math.round((await st()).zoom * 100));
    }
    await page.waitForTimeout(650);
    const z2 = (await st()).zoom;
    const pix = await app(() => document.querySelector('.single-pane canvas.photo').style.imageRendering);
    await page.mouse.down();
    await page.waitForTimeout(500);
    for (let i = 1; i <= 10; i++) await page.mouse.move(cx + i * 25, cy);
    await page.mouse.up();
    await page.waitForTimeout(800);
    const z4 = (await st()).zoom;
    const keyZ = [];
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Control+Minus');
      keyZ.push((await st()).zoom);
      if (keyZ.at(-1) === 'fit') break;
    }
    const fitZ = await app(() => window.__app.getState().fitZoom);
    await page.waitForTimeout(300);
    const zf = (await st()).zoom;
    await page.keyboard.press('Control+Equal');
    await page.waitForTimeout(300);
    check(
      '拡大・縮小できる（ホイール・長押ししてから左右にドラッグ・Ctrl+＋／－。全体表示〜1600%、Ctrl+－ では 50% などを通って全体表示まで）',
      wheelZ.join() === '119,141,168,200' && z2 === 2 && pix === 'pixelated' && z4 === 4 && keyZ.slice(0, 4).join() === '3,2,1.5,1' && keyZ.at(-1) === 'fit' && (fitZ >= 0.45 || keyZ.includes(0.5)) && zf === 'fit' && (await st()).zoom === [0.25, 1 / 3, 0.5, 2 / 3, 1].find((v) => v > fitZ * 1.01),
      `ホイール ${wheelZ.join('→')}%（${pix}）→ 長押しドラッグ ${z4} → Ctrl+－ ${keyZ.map((z) => (z === 'fit' ? 'fit' : Math.round(z * 100))).join('→')}（全体表示 ${Math.round(fitZ * 100)}%）→ Ctrl+＋ ${(await st()).zoom}`,
    );
  }
  await page.keyboard.press('z');
  await page.keyboard.press('y');
  await page.waitForTimeout(500);
  check('Y で補正前後を並べる', (await page.locator('.compare-pane').count()) === 2);
  await page.keyboard.press('y');
  await page.keyboard.press('p');
  await page.keyboard.press('3');
  s = await st();
  check('P で採用、3 で星3つ', s.photos[s.activeId].flag === 'pick' && s.photos[s.activeId].rating === 3);
  await page.screenshot({ path: path.join(OUT, 'p1-edit.png') });

  // 書き出し（ZIP、JPEG 長辺 1024、テンプレート名）
  await page.keyboard.press('g');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+Shift+e');
  await page.locator('.export-modal').waitFor();
  await page.locator('.export-modal label', { hasText: 'ZIP でダウンロード' }).locator('input').check();
  const form = page.locator('.export-modal .form-grid');
  await form.locator('select').nth(1).selectOption('long');
  await form.locator('input[type=number]').first().fill('1024');
  await form.locator('select').filter({ hasText: '元のファイル名' }).selectOption('template');
  await form.locator('input.text').last().fill('{name}_{seq:2}');
  await page.screenshot({ path: path.join(OUT, 'p1-export-dialog.png') });
  // 書き出し中は、上の帯の書き出し状況に小さなプログレスバーが出る
  const barSeen = page.waitForSelector('.export-status .export-progress', { timeout: 30000 }).then(() => true, () => false);
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), page.locator('.export-modal .btn.primary').click()]);
  const zipPath = path.join(OUT, 'p1-export.zip');
  await dl.saveAs(zipPath);
  const zipped = unzipSync(new Uint8Array(await fs.readFile(zipPath)));
  const names = Object.keys(zipped).sort();
  check(`ZIP に ${files.length}枚がテンプレートどおりの名前で入る`, names.length === files.length && names[0] === 'a_landscape_01.jpg', names.join(', '));
  const decodeDims = (b64) =>
    app(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes]));
      return [bmp.width, bmp.height];
    }, b64);
  const d0 = await decodeDims(Buffer.from(zipped[names[0]]).toString('base64'));
  check('切り抜き（1:1・10°）が書き出しに反映され、長辺 1024px', d0[0] === 1024 && d0[1] === 1024, d0.join('×'));
  const d1 = await decodeDims(Buffer.from(zipped[names[1]]).toString('base64'));
  check('90度回転が書き出しに反映される（縦長 → 横長）', d1[0] === 1024 && d1[1] === 768, d1.join('×'));
  const jpg0 = Buffer.from(zipped[names[0]]);
  check('JPEG に sRGB プロファイルが埋め込まれる', jpg0.includes(Buffer.from('ICC_PROFILE')));
  s = await st();
  check('書き出し済みの印が付く', ids.every((id) => s.photos[id].exportedAt));
  check('書き出しの進捗が完了になる', s.exportProgress && !s.exportProgress.running && s.exportProgress.ok === files.length, JSON.stringify({ ok: s.exportProgress?.ok, failures: s.exportProgress?.failures }));
  check('書き出し中は書き出し状況にプログレスバーが出て、終わると消える', (await barSeen) && (await page.locator('.export-progress').count()) === 0);

  // 無補正・元のサイズ・PNG の書き出しが元画像と一致する（4枚目の TIFF 以外の PNG で確認）
  await page.locator('.grid-cell').nth(3).click();
  await app(() => window.__app.editing.resetEdits(window.__app.getState().selection));
  await page.keyboard.press('Control+Shift+e');
  await page.locator('.export-modal').waitFor();
  await page.locator('.export-modal .preset-item', { hasText: '元のサイズ PNG' }).click();
  await page.locator('.export-modal label', { hasText: '選択中の写真' }).locator('input').check();
  await page.locator('.export-modal label', { hasText: 'ZIP でダウンロード' }).locator('input').check();
  const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.locator('.export-modal .btn.primary').click()]);
  const zip2 = unzipSync(new Uint8Array(await fs.readFile(await dl2.path())));
  const png = Buffer.from(Object.values(zip2)[0]);
  const tifIdent = await app(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let maxDiff = 0;
    for (let y = 0; y < bmp.height; y++) for (let x = 0; x < bmp.width; x++) {
      const i = (y * bmp.width + x) * 4;
      const exp = [Math.floor((x / 800) * 255), Math.floor((y / 500) * 255), 128];
      for (let k = 0; k < 3; k++) maxDiff = Math.max(maxDiff, Math.abs(d[i + k] - exp[k]));
    }
    return { w: bmp.width, h: bmp.height, maxDiff };
  }, png.toString('base64'));
  check('TIFF を無補正・元のサイズで PNG に変換すると画素が一致する', tifIdent.w === 800 && tifIdent.h === 500 && tifIdent.maxDiff <= 1, JSON.stringify(tifIdent));

  // 書き出しを始めるまでの待ちが長いと何を待っているかが出て、やめられる（フォルダを選ぶ画面が返ってこない場合）
  await app(() => { window.showDirectoryPicker = () => new Promise(() => {}); });
  await page.keyboard.press('Control+Shift+e');
  await page.locator('.export-modal').waitFor();
  await page.locator('.export-modal label', { hasText: 'フォルダ：' }).first().locator('input[type=radio]').check();
  await page.locator('.export-modal .btn.primary').click();
  const waitText = await page.locator('.export-waiting').textContent({ timeout: 5000 }).catch(() => '');
  await page.locator('.export-waiting .link-btn', { hasText: 'やめる' }).click();
  const afterCancel = await app(() => ({ waiting: !!document.querySelector('.export-waiting'), disabled: document.querySelector('.export-modal .btn.primary')?.disabled }));
  check('書き出し開始の待ちが長いと待っている内容が出て、やめると元に戻る', waitText.includes('フォルダを選ぶ画面') && !afterCancel.waiting && !afterCancel.disabled, `${waitText} ${JSON.stringify(afterCancel)}`);
  await page.keyboard.press('Escape');

  // 下の帯：横幅 1440px の編集表示でも、星と右側の項目（スライダー・倍率など）が重ならない
  await page.keyboard.press('e');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);
  const bb = await app(() => {
    const r = (el) => el.getBoundingClientRect();
    const stars = document.querySelector('.bottombar .stars');
    const right = [...document.querySelectorAll('.bb-right > *')].filter((e) => r(e).width > 0);
    const bar = r(document.querySelector('.bottombar'));
    return { starsRight: stars ? Math.round(r(stars).right) : null, rightLeft: Math.round(Math.min(...right.map((e) => r(e).left))), rightEnd: Math.round(Math.max(...right.map((e) => r(e).right))), barRight: Math.round(bar.right) };
  });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.keyboard.press('g');
  check('横幅 1440px の編集表示で、下の帯の星と右側の項目が重ならない', bb.starsRight !== null && bb.starsRight <= bb.rightLeft && bb.rightEnd <= bb.barRight, JSON.stringify(bb));

  // 再読み込みしても補正が残る
  await page.reload();
  await waitFor(() => window.__app && window.__app.getState().ready && window.__app.getState().order.length > 0);
  s = await st();
  check('再読み込み後もセッションと補正内容が残る', s.order.length === files.length && s.photos[ids[1]]?.edit.light.exposure === 1 && s.photos[ids[0]]?.edit.geometry.angle === 10);
  await page.waitForTimeout(800);
  check('再読み込み後も保存済みのサムネイルが表示される', (await st()).thumbs === files.length);
  await page.screenshot({ path: path.join(OUT, 'p1-reload.png') });

  // アプリとしてのインストール・オフライン（サービスワーカー）
  const pwa = await app(async () => ({
    manifest: !!document.querySelector('link[rel=manifest]'),
    sw: !!(await navigator.serviceWorker.getRegistration()),
  }));
  if (!process.env.DEV) check('アプリとしてインストールでき、サービスワーカーが登録される', pwa.manifest && pwa.sw, JSON.stringify(pwa));

  // 右クリックメニューと「一覧から外す」（確認画面は「OK」を押す）
  page.on('dialog', (d) => void d.accept());
  await page.keyboard.press('g');
  await page.waitForTimeout(300);
  const nBefore = (await st()).order.length;
  await page.locator('.grid-cell').last().click({ button: 'right' });
  const gridMenu = await page.locator('.ctx-menu').first().innerText();
  await page.locator('.ctx-menu .menu-item', { hasText: '一覧から外す' }).click();
  await waitFor((n) => window.__app.getState().order.length === n - 1, nBefore);
  check(
    'サムネイルの右クリックメニューから写真を一覧から外せる',
    ['書き出し', '設定をコピー', 'プリセットを適用', 'フラグ', '一覧から外す'].every((w) => gridMenu.includes(w)),
    gridMenu.replace(/\n+/g, ' | '),
  );
  await page.locator('.grid-cell').first().dblclick();
  await waitFor(() => window.__app.getState().view === 'edit');
  await page.waitForTimeout(800);
  const vbox = await page.locator('.single-pane canvas.photo').boundingBox();
  await page.mouse.click(vbox.x + vbox.width / 2, vbox.y + vbox.height / 2, { button: 'right' });
  const viewerMenu = await page.locator('.ctx-menu').first().innerText();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Delete');
  await waitFor((n) => window.__app.getState().order.length === n - 2, nBefore);
  check('写真の表示の右クリックメニューに書き出しがあり、Delete キーでも一覧から外せる', viewerMenu.includes('書き出し') && viewerMenu.includes('100%表示'), viewerMenu.replace(/\n+/g, ' | '));
  await page.keyboard.press('g');

  // 狭い画面：下の帯ははみ出さず、900px 未満では「パソコンでお使いください」の案内を出す
  const narrow = [];
  for (const w of [1024, 900]) {
    await page.setViewportSize({ width: w, height: 1000 });
    await page.waitForTimeout(250);
    narrow.push(await app(() => { const b = document.querySelector('.bottombar'); return { over: b.scrollWidth - b.clientWidth, notice: !!document.querySelector('.small-screen') }; }));
  }
  await page.setViewportSize({ width: 880, height: 1000 });
  await page.waitForTimeout(250);
  const noticeShown = await page.locator('.small-screen').isVisible();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.waitForTimeout(250);
  check(
    '横幅 900px までは下の帯がはみ出さず、それより狭いと「パソコンでお使いください」と案内する',
    narrow.every((n) => n.over <= 0 && !n.notice) && noticeShown && !(await page.locator('.small-screen').count()),
    JSON.stringify({ narrow, noticeShown }),
  );

  // 壊れたファイルは飛ばして知らせる
  const brokenPath = path.join(OUT, 'broken.jpg');
  await fs.writeFile(brokenPath, Buffer.from('これは画像ではありません'));
  await page.setInputFiles('input[type=file][accept*="tiff"]', [brokenPath, files[0]]);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('読み込めませんでした')), null, { timeout: 30000 }).catch(() => {});
  const toastText = await app(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' / '));
  check('読み込めないファイルは飛ばして「読み込めませんでした」と知らせる', toastText.includes('1件を読み込めませんでした') && (await page.locator('.grid-cell .badge-icon.warn').count()) === 1, toastText);

  // HEIC は対応しないので読み込まず、そのことを知らせる
  const heicPath = path.join(OUT, 'IMG_0001.HEIC');
  await fs.writeFile(heicPath, Buffer.from('dummy'));
  await page.setInputFiles('input[type=file][accept*="tiff"]', [heicPath, files[0]]);
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes('HEIC 1件')), null, { timeout: 30000 }).catch(() => {});
  const heicToast = await app(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' / '));
  check('HEIC は読み込まず「対応していない」と知らせる', heicToast.includes('HEIC 1件は対応していないため') && (await st()).order.length === 1, heicToast);

  // このアプリについて → ライセンス
  await app(() => window.__app.setState({ dialog: { kind: 'about' } }));
  await page.locator('button', { hasText: 'ライセンス（利用しているソフトウェア）' }).click();
  await page.waitForFunction(() => document.querySelector('.license-text')?.textContent.includes('zustand'), null, { timeout: 10000 }).catch(() => {});
  const licenseText = await app(() => document.querySelector('.license-text')?.textContent ?? '');
  check('「このアプリについて」からライセンスの一覧を表示できる', ['react', 'libaom', 'Patent License', 'Independent JPEG Group', 'workbox-core'].every((w) => licenseText.includes(w)), `${licenseText.length}文字`);
  await page.keyboard.press('Escape');

  const serious = consoleMsgs.filter((m) => !m.includes('DevTools'));
  check('コンソールにエラーが出ていない', !serious.some((m) => m.startsWith('[error]') || m.startsWith('[pageerror]') || m.startsWith('[http')), serious.join(' | ').slice(0, 1200));
} catch (e) {
  check('テストの実行', false, e.stack || String(e));
} finally {
  await browser?.close();
  stopServer();
  const failed = results.filter((r) => !r.ok);
  await fs.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`\n結果: ${results.length - failed.length}/${results.length} 合格`);
  process.exit(failed.length ? 1 : 0);
}
