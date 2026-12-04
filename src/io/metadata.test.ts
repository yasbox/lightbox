// 書き出し JPEG へのメタデータ付与（metadata.ts）のテスト
// 実行: npx vitest run src/io/metadata.test.ts
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import piexif from 'piexifjs';
import exifr from 'exifr';
import decodeJpeg, { init as initJpegDecoder } from '@jsquash/jpeg/decode';
import {
  addJpegMetadata,
  binaryStringToBytes,
  bytesToBinaryString,
  getSrgbProfile,
  type JpegMetadataOptions,
} from './metadata';

// @types/node は入れていないので、使う関数だけ型を付けて fs を動的に読み込む
const { readFileSync } = (await import(/* @vite-ignore */ 'node:fs' as string)) as {
  readFileSync(path: URL): Uint8Array;
};
const readLocal = (rel: string): Uint8Array => new Uint8Array(readFileSync(new URL(rel, import.meta.url)));

const { ImageIFD, ExifIFD, GPSIFD, InteropIFD } = piexif;

// ---------------------------------------------------------------------------
// テスト用データと補助関数

function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** MozJPEG（@jsquash/jpeg、品質 75）で作った 8×8 のプログレッシブ JPEG。書き出し側と同じく APP0（JFIF）だけを含む */
const BASE_JPEG = fromBase64(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAgICAgJCAkKCgkNDgwODRMREBARExwUFhQWFBwrGx8bGx8bKyYuJSMlLiZENS8vNUROQj5CTl9VVV93cXecnNEBCAgICAkICQoKCQ0ODA4NExEQEBETHBQWFBYUHCsbHxsbHxsrJi4lIyUuJkQ1Ly81RE5CPkJOX1VVX3dxd5yc0f/CABEIAAgACAMBIgACEQEDEQH/xAAoAAEBAAAAAAAAAAAAAAAAAAAABAEBAQAAAAAAAAAAAAAAAAAAAwX/2gAMAwEAAhADEAAAAIROf//EABgQAAIDAAAAAAAAAAAAAAAAAAAFBiMy/9oACAEBAAE/AFMUzWf/xAAZEQABBQAAAAAAAAAAAAAAAAAEAAEFEyP/2gAIAQIBAT8ALkzLn0X/xAAaEQAABwAAAAAAAAAAAAAAAAAAAwQFBhUj/9oACAEDAQE/AI88L60rUf/Z',
);

const ICC_FILE = readLocal('../assets/srgb.icc');

interface Seg {
  marker: number;
  /** マーカー先頭の位置 */
  offset: number;
  /** 長さ欄の後ろの中身（SOS の場合は以降すべて） */
  payload: Uint8Array;
}

/** テスト側で独立に JPEG のセグメントを読む（長さ欄が正しいことの検査を兼ねる） */
function segmentsOf(jpeg: Uint8Array): Seg[] {
  expect([jpeg[0], jpeg[1]]).toEqual([0xff, 0xd8]);
  const segs: Seg[] = [];
  let p = 2;
  for (;;) {
    expect(jpeg[p]).toBe(0xff);
    const marker = jpeg[p + 1];
    if (marker === 0xda) {
      segs.push({ marker, offset: p, payload: jpeg.subarray(p + 4) });
      return segs;
    }
    const end = p + 2 + ((jpeg[p + 2] << 8) | jpeg[p + 3]);
    expect(end).toBeLessThanOrEqual(jpeg.length);
    segs.push({ marker, offset: p, payload: jpeg.subarray(p + 4, end) });
    p = end;
  }
}

const head = (b: Uint8Array, n: number): string => String.fromCharCode(...b.subarray(0, n));
const isExif = (s: Seg): boolean => s.marker === 0xe1 && head(s.payload, 6) === 'Exif\0\0';
const isIcc = (s: Seg): boolean => s.marker === 0xe2 && head(s.payload, 12) === 'ICC_PROFILE\0';

/** APP 以外の最初のセグメント（DQT / SOF など）から後ろ = 画像データ本体 */
function imageData(jpeg: Uint8Array): Uint8Array {
  const first = segmentsOf(jpeg).find((s) => s.marker < 0xe0 || s.marker > 0xef);
  if (!first) throw new Error('画像データが見つかりません');
  return jpeg.subarray(first.offset);
}

function readExif(jpeg: Uint8Array): piexif.ExifDict | null {
  const seg = segmentsOf(jpeg).find(isExif);
  return seg ? piexif.load(bytesToBinaryString(seg.payload)) : null;
}

const exifrOptions = { translateValues: false, reviveValues: false, tiff: true, exif: true, gps: true };

/** 生の APP セグメントを作る */
function rawSegment(marker: number, payload: Uint8Array | string): Uint8Array {
  const body = typeof payload === 'string' ? binaryStringToBytes(payload) : payload;
  const len = body.length + 2;
  return Uint8Array.of(0xff, marker, len >> 8, len & 0xff, ...body);
}

/** BASE_JPEG の APP0 の直後にセグメントを差し込む */
function withSegments(...segs: Uint8Array[]): Uint8Array {
  const app0End = 4 + ((BASE_JPEG[4] << 8) | BASE_JPEG[5]);
  const parts = [BASE_JPEG.subarray(0, app0End), ...segs, BASE_JPEG.subarray(app0End)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const CAMERA_GPS = { lat: 35.658581, lon: 139.745433 };

/** カメラで撮った元ファイルを模したもの（向き 6、GPS、MakerNote、サムネイル付き） */
function makeCameraOriginal(): Uint8Array {
  const dict: piexif.ExifDict = {
    '0th': {
      [ImageIFD.Make]: 'Canon',
      [ImageIFD.Model]: 'Canon EOS R5',
      [ImageIFD.Orientation]: 6,
      [ImageIFD.XResolution]: [72, 1],
      [ImageIFD.YResolution]: [72, 1],
      [ImageIFD.ResolutionUnit]: 2,
      [ImageIFD.Software]: 'Firmware Version 1.8.1',
      [ImageIFD.Artist]: 'Taro Yamada',
      [ImageIFD.Copyright]: '(c) 2025 Taro Yamada',
    },
    Exif: {
      [ExifIFD.DateTimeOriginal]: '2025:05:03 14:22:10',
      [0x9011]: '+09:00', // OffsetTimeOriginal
      [ExifIFD.ExposureTime]: [1, 250],
      [ExifIFD.FNumber]: [28, 10],
      [ExifIFD.ISOSpeedRatings]: 400,
      [ExifIFD.ColorSpace]: 65535,
      [ExifIFD.PixelXDimension]: 8192,
      [ExifIFD.PixelYDimension]: 5464,
      [ExifIFD.MakerNote]: 'M'.repeat(2000),
    },
    GPS: {
      [GPSIFD.GPSVersionID]: [2, 2, 0, 0],
      [GPSIFD.GPSLatitudeRef]: 'N',
      [GPSIFD.GPSLatitude]: piexif.GPSHelper.degToDmsRational(CAMERA_GPS.lat),
      [GPSIFD.GPSLongitudeRef]: 'E',
      [GPSIFD.GPSLongitude]: piexif.GPSHelper.degToDmsRational(CAMERA_GPS.lon),
    },
    Interop: { [InteropIFD.InteroperabilityIndex]: 'R03' },
    '1st': { [ImageIFD.Compression]: 6 },
    thumbnail: bytesToBinaryString(BASE_JPEG),
  };
  return binaryStringToBytes(piexif.insert(piexif.dump(dict), bytesToBinaryString(BASE_JPEG)));
}

const baseOpts: JpegMetadataOptions = {
  mode: 'all',
  removeGps: false,
  embedSrgb: true,
  width: 1200,
  height: 800,
};

async function decodePixels(jpeg: Uint8Array): Promise<{ width: number; height: number; data: number[] }> {
  const img = await decodeJpeg(jpeg.slice().buffer);
  return { width: img.width, height: img.height, data: Array.from(img.data) };
}

let basePixels: Awaited<ReturnType<typeof decodePixels>>;

beforeAll(async () => {
  // Node では wasm を fetch できないので、コンパイル済みのモジュールを直接渡す
  const wasm = await WebAssembly.compile(
    readLocal('../../node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm').slice(),
  );
  await initJpegDecoder({
    // Emscripten が受け取るのは Instance（jSquash の型定義では Module となっているが実装は Instance）
    instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) => {
      const instance = new WebAssembly.Instance(wasm, imports);
      done(instance);
      return instance.exports;
    },
  });
  basePixels = await decodePixels(BASE_JPEG);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe('前提', () => {
  it('srgb.icc は正しい ICC ヘッダーを持ち、埋め込み用のバイト列と一致する', () => {
    expect(ICC_FILE.length).toBe(456);
    expect(head(ICC_FILE.subarray(36), 4)).toBe('acsp');
    const size = ((ICC_FILE[0] << 24) | (ICC_FILE[1] << 16) | (ICC_FILE[2] << 8) | ICC_FILE[3]) >>> 0;
    expect(size).toBe(ICC_FILE.length);
    expect(getSrgbProfile()).toEqual(ICC_FILE);
  });

  it('バイナリ文字列との変換は全バイト値・長いデータで往復する', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(binaryStringToBytes(bytesToBinaryString(all))).toEqual(all);
    const big = Uint8Array.from({ length: 100_003 }, (_, i) => (i * 7919) & 0xff);
    expect(binaryStringToBytes(bytesToBinaryString(big))).toEqual(big);
    expect(() => binaryStringToBytes('あ')).toThrow();
  });

  it('テスト用の元ファイルには向き 6・サムネイル・MakerNote・GPS が入っている', () => {
    const exif = readExif(makeCameraOriginal())!;
    expect(exif['0th']![ImageIFD.Orientation]).toBe(6);
    expect(exif.thumbnail).toBeTruthy();
    expect(exif.Exif![ExifIFD.MakerNote]).toHaveLength(2000);
    expect(exif.GPS![GPSIFD.GPSLatitudeRef]).toBe('N');
  });
});

describe('mode: none', () => {
  it('EXIF なし・sRGB の ICC_PROFILE だけを入れ、画像データは変えない', async () => {
    const out = addJpegMetadata(BASE_JPEG, { ...baseOpts, mode: 'none', original: makeCameraOriginal() });
    const segs = segmentsOf(out);

    expect(segs.some((s) => s.marker === 0xe1)).toBe(false);
    // 並びは SOI → APP0（JFIF）→ APP2（ICC）→ 元の DQT 以降
    expect(segs[0].marker).toBe(0xe0);
    expect(head(segs[0].payload, 5)).toBe('JFIF\0');
    expect(isIcc(segs[1])).toBe(true);
    const icc = segs.filter(isIcc);
    expect(icc).toHaveLength(1);
    expect([icc[0].payload[12], icc[0].payload[13]]).toEqual([1, 1]); // 1 個中の 1 番目
    expect(icc[0].payload.subarray(14)).toEqual(ICC_FILE);

    expect(imageData(out)).toEqual(imageData(BASE_JPEG));
    expect(await decodePixels(out)).toEqual(basePixels);

    // 別の実装（exifr）でもプロファイルとして読める
    const parsed = await exifr.parse(out, { icc: true, tiff: false });
    expect(parsed.ProfileFileSignature).toBe('acsp');
    expect(parsed.ProfileDescription).toBe('uRGB');
  });

  it('embedSrgb: false なら何も足さない（元のまま）', () => {
    const out = addJpegMetadata(BASE_JPEG, { ...baseOpts, mode: 'none', embedSrgb: false });
    expect(out).toEqual(BASE_JPEG);
  });
});

describe('mode: all（元ファイルの EXIF を引き継ぐ）', () => {
  it('撮影情報を残し、向き・画素数・ソフトウェア名を書き換え、サムネイルと MakerNote を落とす', async () => {
    const out = addJpegMetadata(BASE_JPEG, {
      ...baseOpts,
      original: makeCameraOriginal(),
      software: 'Photo Editor 0.1',
    });
    const segs = segmentsOf(out);
    // SOI → APP0 → APP1（EXIF）→ APP2（ICC）→ DQT 以降
    expect(segs.slice(0, 4).map((s) => s.marker)).toEqual([0xe0, 0xe1, 0xe2, 0xdb]);
    expect(segs.filter(isExif)).toHaveLength(1);
    expect(imageData(out)).toEqual(imageData(BASE_JPEG));
    expect(await decodePixels(out)).toEqual(basePixels);

    const exif = readExif(out)!;
    const zeroth = exif['0th']!;
    expect(zeroth[ImageIFD.Make]).toBe('Canon');
    expect(zeroth[ImageIFD.Model]).toBe('Canon EOS R5');
    expect(zeroth[ImageIFD.Orientation]).toBe(1);
    expect(zeroth[ImageIFD.Software]).toBe('Photo Editor 0.1');
    expect(zeroth[ImageIFD.Copyright]).toBe('(c) 2025 Taro Yamada');
    expect(exif.Exif![ExifIFD.DateTimeOriginal]).toBe('2025:05:03 14:22:10');
    expect(exif.Exif![0x9011]).toBe('+09:00');
    expect(exif.Exif![ExifIFD.ExposureTime]).toEqual([1, 250]);
    expect(exif.Exif![ExifIFD.PixelXDimension]).toBe(1200);
    expect(exif.Exif![ExifIFD.PixelYDimension]).toBe(800);
    expect(exif.Exif![ExifIFD.ColorSpace]).toBe(1); // sRGB を埋め込むので Uncalibrated から sRGB へ
    expect(exif.Interop![InteropIFD.InteroperabilityIndex]).toBe('R98');
    expect(ExifIFD.MakerNote in exif.Exif!).toBe(false);
    expect(exif.thumbnail).toBeNull();
    expect(Object.keys(exif['1st']!)).toHaveLength(0);
    expect(exif.GPS![GPSIFD.GPSLatitudeRef]).toBe('N');

    // 別の実装（exifr）でも同じ値が読める
    const parsed = await exifr.parse(out, exifrOptions);
    expect(parsed.Orientation).toBe(1);
    expect(parsed.Model).toBe('Canon EOS R5');
    expect(parsed.latitude).toBeCloseTo(CAMERA_GPS.lat, 4);
    expect(parsed.longitude).toBeCloseTo(CAMERA_GPS.lon, 4);
  });

  it('removeGps: true なら GPS IFD もポインタも残さない', async () => {
    const out = addJpegMetadata(BASE_JPEG, { ...baseOpts, original: makeCameraOriginal(), removeGps: true });
    const exif = readExif(out)!;
    expect(Object.keys(exif.GPS!)).toHaveLength(0);
    expect(ImageIFD.GPSTag in exif['0th']!).toBe(false);
    expect(exif['0th']![ImageIFD.Make]).toBe('Canon');
    expect(await exifr.gps(out)).toBeUndefined();
  });

  it('元ファイルの EXIF はサムネイル込みでも書き出し後は小さくなる', () => {
    const original = makeCameraOriginal();
    const out = addJpegMetadata(BASE_JPEG, baseOpts);
    const withExif = addJpegMetadata(BASE_JPEG, { ...baseOpts, original });
    const originalExifLen = segmentsOf(original).find(isExif)!.payload.length;
    const outExifLen = segmentsOf(withExif).find(isExif)!.payload.length;
    expect(outExifLen).toBeLessThan(originalExifLen - 2000); // MakerNote 2000 バイト + サムネイル分
    expect(withExif.length).toBeGreaterThan(out.length);
  });
});

describe('mode: all（撮影情報の要約から作る）', () => {
  const summaryOpts: JpegMetadataOptions = {
    ...baseOpts,
    software: 'Photo Editor 0.1',
    exif: {
      takenAt: '2025-05-03T14:22:10',
      make: 'FUJIFILM',
      model: 'X-T5',
      lens: 'XF23mmF1.4 R LM WR',
      exposureTime: 1 / 250,
      fNumber: 1.4,
      iso: 640,
      focalLength: 23,
      artist: '山田太郎',
      copyright: '© 2025 山田太郎',
      gps: { lat: 35.681236, lon: 139.767125, alt: 12.3 },
      orientation: 6,
    },
  };

  it('各項目を正しい型・値で書く', async () => {
    // original が JPEG でない（HEIC など）場合も要約から作る
    const out = addJpegMetadata(BASE_JPEG, { ...summaryOpts, original: Uint8Array.of(0, 0, 0, 0x18, 0x66, 0x74) });
    const exif = readExif(out)!;
    const zeroth = exif['0th']!;
    const sub = exif.Exif!;
    const gps = exif.GPS!;
    const ratio = (r: [number, number]): number => r[0] / r[1];
    const decodeUtf8 = (s: string): string => new TextDecoder().decode(binaryStringToBytes(s));

    expect(zeroth[ImageIFD.Make]).toBe('FUJIFILM');
    expect(zeroth[ImageIFD.Model]).toBe('X-T5');
    expect(zeroth[ImageIFD.Orientation]).toBe(1);
    expect(zeroth[ImageIFD.Software]).toBe('Photo Editor 0.1');
    expect(decodeUtf8(zeroth[ImageIFD.Artist])).toBe('山田太郎');
    expect(decodeUtf8(zeroth[ImageIFD.Copyright])).toBe('© 2025 山田太郎');
    expect(sub[ExifIFD.LensModel]).toBe('XF23mmF1.4 R LM WR');
    expect(sub[ExifIFD.DateTimeOriginal]).toBe('2025:05:03 14:22:10');
    expect(sub[ExifIFD.DateTimeDigitized]).toBe('2025:05:03 14:22:10');
    expect(sub[ExifIFD.ExposureTime]).toEqual([1, 250]);
    expect(ratio(sub[ExifIFD.FNumber])).toBeCloseTo(1.4, 6);
    expect(ratio(sub[ExifIFD.FocalLength])).toBeCloseTo(23, 6);
    expect(sub[ExifIFD.ISOSpeedRatings]).toBe(640);
    expect(sub[ExifIFD.PixelXDimension]).toBe(1200);
    expect(sub[ExifIFD.PixelYDimension]).toBe(800);
    expect(sub[ExifIFD.ExifVersion]).toBe('0230');
    expect(gps[GPSIFD.GPSLatitudeRef]).toBe('N');
    expect(gps[GPSIFD.GPSLongitudeRef]).toBe('E');
    expect(piexif.GPSHelper.dmsRationalToDeg(gps[GPSIFD.GPSLatitude], 'N')).toBeCloseTo(35.681236, 6);
    expect(piexif.GPSHelper.dmsRationalToDeg(gps[GPSIFD.GPSLongitude], 'E')).toBeCloseTo(139.767125, 6);
    expect(gps[GPSIFD.GPSAltitudeRef]).toBe(0);
    expect(ratio(gps[GPSIFD.GPSAltitude])).toBeCloseTo(12.3, 6);
    expect(exif.thumbnail).toBeNull();

    const parsed = await exifr.parse(out, exifrOptions);
    expect(parsed.Artist).toBe('山田太郎');
    expect(parsed.ExposureTime).toBeCloseTo(0.004, 10);
    expect(parsed.FNumber).toBeCloseTo(1.4, 6);
    expect(parsed.latitude).toBeCloseTo(35.681236, 6);
    expect(parsed.longitude).toBeCloseTo(139.767125, 6);
    expect(await decodePixels(out)).toEqual(basePixels);
  });

  it('南半球・西経・海面下と、端数のある値', () => {
    const out = addJpegMetadata(BASE_JPEG, {
      ...baseOpts,
      exif: { exposureTime: 2.5, focalLength: 35, gps: { lat: -33.8568, lon: -151.2153, alt: -4.5 } },
    });
    const exif = readExif(out)!;
    const gps = exif.GPS!;
    expect(exif.Exif![ExifIFD.ExposureTime]).toEqual([5, 2]);
    expect(exif.Exif![ExifIFD.FocalLength]).toEqual([35, 1]);
    expect(gps[GPSIFD.GPSLatitudeRef]).toBe('S');
    expect(gps[GPSIFD.GPSLongitudeRef]).toBe('W');
    expect(piexif.GPSHelper.dmsRationalToDeg(gps[GPSIFD.GPSLatitude], 'S')).toBeCloseTo(-33.8568, 6);
    expect(piexif.GPSHelper.dmsRationalToDeg(gps[GPSIFD.GPSLongitude], 'W')).toBeCloseTo(-151.2153, 6);
    expect(gps[GPSIFD.GPSAltitudeRef]).toBe(1);
    expect(gps[GPSIFD.GPSAltitude]).toEqual([450, 100]);
  });

  it('removeGps: true なら要約の位置情報も書かない', () => {
    const out = addJpegMetadata(BASE_JPEG, { ...summaryOpts, removeGps: true });
    const exif = readExif(out)!;
    expect(Object.keys(exif.GPS!)).toHaveLength(0);
    expect(ImageIFD.GPSTag in exif['0th']!).toBe(false);
  });

  it('要約がなくても向き・画素数・ソフトウェア名だけの EXIF を書く', () => {
    const out = addJpegMetadata(BASE_JPEG, { ...baseOpts, software: 'Photo Editor 0.1' });
    const exif = readExif(out)!;
    expect(exif['0th']![ImageIFD.Orientation]).toBe(1);
    expect(exif['0th']![ImageIFD.Software]).toBe('Photo Editor 0.1');
    expect(exif.Exif![ExifIFD.PixelXDimension]).toBe(1200);
    expect(ImageIFD.Make in exif['0th']!).toBe(false);
  });
});

describe('mode: copyright', () => {
  const onlyCopyrightTags = (exif: piexif.ExifDict): void => {
    expect(Object.keys(exif['0th']!).map(Number).sort((a, b) => a - b)).toEqual([
      ImageIFD.Artist,
      ImageIFD.Copyright,
    ]);
    expect(Object.keys(exif.Exif!)).toHaveLength(0);
    expect(Object.keys(exif.GPS!)).toHaveLength(0);
    expect(Object.keys(exif['1st']!)).toHaveLength(0);
    expect(exif.thumbnail).toBeNull();
  };

  it('元ファイルの作者名と著作権表示だけを書く', () => {
    const out = addJpegMetadata(BASE_JPEG, {
      ...baseOpts,
      mode: 'copyright',
      original: makeCameraOriginal(),
      software: 'Photo Editor 0.1',
      exif: { artist: '別の人', copyright: '別の表示' },
    });
    const exif = readExif(out)!;
    onlyCopyrightTags(exif);
    expect(exif['0th']![ImageIFD.Artist]).toBe('Taro Yamada');
    expect(exif['0th']![ImageIFD.Copyright]).toBe('(c) 2025 Taro Yamada');
    expect(segmentsOf(out).filter(isIcc)).toHaveLength(1);
  });

  it('元ファイルがなければ要約から書く', async () => {
    const out = addJpegMetadata(BASE_JPEG, {
      ...baseOpts,
      mode: 'copyright',
      exif: { make: 'FUJIFILM', artist: '山田太郎', copyright: '© 2025 山田太郎', gps: { lat: 35, lon: 139 } },
    });
    onlyCopyrightTags(readExif(out)!);
    const parsed = await exifr.parse(out, exifrOptions);
    expect(parsed.Artist).toBe('山田太郎');
    expect(parsed.Copyright).toBe('© 2025 山田太郎');
  });

  it('どちらにもなければ EXIF を書かない（ICC は入れる）', () => {
    const original = binaryStringToBytes(
      piexif.insert(piexif.dump({ '0th': { [ImageIFD.Make]: 'Canon' } }), bytesToBinaryString(BASE_JPEG)),
    );
    const out = addJpegMetadata(BASE_JPEG, { ...baseOpts, mode: 'copyright', original, exif: { make: 'Canon' } });
    const segs = segmentsOf(out);
    expect(segs.some((s) => s.marker === 0xe1)).toBe(false);
    expect(segs.filter(isIcc)).toHaveLength(1);
  });
});

describe('壊れた EXIF', () => {
  /** TIFF ヘッダー（ビッグエンディアン）＋ 0th IFD（項目 1 つ）を手で組み立てる */
  const tiffWithEntry = (tag: number, type: number, count: number): string =>
    'MM\0\x2a\0\0\0\x08' +
    '\0\x01' +
    String.fromCharCode(tag >> 8, tag & 0xff, 0, type) +
    String.fromCharCode(count >>> 24, (count >>> 16) & 0xff, (count >>> 8) & 0xff, count & 0xff) +
    '\0\0\0\0' +
    '\0\0\0\0';

  const brokenExifs: Record<string, string> = {
    '0th IFD の位置が範囲外': 'Exif\0\0MM\0\x2a\xff\xff\xff\xf0',
    'TIFF ヘッダーではない': 'Exif\0\0garbage!garbage!',
    // piexifjs にそのまま渡すと 20 億要素ぶんの文字列を作ろうとして固まる
    '件数が巨大': 'Exif\0\0' + tiffWithEntry(ImageIFD.Orientation, 3, 0x7fffffff),
    '未知の型': 'Exif\0\0' + tiffWithEntry(ImageIFD.Orientation, 11, 1),
    '途中で切れている': bytesToBinaryString(segmentsOf(makeCameraOriginal()).find(isExif)!.payload).slice(0, 120),
  };

  for (const [name, payload] of Object.entries(brokenExifs)) {
    it(`${name}: 例外を投げず、EXIF なし・ICC ありの正しい JPEG を返す`, async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const original = withSegments(rawSegment(0xe1, payload));
      for (const mode of ['all', 'copyright'] as const) {
        const out = addJpegMetadata(BASE_JPEG, { ...baseOpts, mode, original });
        const segs = segmentsOf(out);
        expect(segs.some((s) => s.marker === 0xe1)).toBe(false);
        expect(segs.filter(isIcc)).toHaveLength(1);
        expect(imageData(out)).toEqual(imageData(BASE_JPEG));
        expect(await decodePixels(out)).toEqual(basePixels);
      }
    });
  }

  it('元ファイルの EXIF が壊れていて要約があれば、要約から書く', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const original = withSegments(rawSegment(0xe1, brokenExifs['件数が巨大']));
    const out = addJpegMetadata(BASE_JPEG, { ...baseOpts, original, exif: { make: 'FUJIFILM' } });
    const exif = readExif(out)!;
    expect(exif['0th']![ImageIFD.Make]).toBe('FUJIFILM');
    expect(exif['0th']![ImageIFD.Orientation]).toBe(1);
  });

  it('piexifjs の型表と食い違う値は捨てて、残りは書く', () => {
    // そのまま piexifjs に書かせると例外になる（＝EXIF ごと失う）値を混ぜた 0th IFD
    const tiff =
      'MM\0\x2a\0\0\0\x08' +
      '\0\x03' +
      '\x01\x0f\0\x02\0\0\0\x04Abc\0' + // Make = "Abc"（4 バイトなので値欄に直接入る）
      '\x01\x28\0\x02\0\0\0\x02x\0\0\0' + // ResolutionUnit（本来 SHORT）が ASCII
      '\x02\x13\0\x04\0\0\0\x01\0\x01\x11\x70' + // YCbCrPositioning（本来 SHORT）が LONG の 70000
      '\0\0\0\0';
    const original = withSegments(rawSegment(0xe1, 'Exif\0\0' + tiff));
    const exif = readExif(addJpegMetadata(BASE_JPEG, { ...baseOpts, original }))!;
    expect(exif['0th']![ImageIFD.Make]).toBe('Abc');
    expect(exif['0th']![ImageIFD.Orientation]).toBe(1);
    expect(ImageIFD.ResolutionUnit in exif['0th']!).toBe(false);
    expect(ImageIFD.YCbCrPositioning in exif['0th']!).toBe(false);
  });

  it('リトルエンディアン（多くのカメラの形式）の EXIF も検査を通って読める', () => {
    const tiff =
      'II\x2a\0\x08\0\0\0' +
      '\x02\0' +
      '\x0f\x01\x02\0\x04\0\0\0Abc\0' + // Make = "Abc"
      '\x12\x01\x03\0\x01\0\0\0\x06\0\0\0' + // Orientation = 6
      '\0\0\0\0';
    const original = withSegments(rawSegment(0xe1, 'Exif\0\0' + tiff));
    const exif = readExif(addJpegMetadata(BASE_JPEG, { ...baseOpts, original }))!;
    expect(exif['0th']![ImageIFD.Make]).toBe('Abc');
    expect(exif['0th']![ImageIFD.Orientation]).toBe(1);
  });

  it('入力が JPEG でなければ例外を投げる', () => {
    expect(() => addJpegMetadata(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0, 0), baseOpts)).toThrow();
    expect(() => addJpegMetadata(new Uint8Array(0), baseOpts)).toThrow();
    // SOI はあるが中身が壊れている
    expect(() => addJpegMetadata(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff), baseOpts)).toThrow();
  });
});

describe('入力に既にあるメタデータ', () => {
  const oldIcc = Uint8Array.of(...binaryStringToBytes('ICC_PROFILE\0'), 1, 1, ...new Uint8Array(128).fill(7));
  const cameraExif = segmentsOf(makeCameraOriginal()).find(isExif)!.payload;
  const input = withSegments(
    rawSegment(0xe1, cameraExif),
    rawSegment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'),
    rawSegment(0xe2, oldIcc),
    rawSegment(0xe2, 'FPXR\0\0\0\0'),
  );

  it('APP1（EXIF/XMP）と APP2 の ICC_PROFILE を取り除いてから入れ直す', async () => {
    const out = addJpegMetadata(input, { ...baseOpts, exif: { make: 'FUJIFILM' } });
    const segs = segmentsOf(out);
    expect(segs.filter((s) => s.marker === 0xe1)).toHaveLength(1);
    const icc = segs.filter(isIcc);
    expect(icc).toHaveLength(1);
    expect(icc[0].payload.subarray(14)).toEqual(ICC_FILE);
    // ICC 以外の APP2 は残す
    expect(segs.filter((s) => s.marker === 0xe2 && head(s.payload, 5) === 'FPXR\0')).toHaveLength(1);
    expect(readExif(out)!['0th']![ImageIFD.Make]).toBe('FUJIFILM');
    expect(imageData(out)).toEqual(imageData(BASE_JPEG));
    expect(await decodePixels(out)).toEqual(basePixels);
  });

  it('mode: none・embedSrgb: false なら EXIF/XMP/ICC はすべてなくなる', () => {
    const out = addJpegMetadata(input, { ...baseOpts, mode: 'none', embedSrgb: false });
    const segs = segmentsOf(out);
    expect(segs.some((s) => s.marker === 0xe1)).toBe(false);
    expect(segs.some(isIcc)).toBe(false);
    expect(segs.map((s) => s.marker).slice(0, 3)).toEqual([0xe0, 0xe2, 0xdb]);
  });
});
