// RAW の展開。LibRaw（WebAssembly、libraw-wasm）でカメラの色のまま 16bit・リニアに展開し（撮影時のホワイトバランスで白を合わせる）、
// GPU に載せる 16bit の RGBA と、初めの見た目の 8bit の画像（空気の色の推定・サムネイル用）を作る。
// LibRaw の展開と画素の変換はどちらも Worker の中で行い、画面は止めない。
// 展開中は数百 MB のメモリを使うので、一度に 1 枚ずつ展開し、終わったら LibRaw の Worker を閉じてメモリを返す
import LibRaw from 'libraw-wasm';
import type { Mat3, RawColor, RawImage, Vec3 } from '../engine/rawColor';
import { createWorkerClient } from './workerClient';

/** 読み込める RAW の拡張子（LibRaw が対応しているもの） */
export const RAW_EXTENSIONS = [
  'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'orf', 'rw2', 'rwl', 'dng', 'pef', 'srw', 'x3f', '3fr', 'iiq', 'erf', 'mef', 'mos', 'kdc', 'dcr',
];

export function isRawExt(ext: string): boolean {
  return RAW_EXTENSIONS.includes(ext);
}

export type RawWorkerReq =
  | { op: 'prep'; buffer: ArrayBuffer; width: number; height: number; colors: number; rgbCam: Mat3; renditionStep: number }
  | { op: 'resize'; buffer: ArrayBuffer; width: number; height: number; sx: number; sy: number; sw: number; sh: number; tw: number; th: number };

const rawWorker = createWorkerClient<
  RawWorkerReq,
  { rgba16: Uint16Array<ArrayBuffer>; rendition?: Uint8ClampedArray<ArrayBuffer>; rw?: number; rh?: number; width: number; height: number }
>(() => new Worker(new URL('./raw.worker.ts', import.meta.url), { type: 'module' }));

export interface RawDecoded extends RawImage {
  /** 初めの見た目（撮影時のホワイトバランス）の 8bit の RGBA。大きさは rw × rh */
  rendition: Uint8ClampedArray<ArrayBuffer>;
  rw: number;
  rh: number;
  /** 半分の大きさで展開したか（元の大きさはこの 2 倍） */
  half: boolean;
}

let queue: Promise<unknown> = Promise.resolve();

const vec3 = (a: ArrayLike<number> | undefined): Vec3 | null => (a && a.length >= 3 && [0, 1, 2].every((i) => Number.isFinite(a[i])) ? [a[0], a[1], a[2]] : null);

/**
 * RAW を展開する。half なら縦横半分の大きさで速く展開する（デモザイクを省く。表示用・サムネイル用）。
 * renditionLong：初めの見た目の 8bit の画像の長辺の上限（その大きさ以下になるよう、整数分の 1 に縮める）
 */
export function decodeRaw(file: Blob, half: boolean, renditionLong: number): Promise<RawDecoded> {
  const job = queue.then(async () => {
    const buf = new Uint8Array(await file.arrayBuffer());
    const raw = new LibRaw();
    try {
      await raw.open(buf, {
        outputBps: 16,
        gamm: [1, 1],
        noAutoBright: true,
        useCameraWb: true,
        // カメラの色のまま（sRGB へは GPU の入口で変換する）
        outputColor: 0,
        halfSize: half,
        userQual: 3,
      });
      const meta = await raw.metadata(true);
      const img = await raw.imageData();
      raw.dispose();
      if (!img || !(img.data instanceof Uint16Array)) throw new Error('展開できませんでした');
      const cd = meta?.color_data;
      // 撮影時の倍率（読めなければ昼光の倍率）。緑を 1 にそろえる
      const m = vec3(cd?.cam_mul && cd.cam_mul[0] > 0 && cd.cam_mul[1] > 0 ? cd.cam_mul : cd?.pre_mul);
      const rgbCam = cd?.rgb_cam && cd.rgb_cam.length >= 3 ? (cd.rgb_cam.slice(0, 3).map((r) => vec3(r)) as (Vec3 | null)[]) : [];
      const camXyz = cd?.cam_xyz && cd.cam_xyz.length >= 3 ? (cd.cam_xyz.slice(0, 3).map((r) => vec3(r)) as (Vec3 | null)[]) : [];
      if (!m || rgbCam.length < 3 || rgbCam.some((r) => !r) || camXyz.length < 3 || camXyz.some((r) => !r)) throw new Error('カメラの色の情報が読めません');
      const color: RawColor = { asShot: [m[0] / m[1], 1, m[2] / m[1]], rgbCam: rgbCam as Mat3, camXyz: camXyz as Mat3 };
      const step = renditionLong > 0 ? Math.max(1, Math.ceil(Math.max(img.width, img.height) / renditionLong)) : 1;
      const r = await rawWorker(
        { op: 'prep', buffer: img.data.buffer as ArrayBuffer, width: img.width, height: img.height, colors: img.colors, rgbCam: color.rgbCam, renditionStep: step },
        [img.data.buffer as ArrayBuffer],
      );
      return { rgba16: r.rgba16, width: r.width, height: r.height, color, rendition: r.rendition!, rw: r.rw!, rh: r.rh!, half };
    } catch (e) {
      raw.dispose();
      const m = e instanceof Error ? e.message : String(e);
      throw new Error(`RAW を読み込めませんでした（${m}）`);
    }
  });
  queue = job.catch(() => {});
  return job;
}

/**
 * RAW の 16bit の RGBA の一部（sx, sy, sw, sh）を、tw × th に縮める（範囲の平均。書き出し・サムネイル用）。
 * consume なら元のデータを Worker へ渡して使えなくする（写さずに済むのでメモリが少なくて済む）
 */
export async function resizeRaw(img: RawImage, sx: number, sy: number, sw: number, sh: number, tw: number, th: number, consume = false): Promise<RawImage> {
  const buffer = (consume ? img.rgba16.buffer : img.rgba16.slice().buffer) as ArrayBuffer;
  const r = await rawWorker({ op: 'resize', buffer, width: img.width, height: img.height, sx, sy, sw, sh, tw, th }, [buffer]);
  return { rgba16: r.rgba16, width: r.width, height: r.height, color: img.color };
}

/**
 * サムネイル用：カメラの色の 16bit のデータを、2.2 乗の値の 8bit にして JPEG にする（保存して、補正したサムネイルを RAW の入口で描くため）
 */
export async function encodeRawThumb(img: RawImage): Promise<Blob> {
  const { width: w, height: h, rgba16 } = img;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.round(Math.pow(rgba16[i] / 65535, 1 / 2.2) * 255);
    data[i + 1] = Math.round(Math.pow(rgba16[i + 1] / 65535, 1 / 2.2) * 255);
    data[i + 2] = Math.round(Math.pow(rgba16[i + 2] / 65535, 1 / 2.2) * 255);
    data[i + 3] = 255;
  }
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.putImageData(new ImageData(data, w, h), 0, 0);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
}

/** encodeRawThumb で作った JPEG → カメラの色の 16bit のデータ */
export async function decodeRawThumb(blob: Blob, color: RawColor): Promise<RawImage> {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const lut = new Uint16Array(256).map((_, i) => Math.round(Math.pow(i / 255, 2.2) * 65535));
  const rgba16 = new Uint16Array(d.length);
  for (let i = 0; i < d.length; i += 4) {
    rgba16[i] = lut[d[i]];
    rgba16[i + 1] = lut[d[i + 1]];
    rgba16[i + 2] = lut[d[i + 2]];
    rgba16[i + 3] = 65535;
  }
  return { rgba16, width: c.width, height: c.height, color };
}
