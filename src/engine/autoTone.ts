// 自動補正の計算：写真の明るさの分布から、ライトの6項目と自然な彩度を決める
import type { Vec3 } from './Renderer';
import type { LightSettings } from '../model/edit';
import { exposureFn } from './exposure';

const LIN = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    t[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  return t;
})();

export interface AutoToneResult extends LightSettings {
  vibrance: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * wb はホワイトバランス（色温度・色かぶり補正）をかける関数（露光量は含めない）。
 * 1. 露光量：明るさの対数平均が中間の明るさ（リニア 0.16）に近づくように
 * 2. ハイライト・シャドウ：明るい側・暗い側に寄った分布を中央へ戻す
 * 3. 白レベル・黒レベル：明るい端・暗い端が白・黒の近くまで届くように
 * 4. コントラスト：明るさのばらつきが小さい写真ほど上げる
 * 5. 自然な彩度：色の薄い写真ほど上げる
 */
export function computeAutoTone(
  img: { data: Uint8ClampedArray | Uint8Array },
  wb: (c: Vec3) => Vec3 = (c) => c,
  /** 露光量の効き方（ev 段 → リニアの値の変換）。RAW はトーンカーブの前に倍率を掛ける形 */
  exposure: (ev: number) => (x: number) => number = exposureFn,
): AutoToneResult {
  const d = img.data;
  const total = d.length / 4;
  const step = Math.max(1, Math.floor(total / 150_000));
  const ys: number[] = [];
  let logSum = 0;
  let chromaSum = 0;
  for (let i = 0; i < total; i += step) {
    const k = i * 4;
    if (d[k + 3] < 128) continue;
    const [r, g, b] = wb([LIN[d[k]], LIN[d[k + 1]], LIN[d[k + 2]]]);
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    ys.push(y);
    logSum += Math.log(y + 1e-4);
    chromaSum += Math.pow(Math.max(r, g, b), 1 / 2.2) - Math.pow(Math.min(r, g, b), 1 / 2.2);
  }
  const n = ys.length;
  if (!n) return { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, vibrance: 0 };
  const sorted = Float32Array.from(ys).sort();
  const pct = (q: number) => sorted[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))];

  // 1. 露光量：明るさの対数平均を中間の明るさ（0.16）にする段数の 8 割（露光量のカーブで求める）
  const logAvg = Math.min(1, Math.exp(logSum / n));
  let lo = -2;
  let hi = 2;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (exposure(mid)(logAvg) < 0.16) lo = mid;
    else hi = mid;
  }
  const ev = clamp(Math.round(((lo + hi) / 2) * 0.8 * 20) / 20, -2, 2);
  const fn = exposure(ev);
  const after = (y: number) => Math.min(1, Math.pow(fn(Math.min(y, 1)), 1 / 2.2));

  // 露光量を掛けたあとの知覚的な明るさ（0〜1）
  const P = (q: number) => after(pct(q));
  const p005 = P(0.005);
  const p05 = P(0.05);
  const p995 = P(0.995);
  let mean = 0;
  let sq = 0;
  let clipped = 0;
  for (let i = 0; i < n; i += 4) {
    const p = after(sorted[i]);
    mean += p;
    sq += p * p;
    if (p >= 0.999) clipped++;
  }
  const m = Math.ceil(n / 4);
  mean /= m;
  const std = Math.sqrt(Math.max(0, sq / m - mean * mean));
  const clippedFrac = clipped / m;

  // 2. ハイライト・シャドウ
  const highlights = -Math.round(clamp(((p995 - 0.85) / 0.15) * 60, 0, 70));
  const shadows = Math.round(clamp(((0.2 - p05) / 0.2) * 50, 0, 60));

  // 3. 白レベル・黒レベル（白レベル・黒レベルの効きは控えめなので、値は大きめに出す）
  let whites = 0;
  if (clippedFrac > 0.005) whites = -Math.round(clamp(clippedFrac * 2400, 0, 48));
  else if (p995 < 0.93) whites = Math.round(clamp(((0.95 - p995) / 0.25) * 96, 0, 80));
  let blacks = 0;
  if (p005 > 0.05) blacks = -Math.round(clamp(((p005 - 0.03) / 0.15) * 80, 0, 64));

  // 4. コントラスト
  const contrast = Math.round(clamp(((0.21 - std) / 0.1) * 25, -15, 25));

  // 5. 自然な彩度
  const chroma = chromaSum / n;
  const vibrance = Math.round(clamp(((0.14 - chroma) / 0.14) * 30, 0, 25));

  return { exposure: ev, contrast, highlights, shadows, whites, blacks, vibrance };
}
