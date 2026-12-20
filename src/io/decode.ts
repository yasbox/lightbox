import exifr from 'exifr';
import type { ExifSummary } from '../model/types';
import type { RawColor } from '../engine/rawColor';
import { decodeRaw, encodeRawThumb, isRawExt, RAW_EXTENSIONS, resizeRaw, type RawDecoded } from './raw';
import { createWorkerClient } from './workerClient';

export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'bmp', 'tif', 'tiff'];
/** 読み込める拡張子（画像と RAW） */
export const SUPPORTED_EXTENSIONS = [...IMAGE_EXTENSIONS, ...RAW_EXTENSIONS];

/** HEIC（iPhone の写真の形式）には対応しない（読み込みの部品のライセンスと特許の扱いが重いため） */
export const HEIC_MESSAGE = 'HEIC（iPhone の写真の形式）には対応していません。iPhone の「設定 › カメラ › フォーマット」を「互換性優先」にすると JPEG で保存されます';

export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

export function isImageName(name: string): boolean {
  return SUPPORTED_EXTENSIONS.includes(extOf(name));
}

export function isRawName(name: string): boolean {
  return isRawExt(extOf(name));
}

export function isHeicName(name: string): boolean {
  return ['heic', 'heif'].includes(extOf(name));
}

export function isTiffName(name: string): boolean {
  return ['tif', 'tiff'].includes(extOf(name));
}

const workerDecode = createWorkerClient<
  { buffer: ArrayBuffer },
  { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer>; profile: string }
>(() => new Worker(new URL('./decode.worker.ts', import.meta.url), { type: 'module' }));

export interface Decoded {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  /** 縮小前の元の大きさ（向き補正後） */
  originalWidth: number;
  originalHeight: number;
  decodeMs: number;
  via: 'ブラウザ' | 'UTIF' | 'LibRaw';
  /** sRGB へ変換したカラープロファイル（TIFF のみ） */
  profile: string;
  /**
   * RAW のとき：カメラの色の 16bit のデータ（補正にはこちらを使う）。bitmap は初めの見た目の 8bit の画像（表示の大きさ以下。
   * maxLongEdge を指定しないときは長辺 1024px ほどの小さな画像）で、width・height は bitmap の大きさ
   */
  raw?: RawDecoded;
}

/**
 * 画像ファイルを展開する。撮影情報の向きを反映し、埋め込みのカラープロファイルは sRGB に変換する。
 * maxLongEdge を指定すると、その長辺まで高品質に縮小する。
 * RAW は raw にカメラの色の 16bit のデータを入れ、bitmap は初めの見た目の 8bit の画像にする。maxLongEdge を指定したときは、縦横半分の大きさで速く展開する
 */
export async function decodeImage(file: Blob & { name: string }, maxLongEdge = 0): Promise<Decoded> {
  const t0 = performance.now();
  let full: ImageBitmap;
  let via: Decoded['via'] = 'ブラウザ';
  let profile = '';
  // 元の画像に対する、展開した画像の倍率（RAW を半分の大きさで展開したときは 0.5）
  let decodedScale = 1;
  if (isHeicName(file.name)) throw new Error(HEIC_MESSAGE);
  let raw: RawDecoded | undefined;
  if (isRawName(file.name)) {
    raw = await decodeRaw(file, maxLongEdge > 0, maxLongEdge > 0 ? maxLongEdge : 1024);
    full = await createImageBitmap(new ImageData(raw.rendition, raw.rw, raw.rh), { premultiplyAlpha: 'none' });
    via = 'LibRaw';
    decodedScale = raw.rw / (raw.half ? raw.width * 2 : raw.width);
  } else if (isTiffName(file.name)) {
    const buffer = await file.arrayBuffer();
    const r = await workerDecode({ buffer }, [buffer]);
    full = await createImageBitmap(new ImageData(r.data, r.width, r.height), { premultiplyAlpha: 'none' });
    via = 'UTIF';
    profile = r.profile;
  } else {
    try {
      full = await createImageBitmap(file, {
        imageOrientation: 'from-image',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'default',
      });
    } catch {
      throw new Error('画像として読み込めませんでした（壊れているか、対応していない形式です）');
    }
  }

  // 元の大きさ（RAW は全画素で展開したときの大きさ）
  const ow = raw ? (raw.half ? raw.width * 2 : raw.width) : Math.round(full.width / decodedScale);
  const oh = raw ? (raw.half ? raw.height * 2 : raw.height) : Math.round(full.height / decodedScale);
  let bitmap = full;
  const long = Math.max(full.width, full.height);
  if (maxLongEdge > 0 && long > maxLongEdge) {
    const s = maxLongEdge / long;
    bitmap = await createImageBitmap(full, {
      resizeWidth: Math.max(1, Math.round(full.width * s)),
      resizeHeight: Math.max(1, Math.round(full.height * s)),
      resizeQuality: 'high',
      premultiplyAlpha: 'none',
    });
    full.close();
  }
  return {
    bitmap,
    width: bitmap.width,
    height: bitmap.height,
    originalWidth: ow,
    originalHeight: oh,
    decodeMs: performance.now() - t0,
    via,
    profile,
    raw,
  };
}

export const THUMB_SIZE = 400;

/**
 * 保存用のサムネイル（補正前、長辺 400px の JPEG）と元画像の大きさ。
 * RAW は、同じ大きさのカメラの色のデータ（rawCam）と色の情報（raw）も返す（補正したサムネイルを RAW の入口で描くため）
 */
export async function makeThumbnail(
  file: Blob & { name: string },
): Promise<{ blob: Blob; width: number; height: number; thumbW: number; thumbH: number; rawCam?: Blob; raw?: RawColor }> {
  const d = await decodeImage(file, THUMB_SIZE);
  const canvas = new OffscreenCanvas(d.width, d.height);
  canvas.getContext('2d')!.drawImage(d.bitmap, 0, 0);
  d.bitmap.close();
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  let rawCam: Blob | undefined;
  if (d.raw) rawCam = await encodeRawThumb(await resizeRaw(d.raw, 0, 0, d.raw.width, d.raw.height, d.width, d.height, true));
  return { blob, width: d.originalWidth, height: d.originalHeight, thumbW: d.width, thumbH: d.height, rawCam, raw: d.raw?.color };
}

const pad = (n: number) => String(n).padStart(2, '0');

function localIso(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 撮影情報を読む。読めない場合は undefined */
export async function readExif(file: Blob): Promise<ExifSummary | undefined> {
  try {
    const x = await exifr.parse(file, {
      tiff: true,
      exif: true,
      gps: true,
      icc: false,
      xmp: false,
      iptc: false,
      translateValues: true,
      reviveValues: true,
    });
    if (!x) return undefined;
    const date: unknown = x.DateTimeOriginal ?? x.CreateDate ?? x.ModifyDate;
    const out: ExifSummary = {
      takenAt: date instanceof Date && !Number.isNaN(date.getTime()) ? localIso(date) : undefined,
      make: str(x.Make),
      model: str(x.Model),
      lens: str(x.LensModel),
      exposureTime: num(x.ExposureTime),
      fNumber: num(x.FNumber),
      iso: num(x.ISO ?? x.ISOSpeedRatings),
      focalLength: num(x.FocalLength),
      artist: str(x.Artist),
      copyright: str(x.Copyright),
      orientation: num(x.Orientation),
    };
    if (typeof x.latitude === 'number' && typeof x.longitude === 'number') {
      out.gps = { lat: x.latitude, lon: x.longitude, alt: num(x.GPSAltitude) };
    }
    return out;
  } catch {
    return undefined;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  if (Array.isArray(v)) v = v[0];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
