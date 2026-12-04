// 露光量のカーブ。白と黒の端は動かさずに中間の明るさを上げ下げする（トーンカーブの真ん中を持ち上げる形）。
// 上げても明るい部分はなだらかに白へ近づくだけで白飛びしにくく、下げても暗い部分は黒つぶれしにくい。
// 明るさ（輝度）にだけ掛け、RGB の比率は保つ。シェーダーの exposureCurve（shaders.ts の EXPOSURE）と同じ式。

/** 中間の明るさ（リニア 0.18）が、ほぼ露光量の段数だけ明るく・暗くなるように選んだ係数 */
const EXPOSURE_SCALE = 1.3;

/** 露光量（段）→ カーブの強さ k（0 段なら 1 = 何もしない） */
export function exposureK(ev: number): number {
  return ev === 0 ? 1 : Math.pow(2, EXPOSURE_SCALE * ev);
}

/** リニアの輝度 y（0〜1）にカーブを掛ける。f(0)=0、f(1)=1、0 付近の傾きが k。1 以上の値はそのまま */
export function exposureCurve(y: number, k: number): number {
  if (k === 1 || y >= 1) return y;
  const v = Math.max(0, y);
  return (k * v) / (1 + (k - 1) * v);
}

/** リニア RGB にカーブを掛ける（輝度に掛けて比率は保つ） */
export function exposureRgb(c: [number, number, number], k: number): [number, number, number] {
  const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  if (k === 1 || y <= 0 || y >= 1) return c;
  const s = exposureCurve(y, k) / y;
  return [c[0] * s, c[1] * s, c[2] * s];
}
