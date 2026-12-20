// RAW の初めの見た目のトーンカーブ。カメラの色を sRGB（リニア）にした値に、
// カメラの仕上げ（RAW と同時に記録された JPEG）に合わせたトーンカーブを赤・緑・青それぞれに掛ける。
// 曲線を赤・緑・青それぞれに掛けると、明暗差と一緒に彩度もカメラの JPEG と同じくらいに上がる（彩度を別に足すと離れる）

/** トーンカーブ：知覚的な入力 u = x^(1/2.2) を 0〜1 で 32 等分した点での、知覚的な出力（暗い所は 0 へなめらかにつなぐ） */
export const RAW_TONE: number[] = [0,0.0047,0.0134,0.0246,0.0378,0.0528,0.0695,0.0894,0.107,0.1267,0.1493,0.1757,0.2093,0.2488,0.2895,0.3332,0.3834,0.4413,0.4968,0.5524,0.6092,0.6701,0.7321,0.7807,0.8287,0.8734,0.9159,0.9393,0.9628,0.9733,0.9822,0.9911,1];

/** トーンカーブ：リニアの値（1 を超えてもよい）→ 初めの見た目のリニアの値（シェーダーの rawTone と同じ） */
export function rawTone(x: number): number {
  const u = Math.pow(Math.max(0, x), 1 / 2.2) * 32;
  if (u >= 32) return 1;
  const i = Math.floor(u);
  return Math.pow(RAW_TONE[i] + (RAW_TONE[i + 1] - RAW_TONE[i]) * (u - i), 2.2);
}

/** rawTone の逆（初めの見た目のリニアの値 → リニアの値） */
export function rawToneInv(y: number): number {
  const p = Math.pow(Math.min(1, Math.max(0, y)), 1 / 2.2);
  for (let i = 0; i < 32; i++) {
    if (p <= RAW_TONE[i + 1]) {
      const f = RAW_TONE[i + 1] > RAW_TONE[i] ? (p - RAW_TONE[i]) / (RAW_TONE[i + 1] - RAW_TONE[i]) : 0;
      return Math.pow((i + f) / 32, 2.2);
    }
  }
  return 1;
}
