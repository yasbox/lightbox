// 書き出した JPEG にメタデータ（EXIF と ICC プロファイル）を付け足す
//
// 書き出し側（MozJPEG）の JPEG には JFIF の APP0 しか入っていないので、設定に応じて
// APP1（EXIF）と APP2（ICC_PROFILE）を SOI/APP0 の直後に差し込む。画像データ本体には触れない。
// EXIF の読み書きは piexifjs に任せるが、piexifjs は壊れたデータや型の食い違いに弱いので
// 渡す前後で検査・整形し、メタデータの問題で書き出しそのものが失敗しないようにしている。
import piexif from 'piexifjs';
import type { ExifSummary } from '../model/types';
import { SRGB_ICC_BASE64 } from '../assets/srgbIcc';

export type MetadataMode = 'all' | 'copyright' | 'none';

export interface JpegMetadataOptions {
  /** 元画像が JPEG だった場合の元ファイルの中身（EXIF をそのまま引き継ぐため） */
  original?: Uint8Array;
  /** 元画像から読んだ撮影情報（元画像が JPEG でない、または EXIF がない場合に使う） */
  exif?: ExifSummary;
  mode: MetadataMode;
  /** 位置情報を消す（mode が 'all' のときだけ意味がある） */
  removeGps: boolean;
  /** sRGB の ICC プロファイルを APP2 の ICC_PROFILE として埋め込む */
  embedSrgb: boolean;
  /** 書き出した画像の大きさ（ピクセル） */
  width: number;
  height: number;
  /** EXIF を書くときに Software タグへ入れる名前 */
  software?: string;
}

type Ifd = Record<number, unknown>;
type ExifDict = piexif.ExifDict;

/** APP セグメントに入れられる中身の最大長（長さ欄 2 バイトを除く） */
const MAX_SEGMENT_PAYLOAD = 65533;

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const EXIF_ID = ascii('Exif\0\0');
const ICC_ID = ascii('ICC_PROFILE\0');

const M_APP0 = 0xe0;
const M_APP1 = 0xe1;
const M_APP2 = 0xe2;

const { ImageIFD, ExifIFD, GPSIFD, InteropIFD } = piexif;

// piexifjs 1.0.6 のタグ表には Exif 2.31 のタイムゾーン関連タグがなく、表にないタグは
// 読み込み時に捨てられてしまう。元ファイルの撮影時刻のずれ（+09:00 など）を残すために足しておく。
for (const [tag, name] of [
  [0x9010, 'OffsetTime'],
  [0x9011, 'OffsetTimeOriginal'],
  [0x9012, 'OffsetTimeDigitized'],
] as const) {
  piexif.TAGS.Exif[tag] ??= { name, type: 'Ascii' };
}

/**
 * 書き出した JPEG に EXIF と sRGB プロファイルを付け足した新しいバイト列を返す。
 * 既存の APP1（EXIF/XMP）と APP2 の ICC_PROFILE は必ず取り除く。
 * EXIF の読み書きに失敗しても例外は投げず、EXIF なしで続ける。`jpeg` が JPEG でないときだけ例外を投げる。
 */
export function addJpegMetadata(jpeg: Uint8Array, opts: JpegMetadataOptions): Uint8Array {
  const { segments, body } = splitHeader(jpeg);

  let exif: Uint8Array | null = null;
  try {
    exif = buildExif(opts);
  } catch (e) {
    console.warn('EXIF を書き込めなかったため省略します', e);
  }
  const icc = opts.embedSrgb ? iccSegments(srgbProfile()) : [];

  const parts: Uint8Array[] = [jpeg.subarray(0, 2)];
  let i = 0;
  // 先頭の APP0（JFIF）は SOI の直後に置いたままにする
  for (; i < segments.length && segments[i].marker === M_APP0; i++) {
    parts.push(jpeg.subarray(segments[i].start, segments[i].end));
  }
  if (exif) parts.push(makeSegment(M_APP1, exif));
  parts.push(...icc);
  for (; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.marker === M_APP1 || isIccSegment(jpeg, seg)) continue;
    parts.push(jpeg.subarray(seg.start, seg.end));
  }
  parts.push(jpeg.subarray(body));
  return concat(parts);
}

// ---------------------------------------------------------------------------
// バイナリ文字列（piexifjs が扱う latin1 の文字列）との変換

/** バイト列を 1 文字 1 バイトの文字列にする（長いデータでも引数の上限を超えないよう分割する） */
export function bytesToBinaryString(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let s = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return s;
}

/** 1 文字 1 バイトの文字列をバイト列に戻す。0xFF を超える文字があれば例外（化けたまま書かないため） */
export function binaryStringToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0xff) throw new Error('バイナリ文字列に 1 バイトを超える文字があります');
    out[i] = c;
  }
  return out;
}

const textEncoder = new TextEncoder();

/** EXIF の文字列欄に入れるため UTF-8 のバイナリ文字列にする（日本語の作者名などを化けさせない） */
function utf8(s: string): string {
  return bytesToBinaryString(textEncoder.encode(s));
}

// ---------------------------------------------------------------------------
// sRGB プロファイル（APP2）

let srgbCache: Uint8Array | null = null;

function srgbProfile(): Uint8Array {
  srgbCache ??= binaryStringToBytes(atob(SRGB_ICC_BASE64));
  return srgbCache;
}

/** 埋め込みに使う sRGB ICC プロファイルのバイト列（コピーを返す） */
export function getSrgbProfile(): Uint8Array {
  return srgbProfile().slice();
}

/** ICC プロファイルを APP2 の ICC_PROFILE セグメントにする（64KB を超える場合は分割） */
function iccSegments(profile: Uint8Array): Uint8Array[] {
  const maxChunk = MAX_SEGMENT_PAYLOAD - ICC_ID.length - 2;
  const count = Math.ceil(profile.length / maxChunk);
  if (count === 0 || count > 255) return [];
  const segs: Uint8Array[] = [];
  for (let n = 0; n < count; n++) {
    const chunk = profile.subarray(n * maxChunk, (n + 1) * maxChunk);
    // "ICC_PROFILE\0" + 通し番号（1 始まり）+ 総数 + 中身
    segs.push(makeSegment(M_APP2, concat([ICC_ID, Uint8Array.of(n + 1, count), chunk])));
  }
  return segs;
}

// ---------------------------------------------------------------------------
// JPEG のセグメント操作

interface Segment {
  /** マーカーの 2 バイト目（0xE1 など） */
  marker: number;
  /** マーカー先頭（0xFF）の位置 */
  start: number;
  /** セグメントの終わり（次のマーカーの位置） */
  end: number;
}

/** SOS（画像データ本体）の手前までをセグメントに分ける。JPEG でなければ例外 */
function splitHeader(jpeg: Uint8Array): { segments: Segment[]; body: number } {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    throw new Error('JPEG ではありません');
  }
  const segments: Segment[] = [];
  let pos = 2;
  for (;;) {
    if (pos + 1 >= jpeg.length || jpeg[pos] !== 0xff) throw new Error('JPEG の構造が壊れています');
    // マーカーの前に詰め物の 0xFF が続くことがある
    while (jpeg[pos + 1] === 0xff && pos + 2 < jpeg.length) pos++;
    const marker = jpeg[pos + 1];
    // SOS 以降（EOI だけの場合も含む）は本体としてそのまま写す
    if (marker === 0xda || marker === 0xd9) return { segments, body: pos };
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      // 長さを持たないマーカー
      segments.push({ marker, start: pos, end: pos + 2 });
      pos += 2;
      continue;
    }
    if (pos + 3 >= jpeg.length) throw new Error('JPEG の構造が壊れています');
    const end = pos + 2 + ((jpeg[pos + 2] << 8) | jpeg[pos + 3]);
    if (end < pos + 4 || end > jpeg.length) throw new Error('JPEG の構造が壊れています');
    segments.push({ marker, start: pos, end });
    pos = end;
  }
}

function startsWith(bytes: Uint8Array, offset: number, prefix: Uint8Array): boolean {
  if (offset + prefix.length > bytes.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function isIccSegment(jpeg: Uint8Array, seg: Segment): boolean {
  return seg.marker === M_APP2 && startsWith(jpeg, seg.start + 4, ICC_ID);
}

function makeSegment(marker: number, payload: Uint8Array): Uint8Array {
  if (payload.length > MAX_SEGMENT_PAYLOAD) throw new Error('セグメントが大きすぎます');
  const seg = new Uint8Array(4 + payload.length);
  const len = payload.length + 2;
  seg[0] = 0xff;
  seg[1] = marker;
  seg[2] = len >> 8;
  seg[3] = len & 0xff;
  seg.set(payload, 4);
  return seg;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// EXIF の組み立て

/** 書き込む APP1 の中身（"Exif\0\0" から始まる）を作る。書かない場合は null */
function buildExif(opts: JpegMetadataOptions): Uint8Array | null {
  if (opts.mode === 'none') return null;
  const payload = findExifPayload(opts.original);
  const original = payload ? loadExif(payload) : null;

  if (opts.mode === 'copyright') {
    return attempt(() => buildCopyrightExif(original, opts.exif));
  }

  // 元ファイルの EXIF → 撮影情報の要約 の順に試し、どちらも使えなければ EXIF なし
  if (original) {
    const exif = attempt(() => dumpExif(finalizeAll(original, opts)));
    if (exif) return exif;
  }
  if (opts.exif || !payload) {
    return attempt(() => dumpExif(finalizeAll(dictFromSummary(opts.exif ?? {}), opts)));
  }
  return null;
}

function attempt(build: () => Uint8Array | null): Uint8Array | null {
  try {
    return build();
  } catch (e) {
    console.warn('EXIF を作れませんでした', e);
    return null;
  }
}

/**
 * 元ファイルが JPEG なら APP1 の EXIF（"Exif\0\0" から始まる部分）を取り出す。
 * 先頭から区画を順にたどり、見つけた時点で返す（後ろの大きな区画が読み込んだ範囲を超えていても EXIF は使える）。
 * JPEG でない・壊れている場合は null（元ファイルの EXIF を使わない）。
 */
function findExifPayload(file: Uint8Array | undefined): Uint8Array | null {
  if (!file || file.length < 4 || file[0] !== 0xff || file[1] !== 0xd8) return null;
  let p = 2;
  while (p + 4 <= file.length) {
    if (file[p] !== 0xff) return null;
    const marker = file[p + 1];
    if (marker === 0xff) {
      p++; // 詰め物
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null; // 画像データ・終わり
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2; // 長さを持たない区画
      continue;
    }
    const end = p + 2 + ((file[p + 2] << 8) | file[p + 3]);
    if (marker === M_APP1 && startsWith(file, p + 4, EXIF_ID)) return end <= file.length ? file.subarray(p + 4, end) : null;
    p = end;
  }
  return null;
}

/** 元ファイルの EXIF を読む。壊れていれば null */
function loadExif(payload: Uint8Array): ExifDict | null {
  try {
    checkTiff(payload.subarray(EXIF_ID.length));
    return piexif.load(bytesToBinaryString(payload));
  } catch (e) {
    console.warn('元ファイルの EXIF を読めませんでした', e);
    return null;
  }
}

/** TIFF の型ごとの 1 要素のバイト数（添字が型番号） */
const TIFF_TYPE_SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

/**
 * piexifjs に渡す前に IFD の構造を検査する。piexifjs は件数欄が壊れていると
 * 巨大な文字列を作ろうとして固まるので、件数 × 型のサイズがデータ長を超えるものがあれば諦める。
 * 範囲外の読み出しは DataView が RangeError を投げるので、それも「壊れている」扱いになる。
 */
function checkTiff(tiff: Uint8Array): void {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!le && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) throw new Error('TIFF ヘッダーが不正です');

  /** IFD の各項目を検査し、指定したポインタタグの値を返す */
  const walk = (offset: number, pointerTags: number[]): Map<number, number> => {
    const pointers = new Map<number, number>();
    const count = view.getUint16(offset, le);
    for (let i = 0; i < count; i++) {
      const p = offset + 2 + i * 12;
      const tag = view.getUint16(p, le);
      const size = TIFF_TYPE_SIZES[view.getUint16(p + 2, le)];
      if (size && view.getUint32(p + 4, le) * size > tiff.length) {
        throw new Error(`EXIF のタグ ${tag} の件数が不正です`);
      }
      if (pointerTags.includes(tag)) pointers.set(tag, view.getUint32(p + 8, le));
    }
    return pointers;
  };

  const zerothOffset = view.getUint32(4, le);
  const zeroth = walk(zerothOffset, [ImageIFD.ExifTag, ImageIFD.GPSTag]);
  const exifOffset = zeroth.get(ImageIFD.ExifTag);
  if (exifOffset !== undefined) {
    const interopOffset = walk(exifOffset, [ExifIFD.InteroperabilityTag]).get(
      ExifIFD.InteroperabilityTag,
    );
    if (interopOffset !== undefined) walk(interopOffset, []);
  }
  const gpsOffset = zeroth.get(ImageIFD.GPSTag);
  if (gpsOffset !== undefined) walk(gpsOffset, []);
  // 0th IFD の次（サムネイル用の 1st IFD）も piexifjs は読むので検査する
  const firstOffset = view.getUint32(zerothOffset + 2 + view.getUint16(zerothOffset, le) * 12, le);
  if (firstOffset !== 0) walk(firstOffset, []);
}

/** 書き出し画像では意味がなくなる（元ファイル内の位置を指す等の）0th IFD のタグ */
const STALE_ZEROTH_TAGS = [
  ImageIFD.StripOffsets,
  ImageIFD.StripByteCounts,
  ImageIFD.JPEGInterchangeFormat,
  ImageIFD.JPEGInterchangeFormatLength,
  ImageIFD.TileOffsets,
  ImageIFD.TileByteCounts,
  ImageIFD.InterColorProfile,
];

/** 'all' モードの仕上げ: 向き・画素数・ソフトウェア名を書き換え、サムネイル等を落とす */
function finalizeAll(src: ExifDict, opts: JpegMetadataOptions): ExifDict {
  const zeroth: Ifd = { ...src['0th'] };
  const exif: Ifd = { ...src.Exif };
  const gps: Ifd = { ...src.GPS };
  const interop: Ifd = { ...src.Interop };

  // 画素はすでに正立させてあるので向きは常に「回転なし」
  zeroth[ImageIFD.Orientation] = 1;
  for (const tag of STALE_ZEROTH_TAGS) delete zeroth[tag];
  // MakerNote は大きいうえ内部のオフセットが壊れやすいので引き継がない
  delete exif[ExifIFD.MakerNote];

  const { width, height } = opts;
  if (isInt(width, 1, 0xffffffff) && isInt(height, 1, 0xffffffff)) {
    exif[ExifIFD.PixelXDimension] = width;
    exif[ExifIFD.PixelYDimension] = height;
    if (ImageIFD.ImageWidth in zeroth) zeroth[ImageIFD.ImageWidth] = width;
    if (ImageIFD.ImageLength in zeroth) zeroth[ImageIFD.ImageLength] = height;
  }
  const software = opts.software?.trim();
  if (software) zeroth[ImageIFD.Software] = utf8(software);

  if (opts.embedSrgb) {
    // 埋め込むプロファイルと食い違わないよう色空間を sRGB にする（元が Adobe RGB 設定のカメラ等）
    exif[ExifIFD.ColorSpace] = 1;
    if (interop[InteropIFD.InteroperabilityIndex] === 'R03') {
      interop[InteropIFD.InteroperabilityIndex] = 'R98';
    }
  }

  // 1st IFD と thumbnail は入れない（埋め込みサムネイルは元画像のもので、補正が反映されていない）
  const out: ExifDict = { '0th': zeroth, Exif: exif };
  if (!opts.removeGps && Object.keys(gps).length > 0) {
    out.GPS = gps;
  } else {
    delete zeroth[ImageIFD.GPSTag];
  }
  if (Object.keys(interop).length > 0) out.Interop = interop;
  return out;
}

/** 撮影情報の要約から EXIF の辞書を作る（向きや画素数は finalizeAll で入れる） */
function dictFromSummary(s: ExifSummary): ExifDict {
  const zeroth: Ifd = {};
  const exif: Ifd = { [ExifIFD.ExifVersion]: '0230' };
  const gps: Ifd = {};

  const text = (v: string | undefined): string | undefined => {
    const t = v?.trim();
    return t ? utf8(t) : undefined;
  };
  const put = (ifd: Ifd, tag: number, v: unknown): void => {
    if (v !== undefined) ifd[tag] = v;
  };

  put(zeroth, ImageIFD.Make, text(s.make));
  put(zeroth, ImageIFD.Model, text(s.model));
  put(zeroth, ImageIFD.Artist, text(s.artist));
  put(zeroth, ImageIFD.Copyright, text(s.copyright));
  put(exif, ExifIFD.LensModel, text(s.lens));

  const taken = s.takenAt ? toExifDate(s.takenAt) : null;
  if (taken) {
    exif[ExifIFD.DateTimeOriginal] = taken.date;
    exif[ExifIFD.DateTimeDigitized] = taken.date;
    if (taken.subsec) {
      exif[ExifIFD.SubSecTimeOriginal] = taken.subsec;
      exif[ExifIFD.SubSecTimeDigitized] = taken.subsec;
    }
  }
  if (isPositive(s.exposureTime)) exif[ExifIFD.ExposureTime] = toRational(s.exposureTime);
  if (isPositive(s.fNumber)) exif[ExifIFD.FNumber] = toRational(s.fNumber);
  if (isPositive(s.focalLength)) exif[ExifIFD.FocalLength] = toRational(s.focalLength);
  if (isPositive(s.iso)) exif[ExifIFD.ISOSpeedRatings] = Math.min(Math.max(Math.round(s.iso), 1), 0xffff);

  const g = s.gps;
  if (g && Number.isFinite(g.lat) && Number.isFinite(g.lon) && Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180) {
    gps[GPSIFD.GPSVersionID] = [2, 2, 0, 0];
    gps[GPSIFD.GPSLatitudeRef] = g.lat < 0 ? 'S' : 'N';
    gps[GPSIFD.GPSLatitude] = toDms(g.lat);
    gps[GPSIFD.GPSLongitudeRef] = g.lon < 0 ? 'W' : 'E';
    gps[GPSIFD.GPSLongitude] = toDms(g.lon);
    if (g.alt !== undefined && Number.isFinite(g.alt)) {
      gps[GPSIFD.GPSAltitudeRef] = g.alt < 0 ? 1 : 0; // 1 = 海面下
      gps[GPSIFD.GPSAltitude] = [Math.min(Math.round(Math.abs(g.alt) * 100), 0xffffffff), 100];
    }
  }
  return { '0th': zeroth, Exif: exif, GPS: gps };
}

/** 'copyright' モード: 作者名と著作権表示だけの EXIF。どちらもなければ null */
function buildCopyrightExif(original: ExifDict | null, s: ExifSummary | undefined): Uint8Array | null {
  const zeroth: Ifd = {};
  // 元ファイルの値（バイト列のまま）を優先し、なければ撮影情報の要約から取る
  const pick = (raw: unknown, fallback: string | undefined): string | undefined => {
    if (typeof raw === 'string' && /[^\0\s]/.test(raw)) return raw;
    const t = fallback?.trim();
    return t ? utf8(t) : undefined;
  };
  const artist = pick(original?.['0th']?.[ImageIFD.Artist], s?.artist);
  const copyright = pick(original?.['0th']?.[ImageIFD.Copyright], s?.copyright);
  if (artist !== undefined) zeroth[ImageIFD.Artist] = artist;
  if (copyright !== undefined) zeroth[ImageIFD.Copyright] = copyright;
  if (Object.keys(zeroth).length === 0) return null;
  return dumpExif({ '0th': zeroth });
}

/** 辞書を整形してから APP1 の中身にする。大きすぎて 1 セグメントに入らなければ null */
function dumpExif(dict: ExifDict): Uint8Array | null {
  sanitizeDict(dict);
  const bytes = binaryStringToBytes(piexif.dump(dict));
  if (!startsWith(bytes, 0, EXIF_ID)) throw new Error('EXIF の書き出しに失敗しました');
  if (bytes.length > MAX_SEGMENT_PAYLOAD) {
    console.warn(`EXIF が大きすぎるため省略します（${bytes.length} バイト）`);
    return null;
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// piexifjs に渡す前の整形
//
// piexifjs は読み込み時はファイル上の型で値を作るのに、書き出し時はタグ表の型で書く。
// 両者が食い違うと例外になるか、最悪の場合オフセットのずれた壊れた EXIF を黙って作るので、
// タグ表の型に合わせて変換し、合わないもの・書けない型（Float など）は捨てる。

const IFD_NAMES = ['0th', 'Exif', 'GPS', 'Interop'] as const;

/** 書き出し時に piexifjs が付け直すポインタタグ（整形の対象外） */
const POINTER_TAGS: Partial<Record<(typeof IFD_NAMES)[number], number[]>> = {
  '0th': [ImageIFD.ExifTag, ImageIFD.GPSTag],
  Exif: [ExifIFD.InteroperabilityTag],
};

function sanitizeDict(dict: ExifDict): void {
  for (const name of IFD_NAMES) {
    const ifd = dict[name];
    if (!ifd) continue;
    const table = piexif.TAGS[name];
    for (const key of Object.keys(ifd)) {
      const tag = Number(key);
      if (POINTER_TAGS[name]?.includes(tag)) continue;
      const type = table[tag]?.type;
      const value = type ? coerce(ifd[tag], type) : undefined;
      if (value === undefined) delete ifd[tag];
      else ifd[tag] = value;
    }
  }
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function isPositive(v: number | undefined): v is number {
  return v !== undefined && Number.isFinite(v) && v > 0;
}

function coerce(v: unknown, type: string): unknown {
  switch (type) {
    case 'Ascii':
    case 'Undefined':
      return toByteString(v);
    case 'Byte':
      return intList(typeof v === 'string' ? Array.from(v, (c) => c.charCodeAt(0)) : v, 0, 0xff);
    case 'Short':
      return intList(v, 0, 0xffff);
    case 'Long':
      return intList(v, 0, 0xffffffff);
    case 'Rational':
      return rationalList(v, 0, 0xffffffff);
    case 'SRational':
      return rationalList(v, -0x80000000, 0x7fffffff);
    default:
      return undefined;
  }
}

function toByteString(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (isInt(v, 0, 0xff)) return String.fromCharCode(v);
  if (Array.isArray(v) && v.every((x) => isInt(x, 0, 0xff))) {
    return bytesToBinaryString(Uint8Array.from(v as number[]));
  }
  return undefined;
}

function intList(v: unknown, min: number, max: number): unknown {
  if (isInt(v, min, max)) return v;
  if (Array.isArray(v) && v.length > 0 && v.every((x) => isInt(x, min, max))) return v;
  return undefined;
}

function rationalList(v: unknown, min: number, max: number): unknown {
  const isPair = (p: unknown): boolean =>
    Array.isArray(p) && p.length === 2 && isInt(p[0], min, max) && isInt(p[1], min, max);
  if (isPair(v)) return v;
  if (Array.isArray(v) && v.length > 0 && v.every(isPair)) return v;
  return undefined;
}

// ---------------------------------------------------------------------------
// 値の変換

/** "2025-05-03T14:22:10(.123)" → "2025:05:03 14:22:10" と小数秒 */
function toExifDate(iso: string): { date: string; subsec?: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?/.exec(iso.trim());
  if (!m) return null;
  return { date: `${m[1]}:${m[2]}:${m[3]} ${m[4]}:${m[5]}:${m[6] ?? '00'}`, subsec: m[7] };
}

/** 正の実数を分数にする（連分数で、分母が maxDen 以下の最も近い分数を求める。1/250 などはそのまま） */
function toRational(x: number, maxDen = 100000): [number, number] {
  // 漸化式 h(n) = a(n)·h(n-1) + h(n-2) で近似分数を順に作る
  let [h0, h1, k0, k1] = [0, 1, 1, 0];
  let v = x;
  for (let i = 0; i < 32; i++) {
    const a = Math.floor(v);
    const h2 = a * h1 + h0;
    const k2 = a * k1 + k0;
    if (k2 > maxDen || h2 > 0xffffffff) break;
    [h0, h1, k0, k1] = [h1, h2, k1, k2];
    const frac = v - a;
    if (frac < 1e-9) break;
    v = 1 / frac;
  }
  return k1 === 0 ? [0xffffffff, 1] : [h1, k1];
}

/** 緯度・経度（度）を EXIF の「度・分・秒」の分数 3 つにする（秒は 1/10000 秒単位） */
function toDms(deg: number): [number, number][] {
  const a = Math.abs(deg);
  let d = Math.floor(a);
  let m = Math.floor((a - d) * 60);
  let s = Math.round(((a - d) * 60 - m) * 60 * 10000);
  // 丸めで 60 秒・60 分になったら繰り上げる
  if (s >= 600000) {
    s -= 600000;
    m += 1;
  }
  if (m >= 60) {
    m -= 60;
    d += 1;
  }
  return [
    [d, 1],
    [m, 1],
    [s, 10000],
  ];
}
