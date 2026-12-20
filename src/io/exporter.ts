// 1枚の書き出し：元画像を展開 → 書き出しサイズへ縮小 → 補正 → 圧縮 → メタデータ
import Pica from 'pica';
import { estimateAirlight } from '../engine/airlight';
import { Renderer, type Vec3 } from '../engine/Renderer';
import type { Tuning } from '../engine/params';
import type { ViewSpec } from '../engine/view';
import { toEngineParams, type EditSettings, type GeometrySettings } from '../model/edit';
import { FORMAT_MIME, SHARPEN_AMOUNT, targetSize, type ExportOptions } from '../model/exportOptions';
import type { ExifSummary } from '../model/types';
import type { RawImage } from '../engine/rawColor';
import type { RedactRect } from '../engine/redactMask';
import { decodeImage, extOf } from './decode';
import { resizeRaw } from './raw';
import { createWorkerClient } from './workerClient';

export interface ExportResult {
  blob: Blob;
  width: number;
  height: number;
  usedQuality: number;
  overLimit: boolean;
  timings: { decode: number; resize: number; render: number; encode: number; total: number };
}

type EncodeReq = {
  width: number;
  height: number;
  buffer: ArrayBuffer;
  format: ExportOptions['format'];
  quality: number;
  maxBytes: number;
  pngOptimize: boolean;
};
type EncodeRes = { buffer: ArrayBuffer; ms: number; usedQuality: number; overLimit: boolean };

/** 圧縮用 Worker を2つ用意して交互に使う（書き出しを並列に進めるため） */
const encoders = Array.from({ length: 2 }, () =>
  createWorkerClient<EncodeReq, EncodeRes>(() => new Worker(new URL('./encode.worker.ts', import.meta.url), { type: 'module' })),
);
let encIdx = 0;

let pica: ReturnType<typeof Pica> | null = null;
let renderer: Renderer | null = null;

function getRenderer(): Renderer {
  if (!renderer || renderer.contextLost) {
    renderer = new Renderer(new OffscreenCanvas(1, 1), { preserveDrawingBuffer: true });
  }
  return renderer;
}

/** これより大きい書き出しはタイルに分けて描く（GPU のメモリ不足を防ぐ） */
const TILE_THRESHOLD = 16_000_000;
/** 面積が小さくても、辺がこれより長ければタイルに分ける（GPU のテクスチャの大きさの上限を超えないように） */
const MAX_SINGLE_SIDE = 8192;
const TILE = 2048;
/** タイルの周りに付ける余白の最小値。実際には補正の内容から求めた値と大きい方を使う */
const MIN_MARGIN = 32;

/** GPU の状態が失われた・メモリが足りないときは、空の画像を書き出さないよう例外にする */
function checkGpu(r: Renderer) {
  const gl = r.gl;
  if (r.contextLost || gl.isContextLost()) throw new Error('GPU の状態が失われました（context lost）');
  if (gl.getError() === gl.OUT_OF_MEMORY) throw new Error('GPU のメモリが足りません（out of memory）');
}

async function resizeTo(src: CanvasImageSource & { width: number; height: number }, w: number, h: number): Promise<HTMLCanvasElement> {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  pica ??= Pica({ features: ['js', 'wasm', 'ww'] });
  await pica.resize(src as HTMLCanvasElement, canvas, { filter: 'lanczos3' });
  return canvas;
}

/** 90度回転・反転後の座標の長方形を、元画像の座標の長方形へ戻す */
function orientedRectToSource(g: GeometrySettings, W0: number, H0: number, x0: number, y0: number, x1: number, y1: number) {
  const W1 = g.rotate90 % 2 ? H0 : W0;
  const H1 = g.rotate90 % 2 ? W0 : H0;
  const back = (x: number, y: number): [number, number] => {
    if (g.flipH) x = W1 - x;
    if (g.flipV) y = H1 - y;
    switch (g.rotate90) {
      case 1:
        return [y, H0 - x];
      case 2:
        return [W0 - x, H0 - y];
      case 3:
        return [W0 - y, x];
      default:
        return [x, y];
    }
  };
  const pts = [back(x0, y0), back(x1, y0), back(x0, y1), back(x1, y1)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { sx: Math.min(...xs), sy: Math.min(...ys), sw: Math.max(...xs) - Math.min(...xs), sh: Math.max(...ys) - Math.min(...ys) };
}

function renderAll(r: Renderer, edit: EditSettings, geom: GeometrySettings, spec: ViewSpec, sharpen: number, srcScale: number, redactRect?: RedactRect): ImageData {
  const params = toEngineParams(edit);
  const v = r.view(geom, spec);
  if (v.outW * v.outH <= TILE_THRESHOLD && Math.max(v.outW, v.outH) <= MAX_SINGLE_SIDE) {
    if (!r.render(params, geom, spec, { flipY: true, sharpen, srcScale, redact: edit.redact, redactRect })) checkGpu(r);
    const img = r.readPixels();
    checkGpu(r);
    return img;
  }
  // タイル分割：各タイルの周りに余白を付けて描き、内側だけを使う（ノイズ軽減・テクスチャ・シャープの継ぎ目を防ぐ）
  const MARGIN = Math.max(MIN_MARGIN, r.tileMargin(params, geom, spec, srcScale) + 8);
  const out = new ImageData(v.outW, v.outH);
  const W = v.outW;
  const H = v.outH;
  for (let ty = 0; ty < H; ty += TILE) {
    for (let tx = 0; tx < W; tx += TILE) {
      const x0 = Math.max(0, tx - MARGIN);
      const y0 = Math.max(0, ty - MARGIN);
      const x1 = Math.min(W, tx + TILE + MARGIN);
      const y1 = Math.min(H, ty + TILE + MARGIN);
      const win = { x0: x0 / W, y0: y0 / H, x1: x1 / W, y1: y1 / H };
      if (!r.render(params, geom, { ...spec, win }, { flipY: true, sharpen, srcScale, redact: edit.redact, redactRect })) checkGpu(r);
      const tile = r.readPixels();
      checkGpu(r);
      const ix = tx - x0;
      const iy = ty - y0;
      const cw = Math.min(TILE, W - tx);
      const ch = Math.min(TILE, H - ty);
      for (let y = 0; y < ch; y++) {
        const srcStart = ((iy + y) * tile.width + ix) * 4;
        out.data.set(tile.data.subarray(srcStart, srcStart + cw * 4), ((ty + y) * W + tx) * 4);
      }
    }
  }
  return out;
}

function flattenAlpha(img: ImageData, hex: string) {
  const d = img.data;
  let has = false;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] < 255) {
      has = true;
      break;
    }
  }
  if (!has) return;
  const n = parseInt(hex.replace('#', ''), 16);
  const br = (n >> 16) & 255;
  const bg = (n >> 8) & 255;
  const bb = n & 255;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    d[i] = Math.round(d[i] * a + br * (1 - a));
    d[i + 1] = Math.round(d[i + 1] * a + bg * (1 - a));
    d[i + 2] = Math.round(d[i + 2] * a + bb * (1 - a));
    d[i + 3] = 255;
  }
}

export async function exportPhoto(
  file: File,
  edit: EditSettings,
  exif: ExifSummary | undefined,
  airlight: Vec3 | undefined,
  o: ExportOptions,
  tuning: Tuning,
): Promise<ExportResult> {
  const t0 = performance.now();
  const d = await decodeImage(file);
  const tDecode = performance.now();
  let region: ImageBitmap | null = null;
  const r = getRenderer();
  try {
    const g = edit.geometry;
    // RAW はカメラの色の 16bit のデータ（全画素）を使う。bitmap は空気の色の推定用の小さな画像
    const W0 = d.raw ? d.raw.width : d.width;
    const H0 = d.raw ? d.raw.height : d.height;
    const W1 = g.rotate90 % 2 ? H0 : W0;
    const H1 = g.rotate90 % 2 ? W0 : H0;
    const cx0 = Math.round(g.crop.x * W1);
    const cy0 = Math.round(g.crop.y * H1);
    const cw = Math.max(1, Math.round((g.crop.x + g.crop.w) * W1) - cx0);
    const ch = Math.max(1, Math.round((g.crop.y + g.crop.h) * H1) - cy0);
    const target = targetSize(cw, ch, o);
    const s = target.w / cw;

    let source: TexImageSource & { width: number; height: number } = d.bitmap;
    let rawSource: RawImage | undefined = d.raw;
    let geom: GeometrySettings = g;
    // 元画像のうち、描く画像が受け持つ範囲（切り抜き範囲だけを取り出したとき。モザイクの位置を合わせるため）
    let redactRect: RedactRect | undefined;
    let spec: ViewSpec = { mode: 'crop' };
    const air = airlight ?? estimateAirlight(d.bitmap, d.bitmap.width, d.bitmap.height);
    if (s < 1 && g.angle === 0) {
      // 回転なし：切り抜き範囲だけを取り出して書き出しサイズへ縮小し、GPU では回転・反転だけを行う
      const rect = orientedRectToSource(g, W0, H0, cx0, cy0, cx0 + cw, cy0 + ch);
      const odd = g.rotate90 % 2 === 1;
      const tw = odd ? target.h : target.w;
      const th = odd ? target.w : target.h;
      if (d.raw) {
        rawSource = await resizeRaw(d.raw, Math.round(rect.sx), Math.round(rect.sy), Math.round(rect.sw), Math.round(rect.sh), tw, th, true);
      } else {
        region = await createImageBitmap(d.bitmap, Math.round(rect.sx), Math.round(rect.sy), Math.round(rect.sw), Math.round(rect.sh), {
          premultiplyAlpha: 'none',
        });
        source = await resizeTo(region, tw, th);
        region.close();
        region = null;
      }
      geom = { ...g, crop: { x: 0, y: 0, w: 1, h: 1 } };
      redactRect = { x0: Math.round(rect.sx) / W0, y0: Math.round(rect.sy) / H0, x1: (Math.round(rect.sx) + Math.round(rect.sw)) / W0, y1: (Math.round(rect.sy) + Math.round(rect.sh)) / H0 };
    } else if (s < 1) {
      // 回転あり：画像全体を縮小してから、GPU で回転・切り抜きを行う（書き出しサイズに合うよう倍率を微調整）
      const sw = Math.max(1, Math.round(W0 * s));
      const sh = Math.max(1, Math.round(H0 * s));
      if (d.raw) rawSource = await resizeRaw(d.raw, 0, 0, W0, H0, sw, sh, true);
      else source = await resizeTo(d.bitmap, sw, sh);
      spec = { mode: 'crop', outSize: target };
    } else if (s > 1) {
      spec = { mode: 'crop', outSize: target };
    }
    const tResize = performance.now();

    r.tuning = { ...tuning };
    r.airlight = air;
    if (rawSource) r.setRawSource(rawSource);
    else r.setSource(source, source.width, source.height);
    const pixels = renderAll(r, edit, geom, spec, SHARPEN_AMOUNT[o.sharpen] * (s < 1 ? 1 : 0.5), Math.min(1, s), redactRect);
    r.releaseImage();
    if (o.format === 'jpeg') flattenAlpha(pixels, o.background);
    const tRender = performance.now();

    const enc = encoders[encIdx++ % encoders.length];
    const maxBytes = o.maxKB * 1024;
    // JPEG ではあとから撮影情報とプロファイルを足すので、上限があるときは足した分を差し引いてもう一度圧縮できるよう画素を残す
    const roomForMeta = o.format === 'jpeg' && maxBytes > 0;
    const encode = (limit: number, last: boolean) => {
      const buffer = last ? pixels.data.buffer : pixels.data.slice().buffer;
      return enc(
        { width: pixels.width, height: pixels.height, buffer, format: o.format, quality: o.quality, maxBytes: limit, pngOptimize: o.pngOptimize },
        [buffer],
      );
    };
    const original = o.format === 'jpeg' && ['jpg', 'jpeg'].includes(extOf(file.name)) && o.metadata !== 'none' ? new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()) : undefined;
    const withMeta = async (jpeg: Uint8Array): Promise<Uint8Array<ArrayBuffer>> => {
      if (o.format !== 'jpeg') return jpeg as Uint8Array<ArrayBuffer>;
      const { addJpegMetadata } = await import('./metadata');
      return addJpegMetadata(jpeg, {
        original,
        exif,
        mode: o.metadata,
        removeGps: o.removeGps,
        embedSrgb: true,
        width: pixels.width,
        height: pixels.height,
        software: 'Lightbox',
      }) as Uint8Array<ArrayBuffer>;
    };
    let res = await encode(maxBytes, !roomForMeta);
    let bytes = await withMeta(new Uint8Array(res.buffer));
    let overLimit = res.overLimit;
    if (roomForMeta && !overLimit && bytes.length > maxBytes) {
      const extra = bytes.length - res.buffer.byteLength;
      res = await encode(Math.max(1024, maxBytes - extra), true);
      bytes = await withMeta(new Uint8Array(res.buffer));
      overLimit = res.overLimit || bytes.length > maxBytes;
    }
    const tEncode = performance.now();
    return {
      blob: new Blob([bytes], { type: FORMAT_MIME[o.format] }),
      width: pixels.width,
      height: pixels.height,
      usedQuality: res.usedQuality,
      overLimit,
      timings: {
        decode: tDecode - t0,
        resize: tResize - tDecode,
        render: tRender - tResize,
        encode: tEncode - tRender,
        total: tEncode - t0,
      },
    };
  } finally {
    // 失敗したときも、展開した画像と GPU の大きなテクスチャを解放する（続けて書き出す写真のメモリ不足を防ぐ）
    region?.close();
    d.bitmap.close();
    r.releaseImage();
  }
}
