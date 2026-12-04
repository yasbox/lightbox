// ヒストグラム（表示中の画像から計算。更新は最大で毎秒10回）
import { create } from 'zustand';

export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  /** 白飛び（いずれかのチャンネルが 255）の割合 */
  hiClip: number;
  /** 黒つぶれ（すべてのチャンネルが 0）の割合 */
  loClip: number;
}

export const useHistogram = create<{ data: HistogramData | null }>(() => ({ data: null }));

let last = 0;
let timer = 0;
let work: OffscreenCanvas | null = null;

/** 今すぐ数えてよいか（前回から 0.1 秒以上たったか） */
export function histogramDue(): boolean {
  return performance.now() - last >= 100;
}

/**
 * 表示中の画像から数える。間隔が短いときは少し後で数える。
 * redraw を渡すと、後で数える代わりに描き直しを頼む（白飛び・黒つぶれの表示中は、表示用の色で数えないため）。
 */
export function scheduleHistogram(source: HTMLCanvasElement, redraw?: () => void) {
  const now = performance.now();
  clearTimeout(timer);
  if (now - last >= 100) compute(source);
  else timer = window.setTimeout(() => (redraw ? redraw() : compute(source)), 100 - (now - last));
}

function compute(source: HTMLCanvasElement) {
  last = performance.now();
  if (!source.width || !source.height) return;
  const s = Math.min(1, 320 / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * s));
  const h = Math.max(1, Math.round(source.height * s));
  if (!work || work.width !== w || work.height !== h) work = new OffscreenCanvas(w, h);
  const g = work.getContext('2d', { willReadFrequently: true })!;
  g.clearRect(0, 0, w, h);
  g.drawImage(source, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const r = new Uint32Array(256);
  const gg = new Uint32Array(256);
  const b = new Uint32Array(256);
  let n = 0;
  let hi = 0;
  let lo = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue; // 切り抜き表示の外側
    r[d[i]]++;
    gg[d[i + 1]]++;
    b[d[i + 2]]++;
    if (d[i] === 255 || d[i + 1] === 255 || d[i + 2] === 255) hi++;
    if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 0) lo++;
    n++;
  }
  useHistogram.setState({ data: { r, g: gg, b, hiClip: n ? hi / n : 0, loClip: n ? lo / n : 0 } });
}
