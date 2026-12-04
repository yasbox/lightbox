// 出力画像の各画素が元画像のどこにあたるかを計算する（切り抜き・角度・90度回転・反転・表示範囲）
import type { GeometrySettings } from '../model/edit';
import { rotatedBBox } from '../model/geometry';

/** 切り抜き範囲の中の表示範囲（0〜1、上が 0） */
export interface Win {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const FULL_WIN: Win = { x0: 0, y0: 0, x1: 1, y1: 1 };

export interface ViewSpec {
  /** 'crop' は切り抜き後、'bbox' は回転した画像全体（切り抜き表示用。外側は透明） */
  mode: 'crop' | 'bbox';
  /** 切り抜き範囲の一部だけを描く（100%表示・タイル分割） */
  win?: Win;
  /** 元画像（テクスチャ）1px あたりの出力 px。既定は 1 */
  outScale?: number;
  /** 出力の大きさを直接指定する（書き出しで、指定サイズちょうどにするため。outScale より優先） */
  outSize?: { w: number; h: number };
}

export interface ViewInfo {
  outW: number;
  outH: number;
  /** 出力の画素座標（左上原点、画素中心は +0.5）→ 元画像テクスチャの画素座標。GLSL の mat3（列優先） */
  m: Float32Array;
  /** 出力の画素がちょうど元画像の画素に一致する（回転なし・等倍）。このとき値を補間せずに読める */
  aligned: boolean;
  /** 整数位置に合わせた後の表示範囲 */
  win: Win;
  /** 切り抜き全体の長辺（出力の倍率で）。テクスチャの半径の基準 */
  fullOutLong: number;
  /** 局所処理の解析用（切り抜き全体を縮小した画像） */
  analysis: { w: number; h: number; m: Float32Array; lod: number };
  /** 切り抜き範囲（元画像テクスチャの倍率、90度回転・反転後の座標）。bbox 表示では回転した画像を囲む長方形 */
  cropPx: { x0: number; y0: number; w: number; h: number };
  /** 90度回転・反転後の元画像テクスチャの大きさ */
  oriented: { w: number; h: number };
}

type Fwd = (ox: number, oy: number) => [number, number];

function toMat3(f: Fwd): Float32Array {
  const [ox, oy] = f(0, 0);
  const [ax, ay] = f(1, 0);
  const [bx, by] = f(0, 1);
  return new Float32Array([ax - ox, ay - oy, 0, bx - ox, by - oy, 0, ox, oy, 1]);
}

const isInt = (v: number) => Math.abs(v - Math.round(v)) < 1e-9;

export function computeView(g: GeometrySettings, srcW: number, srcH: number, spec: ViewSpec, gridSize: number): ViewInfo {
  const rot = g.rotate90;
  const W1 = rot % 2 === 1 ? srcH : srcW;
  const H1 = rot % 2 === 1 ? srcW : srcH;

  let x0: number;
  let y0: number;
  let cw: number;
  let ch: number;
  if (spec.mode === 'bbox') {
    const bb = rotatedBBox(W1, H1, g.angle);
    cw = g.angle === 0 ? W1 : bb.w;
    ch = g.angle === 0 ? H1 : bb.h;
    x0 = (W1 - cw) / 2;
    y0 = (H1 - ch) / 2;
  } else {
    x0 = Math.round(g.crop.x * W1);
    y0 = Math.round(g.crop.y * H1);
    cw = Math.max(1, Math.round((g.crop.x + g.crop.w) * W1) - x0);
    ch = Math.max(1, Math.round((g.crop.y + g.crop.h) * H1) - y0);
  }

  const k = spec.outScale ?? 1;
  let win = spec.win ?? FULL_WIN;
  let wx0 = x0 + win.x0 * cw;
  let wy0 = y0 + win.y0 * ch;
  let ww = (win.x1 - win.x0) * cw;
  let wh = (win.y1 - win.y0) * ch;
  // 回転なし・等倍なら表示範囲を整数位置に合わせ、補間なしで読めるようにする
  if (g.angle === 0 && Math.abs(k - 1) < 1e-9 && !spec.outSize) {
    wx0 = Math.round(wx0);
    wy0 = Math.round(wy0);
    ww = Math.max(1, Math.round(ww));
    wh = Math.max(1, Math.round(wh));
    win = { x0: (wx0 - x0) / cw, y0: (wy0 - y0) / ch, x1: (wx0 + ww - x0) / cw, y1: (wy0 + wh - y0) / ch };
  }
  // outSize は切り抜き全体の大きさ。表示範囲（タイル）を指定した場合はその割合だけ
  const outW = spec.outSize ? Math.max(1, Math.round(spec.outSize.w * (win.x1 - win.x0))) : Math.max(1, Math.round(ww * k));
  const outH = spec.outSize ? Math.max(1, Math.round(spec.outSize.h * (win.y1 - win.y0))) : Math.max(1, Math.round(wh * k));

  const th = (g.angle * Math.PI) / 180;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const toSource = (px: number, py: number): [number, number] => {
    // 角度補正：水平な座標の点を回転前の画像の点へ（-θ 回転）
    const dx = px - W1 / 2;
    const dy = py - H1 / 2;
    let qx = cos * dx + sin * dy + W1 / 2;
    let qy = -sin * dx + cos * dy + H1 / 2;
    if (g.flipH) qx = W1 - qx;
    if (g.flipV) qy = H1 - qy;
    switch (rot) {
      case 1:
        return [qy, srcH - qx];
      case 2:
        return [srcW - qx, srcH - qy];
      case 3:
        return [srcW - qy, qx];
      default:
        return [qx, qy];
    }
  };
  const m = toMat3((ox, oy) => toSource(wx0 + (ox * ww) / outW, wy0 + (oy * wh) / outH));
  const aligned = g.angle === 0 && isInt(wx0) && isInt(wy0) && outW === ww && outH === wh;

  const long = Math.max(cw, ch);
  const s = Math.min(1, gridSize / long);
  const aw = Math.max(1, Math.round(cw * s));
  const ah = Math.max(1, Math.round(ch * s));
  const am = toMat3((ox, oy) => toSource(x0 + (ox * cw) / aw, y0 + (oy * ch) / ah));

  return {
    outW,
    outH,
    m,
    aligned,
    win,
    fullOutLong: long * (outW / ww),
    analysis: { w: aw, h: ah, m: am, lod: Math.max(0, Math.log2(cw / aw)) },
    cropPx: { x0, y0, w: cw, h: ch },
    oriented: { w: W1, h: H1 },
  };
}
