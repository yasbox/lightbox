// 書き出しの設定

export type ExportFormat = 'jpeg' | 'png' | 'webp' | 'avif';
export type SizeMode = 'original' | 'long' | 'short' | 'width' | 'height';
export type Destination = 'folder' | 'subfolder' | 'zip';
export type MetadataMode = 'all' | 'copyright' | 'none';
export type Sharpen = 'none' | 'low' | 'standard' | 'high';
export type Collision = 'number' | 'overwrite' | 'skip';
export type NameMode = 'original' | 'custom' | 'date' | 'template';

export interface ExportOptions {
  format: ExportFormat;
  /** 1〜100（JPEG・WebP・AVIF） */
  quality: number;
  /** ファイルサイズの上限 KB（0 で上限なし） */
  maxKB: number;
  pngOptimize: boolean;
  sizeMode: SizeMode;
  sizeValue: number;
  noEnlarge: boolean;
  sharpen: Sharpen;
  /** 透明部分を塗る色（透明を扱えない形式のとき） */
  background: string;
  metadata: MetadataMode;
  removeGps: boolean;
  nameMode: NameMode;
  customName: string;
  template: string;
  collision: Collision;
  destination: Destination;
  subfolderName: string;
}

export interface ExportPreset {
  id: string;
  name: string;
  options: ExportOptions;
  builtin?: boolean;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  format: 'jpeg',
  quality: 80,
  maxKB: 0,
  pngOptimize: false,
  sizeMode: 'long',
  sizeValue: 2048,
  noEnlarge: true,
  sharpen: 'standard',
  background: '#ffffff',
  metadata: 'copyright',
  removeGps: true,
  nameMode: 'original',
  customName: '写真',
  template: '{name}',
  collision: 'number',
  destination: 'folder',
  subfolderName: 'export',
};

const opt = (o: Partial<ExportOptions>): ExportOptions => ({ ...DEFAULT_EXPORT_OPTIONS, ...o });

export const BUILTIN_EXPORT_PRESETS: ExportPreset[] = [
  { id: 'builtin-web', name: 'Web用（標準）', builtin: true, options: opt({}) },
  { id: 'builtin-sns', name: 'SNS用', builtin: true, options: opt({ sizeValue: 1080, quality: 85 }) },
  { id: 'builtin-webp', name: '軽量 WebP', builtin: true, options: opt({ format: 'webp', sizeValue: 1600, quality: 75 }) },
  { id: 'builtin-full-jpeg', name: '元のサイズ JPEG', builtin: true, options: opt({ sizeMode: 'original', quality: 90, sharpen: 'none' }) },
  { id: 'builtin-full-png', name: '元のサイズ PNG', builtin: true, options: opt({ format: 'png', sizeMode: 'original', sharpen: 'none' }) },
];

export const FORMAT_LABEL: Record<ExportFormat, string> = { jpeg: 'JPEG', png: 'PNG', webp: 'WebP', avif: 'AVIF' };
export const FORMAT_EXT: Record<ExportFormat, string> = { jpeg: 'jpg', png: 'png', webp: 'webp', avif: 'avif' };
export const FORMAT_MIME: Record<ExportFormat, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
};
export const SHARPEN_AMOUNT: Record<Sharpen, number> = { none: 0, low: 0.35, standard: 0.6, high: 1.0 };

/** 書き出しサイズを求める（w, h：切り抜き後の元の大きさ） */
export function targetSize(w: number, h: number, o: ExportOptions): { w: number; h: number } {
  let s = 1;
  const v = Math.max(1, o.sizeValue);
  switch (o.sizeMode) {
    case 'long':
      s = v / Math.max(w, h);
      break;
    case 'short':
      s = v / Math.min(w, h);
      break;
    case 'width':
      s = v / w;
      break;
    case 'height':
      s = v / h;
      break;
    default:
      s = 1;
  }
  if (o.noEnlarge) s = Math.min(1, s);
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}
