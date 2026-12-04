// 切り抜き・角度補正の計算
// 座標は「90度回転・反転後の画像」（大きさ w1×h1）を基準にし、角度補正後の水平な座標系で表す。
import type { CropRect, Rotate90 } from './edit';

export function orientedSize(w0: number, h0: number, rot: Rotate90): [number, number] {
  return rot % 2 === 1 ? [h0, w0] : [w0, h0];
}

/** 縦横比の指定を「幅 ÷ 高さ（ピクセル）」に変換する。'custom' は自由（null） */
export function aspectRatioOf(aspect: string, w1: number, h1: number): number | null {
  if (aspect === 'custom') return null;
  if (aspect === 'original') return w1 / h1;
  const m = /^(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)$/.exec(aspect);
  if (!m) return null;
  return Number(m[1]) / Number(m[2]);
}

export const ASPECT_PRESETS: { value: string; label: string }[] = [
  { value: 'original', label: '元画像' },
  { value: 'custom', label: 'カスタム' },
  { value: '1:1', label: '1 : 1' },
  { value: '4:5', label: '4 : 5' },
  { value: '5:7', label: '5 : 7' },
  { value: '2:3', label: '2 : 3' },
  { value: '4:3', label: '4 : 3' },
  { value: '16:9', label: '16 : 9' },
  { value: '16:10', label: '16 : 10' },
];

/** 縦横を入れ替えた比率（X キー） */
export function swapAspect(aspect: string): string {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspect);
  return m ? `${m[2]}:${m[1]}` : aspect;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** 角度補正後に画像の外側が入らない、中央に置いた最大の範囲 */
export function maxCenteredCrop(w1: number, h1: number, angleDeg: number, ratio: number | null): CropRect {
  const c = Math.abs(Math.cos(rad(angleDeg)));
  const s = Math.abs(Math.sin(rad(angleDeg)));
  const r = ratio ?? w1 / h1;
  // 半幅 a = r b、条件: a c + b s <= w1/2 かつ a s + b c <= h1/2
  const b = Math.min(w1 / 2 / (r * c + s), h1 / 2 / (r * s + c));
  const a = r * b;
  const w = Math.min(1, (2 * a) / w1);
  const h = Math.min(1, (2 * b) / h1);
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/** 範囲の四隅が、回転した画像の内側にあるか */
export function cropInside(crop: CropRect, w1: number, h1: number, angleDeg: number, eps = 1e-6): boolean {
  const th = rad(angleDeg);
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const xs = [crop.x, crop.x + crop.w];
  const ys = [crop.y, crop.y + crop.h];
  for (const nx of xs) {
    for (const ny of ys) {
      const px = (nx - 0.5) * w1;
      const py = (ny - 0.5) * h1;
      // 水平な座標系の点を、回転前の画像の点へ戻す（-θ 回転）
      const ix = cos * px + sin * py;
      const iy = -sin * px + cos * py;
      if (Math.abs(ix) > w1 / 2 + eps * w1 || Math.abs(iy) > h1 / 2 + eps * h1) return false;
    }
  }
  return true;
}

/** 範囲が画像からはみ出さないよう、中心を保ったまま縮める（角度を変えたとき用） */
export function fitCrop(crop: CropRect, w1: number, h1: number, angleDeg: number): CropRect {
  let c = clampToUnit(crop);
  if (cropInside(c, w1, h1, angleDeg)) return c;
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;
  const at = (k: number, x = cx, y = cy): CropRect => ({ x: x - (c.w * k) / 2, y: y - (c.h * k) / 2, w: c.w * k, h: c.h * k });
  // 中心そのものが外にある場合は画像の中心へ寄せる
  if (!cropInside(at(1e-4), w1, h1, angleDeg)) {
    c = { ...c, x: 0.5 - c.w / 2, y: 0.5 - c.h / 2 };
    return fitCrop(c, w1, h1, angleDeg);
  }
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (cropInside(at(mid), w1, h1, angleDeg)) lo = mid;
    else hi = mid;
  }
  return at(lo);
}

/** 操作中の範囲 next が画像からはみ出す場合、直前の有効な範囲 prev との間で入る限り next に近づける */
export function constrainCrop(prev: CropRect, next: CropRect, w1: number, h1: number, angleDeg: number): CropRect {
  if (cropInside(next, w1, h1, angleDeg)) return next;
  let lo = 0;
  let hi = 1;
  const lerp = (t: number): CropRect => ({
    x: prev.x + (next.x - prev.x) * t,
    y: prev.y + (next.y - prev.y) * t,
    w: prev.w + (next.w - prev.w) * t,
    h: prev.h + (next.h - prev.h) * t,
  });
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (cropInside(lerp(mid), w1, h1, angleDeg)) lo = mid;
    else hi = mid;
  }
  return lerp(lo);
}

function clampToUnit(c: CropRect): CropRect {
  const w = Math.min(1, Math.max(1e-4, c.w));
  const h = Math.min(1, Math.max(1e-4, c.h));
  return { x: Math.min(1 - w, Math.max(0, c.x)), y: Math.min(1 - h, Math.max(0, c.y)), w, h };
}

/** 回転した画像を囲む長方形の大きさ（切り抜き表示用） */
export function rotatedBBox(w1: number, h1: number, angleDeg: number): { w: number; h: number } {
  const c = Math.abs(Math.cos(rad(angleDeg)));
  const s = Math.abs(Math.sin(rad(angleDeg)));
  return { w: w1 * c + h1 * s, h: w1 * s + h1 * c };
}

/** 切り抜き後のピクセル数 */
export function cropPixelSize(crop: CropRect, w1: number, h1: number): { w: number; h: number } {
  return { w: Math.max(1, Math.round(crop.w * w1)), h: Math.max(1, Math.round(crop.h * h1)) };
}

/** 比率を指定して、今の範囲の中心・面積に近い範囲を作る（縦横比を選んだとき用） */
export function cropWithRatio(crop: CropRect, ratio: number, w1: number, h1: number, angleDeg: number): CropRect {
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  const areaPx = crop.w * w1 * crop.h * h1;
  let hPx = Math.sqrt(areaPx / ratio);
  let wPx = hPx * ratio;
  const max = maxCenteredCrop(w1, h1, angleDeg, ratio);
  if (wPx > max.w * w1) {
    wPx = max.w * w1;
    hPx = wPx / ratio;
  }
  const next = { x: cx - wPx / w1 / 2, y: cy - hPx / h1 / 2, w: wPx / w1, h: hPx / h1 };
  return fitCrop(next, w1, h1, angleDeg);
}
