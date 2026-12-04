import type { Vec3 } from './Renderer';

const SRGB_TO_LINEAR = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    t[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  }
  return t;
})();

/**
 * かすみの除去で使う大気光（霞の色）を推定する。
 * 縮小画像で暗チャンネル（RGB の最小値）が最も明るい上位 0.1% の画素の平均色を使う。
 */
export function estimateAirlight(source: CanvasImageSource, width: number, height: number): Vec3 {
  const scale = Math.min(1, 256 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [1, 1, 1];
  // 縮小のしかたで結果が変わらないよう、なめらかに縮小する（プレビュー・サムネイル・書き出しで元の大きさが違っても同じ値になるように）
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const n = w * h;
  const dark = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = SRGB_TO_LINEAR[data[i * 4]];
    const g = SRGB_TO_LINEAR[data[i * 4 + 1]];
    const b = SRGB_TO_LINEAR[data[i * 4 + 2]];
    dark[i] = Math.min(r, g, b);
  }
  const count = Math.max(10, Math.round(n * 0.001));
  const idx = Array.from({ length: n }, (_, i) => i)
    .sort((a, b) => dark[b] - dark[a])
    .slice(0, count);
  const sum: Vec3 = [0, 0, 0];
  for (const i of idx) {
    sum[0] += SRGB_TO_LINEAR[data[i * 4]];
    sum[1] += SRGB_TO_LINEAR[data[i * 4 + 1]];
    sum[2] += SRGB_TO_LINEAR[data[i * 4 + 2]];
  }
  const clamp = (v: number) => Math.min(1, Math.max(0.05, v / idx.length));
  return [clamp(sum[0]), clamp(sum[1]), clamp(sum[2])];
}
