// ホワイトバランスの「自動」：写真を照らす光の色の推定
import type { Vec3 } from './Renderer';

const LIN = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    t[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  return t;
})();

/**
 * 写真を照らす光の色（リニア RGB。明るさは意味を持たない）。極端に明るい・暗い所と白飛びした所は除く。
 * 写真全体の平均（グレーワールド法）だと、青空や草木・夕焼けのように元から色のある所に引っぱられるので、
 * 灰色に近い所（雲・道・壁など）を重く見る：いま推定している光の色で割ったときに無彩色に近い画素ほど重くして平均し直す（3 回）。
 * 最初は光の色を白（カメラの色合わせが合っている）として始め、灰色の画素が 3% あると仮定して足しておく
 * （空ばかりの写真のように光の色の手がかりが少ない写真で、大きく補正しすぎないように）
 */
export function estimateLight(img: ImageData): Vec3 {
  const d = img.data;
  const step = Math.max(1, Math.floor(d.length / 4 / 100_000)) * 4;
  const px: number[] = [];
  for (let i = 0; i < d.length; i += step) {
    if (d[i] >= 250 || d[i + 1] >= 250 || d[i + 2] >= 250) continue;
    const R = LIN[d[i]];
    const G = LIN[d[i + 1]];
    const B = LIN[d[i + 2]];
    const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    if (y < 0.02 || y > 0.9) continue;
    px.push(Math.max(R, 1e-4), Math.max(G, 1e-4), Math.max(B, 1e-4));
  }
  return estimateLightFrom(px);
}

/**
 * RAW 用：カメラの色の 16bit の RGBA（撮影時のホワイトバランスで白を合わせた値）から、撮影時の白に対する光の色を求める（考え方は estimateLight と同じ）
 */
export function estimateLightRaw(rgba16: Uint16Array): Vec3 {
  const step = Math.max(1, Math.floor(rgba16.length / 4 / 100_000)) * 4;
  const px: number[] = [];
  for (let i = 0; i < rgba16.length; i += step) {
    const R = rgba16[i] / 65535;
    const G = rgba16[i + 1] / 65535;
    const B = rgba16[i + 2] / 65535;
    if (R >= 0.98 || G >= 0.98 || B >= 0.98) continue;
    const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    if (y < 0.005 || y > 0.9) continue;
    px.push(Math.max(R, 1e-5), Math.max(G, 1e-5), Math.max(B, 1e-5));
  }
  return estimateLightFrom(px);
}

/** リニアの RGB の並び（3 つずつ）から光の色を求める */
function estimateLightFrom(px: number[]): Vec3 {
  if (!px.length) return [1, 1, 1];
  let ySum = 0;
  for (let i = 0; i < px.length; i += 3) ySum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
  const prior = 0.03 * ySum;
  let e: Vec3 = [1, 1, 1];
  for (let it = 0; it < 3; it++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < px.length; i += 3) {
      const rg = Math.log(px[i] / e[0] / (px[i + 1] / e[1]));
      const bg = Math.log(px[i + 2] / e[2] / (px[i + 1] / e[1]));
      // 光の色で割った後の色づき（自然対数で 0.25 ≒ 比で 1.28 倍）が小さいほど重い
      const w = Math.exp(-(rg * rg + bg * bg) / (2 * 0.25 * 0.25)) + 1e-6;
      r += w * px[i];
      g += w * px[i + 1];
      b += w * px[i + 2];
    }
    e = [(r + prior) / (g + prior), 1, (b + prior) / (g + prior)];
  }
  return e;
}
