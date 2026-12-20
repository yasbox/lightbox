// 補正内容の形と、コピー・同期・プリセットで使う「項目」の定義
import { ALL_SLIDERS, type EditParams } from '../engine/params';
import { RAW_TEMP_MAX, RAW_TEMP_MIN, RAW_TINT_MAX, RAW_TINT_MIN } from '../engine/rawColor';
import { cloneRedact, DEFAULT_REDACT, isRedactDefault, normalizeRedact, type RedactSettings } from './redact';
import { aspectRatioOf, fitCrop, maxCenteredCrop, orientedSize } from './geometry';

export type WbMode = 'asShot' | 'auto' | 'custom';
export type Rotate90 = 0 | 1 | 2 | 3;

export interface LightSettings {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
}

export interface ColorSettings {
  wbMode: WbMode;
  temp: number;
  tint: number;
  /** RAW の色温度 K（2000〜50000。0 なら撮影時のまま）。JPEG などでは使わない */
  rawTemp: number;
  /** RAW の色かぶり補正（−150〜150。rawTemp が 0 なら使わない） */
  rawTint: number;
  vibrance: number;
  saturation: number;
  /** 白黒（パネル上部の「白黒」） */
  monochrome: boolean;
}

export interface EffectsSettings {
  texture: number;
  clarity: number;
  dehaze: number;
  /** 周辺光量補正（切り抜き後の枠が基準）。-100〜100 */
  vignetteAmount: number;
  /** 0〜100（既定 50） */
  vignetteMidpoint: number;
  /** -100〜100 */
  vignetteRoundness: number;
  /** 0〜100（既定 50） */
  vignetteFeather: number;
  /** 0〜100。暗くするとき明るい部分を守る */
  vignetteHighlights: number;
  /** 粒子。0〜100 */
  grainAmount: number;
  /** 0〜100（既定 25） */
  grainSize: number;
  /** 0〜100（既定 50） */
  grainRoughness: number;
  /** ソフトフォーカス。0〜100 */
  softFocus: number;
  /** にじみの広がり。0〜100（既定 50） */
  softFocusSpread: number;
  /** 種類：0 レンズ風、1 ディフュージョン、2 オートン */
  softFocusType: number;
}

export interface DetailSettings {
  /** シャープ。0〜150 */
  sharpenAmount: number;
  /** 0.5〜3.0 px（元画像の画素で） */
  sharpenRadius: number;
  /** 0〜100（既定 25） */
  sharpenDetail: number;
  /** 0〜100 */
  sharpenMasking: number;
  /** ノイズ軽減（輝度）0〜100 */
  noiseLuminance: number;
  /** カラーノイズ軽減 0〜100 */
  noiseColor: number;
  /** ぼかし 0〜100 */
  blur: number;
  /** 0.5〜5.0 px（元画像の画素で。既定 1） */
  blurRadius: number;
}

/** 切り抜き範囲。90度回転・反転後の画像に対する割合（0〜1）で、角度補正後の水平な座標系で表す */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GeometrySettings {
  crop: CropRect;
  /** 'original' | 'custom' | '4:5' のような比率 */
  aspect: string;
  /** -45〜45度。正の値で画像を時計回りに回す */
  angle: number;
  /** 時計回りに 90度 × rotate90 */
  rotate90: Rotate90;
  flipH: boolean;
  flipV: boolean;
}

export interface EditSettings {
  schemaVersion: 1;
  light: LightSettings;
  color: ColorSettings;
  effects: EffectsSettings;
  detail: DetailSettings;
  geometry: GeometrySettings;
  /** モザイク（画像の一部をブラシで塗って隠す。写真ごとのもので、コピー・同期・プリセットの対象にしない） */
  redact: RedactSettings;
}

export const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 };

export const DEFAULT_EDIT: EditSettings = {
  schemaVersion: 1,
  light: { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 },
  color: { wbMode: 'asShot', temp: 0, tint: 0, rawTemp: 0, rawTint: 0, vibrance: 0, saturation: 0, monochrome: false },
  effects: {
    texture: 0,
    clarity: 0,
    dehaze: 0,
    vignetteAmount: 0,
    vignetteMidpoint: 50,
    vignetteRoundness: 0,
    vignetteFeather: 50,
    vignetteHighlights: 0,
    grainAmount: 0,
    grainSize: 25,
    grainRoughness: 50,
    softFocus: 0,
    softFocusSpread: 50,
    softFocusType: 0,
  },
  detail: { sharpenAmount: 0, sharpenRadius: 1, sharpenDetail: 25, sharpenMasking: 0, noiseLuminance: 0, noiseColor: 0, blur: 0, blurRadius: 1 },
  geometry: { crop: { ...FULL_CROP }, aspect: 'original', angle: 0, rotate90: 0, flipH: false, flipV: false },
  redact: DEFAULT_REDACT,
};

export function cloneEdit(e: EditSettings): EditSettings {
  return {
    schemaVersion: 1,
    light: { ...e.light },
    color: { ...e.color },
    effects: { ...e.effects },
    detail: { ...e.detail },
    geometry: { ...e.geometry, crop: { ...e.geometry.crop } },
    redact: cloneRedact(e.redact ?? DEFAULT_REDACT),
  };
}

export function defaultEdit(): EditSettings {
  return cloneEdit(DEFAULT_EDIT);
}

/** スライダーの範囲（読み込んだ値をこの範囲に収める） */
const RANGE: Record<string, [number, number]> = Object.fromEntries(ALL_SLIDERS.map((d) => [d.key, [d.min, d.max]]));

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clampTo = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 既定値と同じ形・同じ順の項目だけを取り出し、型と範囲を確かめる（合わない値は既定値） */
function cleanGroup<T extends object>(d: T, raw: unknown): T {
  const src = isObj(raw) ? raw : {};
  const out: Record<string, unknown> = {};
  for (const [k, dv] of Object.entries(d)) {
    const v = src[k];
    if (typeof dv === 'number') {
      const [lo, hi] = RANGE[k] ?? [-Infinity, Infinity];
      out[k] = finite(v) ? clampTo(v, lo, hi) : dv;
    } else {
      out[k] = typeof v === typeof dv ? v : dv;
    }
  }
  return out as T;
}

/**
 * 保存データ・読み込んだファイルの補正内容を整える。
 * 足りない項目は既定値で補い（項目が増えても古いデータを読めるように）、型や範囲の合わない値は既定値・範囲内に直す。
 */
export function normalizeEdit(raw: unknown): EditSettings {
  const r = isObj(raw) ? raw : {};
  const d = DEFAULT_EDIT;
  const color = cleanGroup(d.color, r.color);
  if (!['asShot', 'auto', 'custom'].includes(color.wbMode)) color.wbMode = 'asShot';
  if (color.rawTemp !== 0) color.rawTemp = clampTo(color.rawTemp, RAW_TEMP_MIN, RAW_TEMP_MAX);
  color.rawTint = clampTo(color.rawTint, RAW_TINT_MIN, RAW_TINT_MAX);
  const effects = cleanGroup(d.effects, r.effects);
  if (![0, 1, 2].includes(effects.softFocusType)) effects.softFocusType = 0;
  const rg = isObj(r.geometry) ? r.geometry : {};
  const rc = isObj(rg.crop) ? rg.crop : {};
  const x = finite(rc.x) ? clampTo(rc.x, 0, 1) : 0;
  const y = finite(rc.y) ? clampTo(rc.y, 0, 1) : 0;
  const w = finite(rc.w) && rc.w > 0 ? Math.min(rc.w, 1 - x) : 1 - x;
  const h = finite(rc.h) && rc.h > 0 ? Math.min(rc.h, 1 - y) : 1 - y;
  return {
    schemaVersion: 1,
    light: cleanGroup(d.light, r.light),
    color,
    effects,
    detail: cleanGroup(d.detail, r.detail),
    geometry: {
      crop: { x, y, w, h },
      aspect: typeof rg.aspect === 'string' ? rg.aspect : 'original',
      angle: finite(rg.angle) ? clampTo(rg.angle, -45, 45) : 0,
      rotate90: ([0, 1, 2, 3] as const).find((v) => v === rg.rotate90) ?? 0,
      flipH: rg.flipH === true,
      flipV: rg.flipV === true,
    },
    redact: normalizeRedact(r.redact),
  };
}

/** 補正処理に渡す平らな形へ変換する */
export function toEngineParams(e: EditSettings): EditParams {
  return {
    ...e.light,
    temp: e.color.temp,
    tint: e.color.tint,
    rawTemp: e.color.rawTemp,
    rawTint: e.color.rawTint,
    vibrance: e.color.vibrance,
    saturation: e.color.saturation,
    monochrome: e.color.monochrome ? 1 : 0,
    ...e.effects,
    ...e.detail,
  };
}

/** 色調・効果の補正値を既定値にしたもの（切り抜き等とモザイクは残す）。「補正前」の表示に使う（隠したものが比較で見えないよう、モザイクは残す） */
export function withoutTone(e: EditSettings): EditSettings {
  return { ...defaultEdit(), geometry: e.geometry, redact: e.redact };
}

export function isGeometryDefault(g: GeometrySettings): boolean {
  const c = g.crop;
  return (
    g.angle === 0 &&
    g.rotate90 === 0 &&
    !g.flipH &&
    !g.flipV &&
    Math.abs(c.x) < 1e-6 &&
    Math.abs(c.y) < 1e-6 &&
    Math.abs(c.w - 1) < 1e-6 &&
    Math.abs(c.h - 1) < 1e-6
  );
}

export function isToneDefault(e: EditSettings): boolean {
  const d = DEFAULT_EDIT;
  const same = <T extends object>(a: T, b: T) => (Object.keys(b) as (keyof T)[]).every((k) => a[k] === b[k]);
  return same(e.light, d.light) && same(e.color, d.color) && same(e.effects, d.effects) && same(e.detail, d.detail);
}

/** 「補正済み」かどうか（すべて既定値なら未補正） */
export function isEdited(e: EditSettings): boolean {
  return !isToneDefault(e) || !isGeometryDefault(e.geometry) || !isRedactDefault(e.redact);
}

/** 後から足した項目（既定値のままならハッシュに含めない） */
const ADDED_COLOR_KEYS = ['monochrome', 'rawTemp', 'rawTint'] as const;
const ADDED_DETAIL_KEYS = ['blur', 'blurRadius'] as const;
const ADDED_EFFECT_KEYS = [
  'vignetteAmount',
  'vignetteMidpoint',
  'vignetteRoundness',
  'vignetteFeather',
  'vignetteHighlights',
  'grainAmount',
  'grainSize',
  'grainRoughness',
  'softFocus',
  'softFocusSpread',
  'softFocusType',
] as const;

function dropDefaults<T extends object>(o: T, d: T, keys: readonly (keyof T)[]): Partial<T> {
  const out: Partial<T> = { ...o };
  for (const k of keys) if (out[k] === d[k]) delete out[k];
  return out;
}

/**
 * 補正内容の短いハッシュ（書き出し後に補正が変わったか・サムネイルが古いかの判定用）。
 * 後から足した項目は既定値なら含めない。以前の版で書き出した写真や作ったサムネイルが、項目が増えただけで「古い」扱いにならないように。
 */
export function editHash(e: EditSettings): string {
  const d = DEFAULT_EDIT;
  const parts: unknown[] = [e.light, dropDefaults(e.color, d.color, ADDED_COLOR_KEYS), dropDefaults(e.effects, d.effects, ADDED_EFFECT_KEYS)];
  if ((Object.keys(d.detail) as (keyof DetailSettings)[]).some((k) => e.detail[k] !== d.detail[k])) parts.push(dropDefaults(e.detail, d.detail, ADDED_DETAIL_KEYS));
  parts.push(e.geometry);
  // モザイクは後から足した項目なので、無いときは含めない
  if (!isRedactDefault(e.redact)) parts.push(e.redact);
  const s = JSON.stringify(parts);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function editsEqual(a: EditSettings, b: EditSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---- コピー・同期・プリセットの「項目」 ----

export type ItemId =
  | 'exposure'
  | 'contrast'
  | 'highlights'
  | 'shadows'
  | 'whites'
  | 'blacks'
  | 'wb'
  | 'vibrance'
  | 'saturation'
  | 'monochrome'
  | 'texture'
  | 'clarity'
  | 'dehaze'
  | 'softFocus'
  | 'vignette'
  | 'grain'
  | 'sharpen'
  | 'noise'
  | 'blur'
  | 'aspect'
  | 'angle'
  | 'rotateFlip'
  | 'cropRect';

export interface ItemGroup {
  id: 'light' | 'color' | 'effects' | 'detail' | 'crop';
  title: string;
  items: { id: ItemId; label: string }[];
}

export const ITEM_GROUPS: ItemGroup[] = [
  {
    id: 'light',
    title: 'ライト',
    items: [
      { id: 'exposure', label: '露光量' },
      { id: 'contrast', label: 'コントラスト' },
      { id: 'highlights', label: 'ハイライト' },
      { id: 'shadows', label: 'シャドウ' },
      { id: 'whites', label: '白レベル' },
      { id: 'blacks', label: '黒レベル' },
    ],
  },
  {
    id: 'color',
    title: 'カラー',
    items: [
      { id: 'wb', label: 'ホワイトバランス（色温度・色かぶり補正）' },
      { id: 'vibrance', label: '自然な彩度' },
      { id: 'saturation', label: '彩度' },
      { id: 'monochrome', label: '白黒' },
    ],
  },
  {
    id: 'effects',
    title: '効果',
    items: [
      { id: 'texture', label: 'テクスチャ' },
      { id: 'clarity', label: '明瞭度' },
      { id: 'dehaze', label: 'かすみの除去' },
      { id: 'softFocus', label: 'ソフトフォーカス' },
      { id: 'vignette', label: '周辺光量補正' },
      { id: 'grain', label: '粒子' },
    ],
  },
  {
    id: 'detail',
    title: 'ディテール',
    items: [
      { id: 'sharpen', label: 'シャープ' },
      { id: 'blur', label: 'ぼかし' },
      { id: 'noise', label: 'ノイズ軽減' },
    ],
  },
  {
    id: 'crop',
    title: '切り抜き',
    items: [
      { id: 'aspect', label: '縦横比のみ' },
      { id: 'angle', label: '角度' },
      { id: 'rotateFlip', label: '回転・反転' },
      { id: 'cropRect', label: '切り抜き範囲' },
    ],
  },
];

export const ALL_ITEMS: ItemId[] = ITEM_GROUPS.flatMap((g) => g.items.map((i) => i.id));
/** コピー＆ペースト・同期の既定（切り抜きは写真ごとに構図が違うため含めない） */
export const DEFAULT_COPY_ITEMS: ItemId[] = ITEM_GROUPS.filter((g) => g.id !== 'crop').flatMap((g) =>
  g.items.map((i) => i.id),
);

/** 後から増えた項目（初期の保存形式には「保存した時点の項目」が無いため、これで見分ける） */
const ITEMS_ADDED_AFTER_PHASE1: ItemId[] = ['monochrome', 'vignette', 'grain', 'sharpen', 'noise', 'blur', 'softFocus'];

/** 読み込んだ項目の一覧から、知っている項目だけを取り出す */
export function sanitizeItems(raw: unknown): ItemId[] {
  return Array.isArray(raw) ? ALL_ITEMS.filter((i) => raw.includes(i)) : [];
}

/** 前回選んだ項目（コピー・同期）を保存する形。保存した時点で存在した項目も持つ */
export function saveItemSelection(items: ItemId[]): { items: ItemId[]; known: ItemId[] } {
  return { items, known: [...ALL_ITEMS] };
}

/**
 * 保存しておいた項目の選択を読む。保存した後に増えた項目は、既定でコピーする項目なら選んだ状態にする
 * （初期の版で保存した選択のままだと、白黒やシャープなどが黙って写らないため）。
 */
export function restoreItemSelection(saved: unknown, fallback: ItemId[]): ItemId[] {
  let list: ItemId[];
  let known: ItemId[];
  if (Array.isArray(saved)) {
    list = sanitizeItems(saved);
    known = ALL_ITEMS.filter((i) => !ITEMS_ADDED_AFTER_PHASE1.includes(i));
  } else if (isObj(saved) && Array.isArray(saved.items)) {
    list = sanitizeItems(saved.items);
    known = Array.isArray(saved.known) ? sanitizeItems(saved.known) : [...ALL_ITEMS];
  } else {
    return fallback;
  }
  for (const i of DEFAULT_COPY_ITEMS) if (!known.includes(i) && !list.includes(i)) list.push(i);
  return ALL_ITEMS.filter((i) => list.includes(i));
}

/** 補正内容のうち、値が既定値から変わっている項目 */
export function changedItems(e: EditSettings): ItemId[] {
  const d = DEFAULT_EDIT;
  const out: ItemId[] = [];
  for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] as const) {
    if (e.light[k] !== d.light[k]) out.push(k);
  }
  if (e.color.temp !== 0 || e.color.tint !== 0 || e.color.rawTemp !== 0 || e.color.wbMode !== 'asShot') out.push('wb');
  if (e.color.vibrance !== 0) out.push('vibrance');
  if (e.color.saturation !== 0) out.push('saturation');
  if (e.color.monochrome) out.push('monochrome');
  for (const k of ['texture', 'clarity', 'dehaze'] as const) if (e.effects[k] !== 0) out.push(k);
  if (e.effects.softFocus !== 0) out.push('softFocus');
  if (e.effects.vignetteAmount !== 0) out.push('vignette');
  if (e.effects.grainAmount !== 0) out.push('grain');
  if (e.detail.sharpenAmount !== 0) out.push('sharpen');
  if (e.detail.noiseLuminance !== 0 || e.detail.noiseColor !== 0) out.push('noise');
  if (e.detail.blur !== 0) out.push('blur');
  const g = e.geometry;
  if (g.aspect !== 'original') out.push('aspect');
  if (g.angle !== 0) out.push('angle');
  if (g.rotate90 !== 0 || g.flipH || g.flipV) out.push('rotateFlip');
  const c = g.crop;
  if (c.x !== 0 || c.y !== 0 || c.w !== 1 || c.h !== 1) out.push('cropRect');
  return out;
}

/**
 * src の指定項目を dst に写した新しい補正内容を返す。
 * 切り抜き関係は写し先の画像の大きさ（w, h：向き補正後の元画像）に合わせて範囲を作り直す。
 */
export function applyItems(src: EditSettings, dst: EditSettings, items: Iterable<ItemId>, size: { w: number; h: number }): EditSettings {
  const set = new Set(items);
  const out = cloneEdit(dst);
  for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] as const) {
    if (set.has(k)) out.light[k] = src.light[k];
  }
  if (set.has('wb')) {
    out.color.wbMode = src.color.wbMode;
    out.color.temp = src.color.temp;
    out.color.tint = src.color.tint;
    out.color.rawTemp = src.color.rawTemp;
    out.color.rawTint = src.color.rawTint;
  }
  if (set.has('vibrance')) out.color.vibrance = src.color.vibrance;
  if (set.has('saturation')) out.color.saturation = src.color.saturation;
  if (set.has('monochrome')) out.color.monochrome = src.color.monochrome;
  for (const k of ['texture', 'clarity', 'dehaze'] as const) if (set.has(k)) out.effects[k] = src.effects[k];
  if (set.has('softFocus')) {
    for (const k of ['softFocus', 'softFocusSpread', 'softFocusType'] as const) out.effects[k] = src.effects[k];
  }
  if (set.has('vignette')) {
    for (const k of ['vignetteAmount', 'vignetteMidpoint', 'vignetteRoundness', 'vignetteFeather', 'vignetteHighlights'] as const) {
      out.effects[k] = src.effects[k];
    }
  }
  if (set.has('grain')) {
    for (const k of ['grainAmount', 'grainSize', 'grainRoughness'] as const) out.effects[k] = src.effects[k];
  }
  if (set.has('sharpen')) {
    for (const k of ['sharpenAmount', 'sharpenRadius', 'sharpenDetail', 'sharpenMasking'] as const) out.detail[k] = src.detail[k];
  }
  if (set.has('noise')) {
    out.detail.noiseLuminance = src.detail.noiseLuminance;
    out.detail.noiseColor = src.detail.noiseColor;
  }
  if (set.has('blur')) {
    out.detail.blur = src.detail.blur;
    out.detail.blurRadius = src.detail.blurRadius;
  }

  const g = out.geometry;
  const sg = src.geometry;
  const known = size.w > 0 && size.h > 0;
  let geomChanged = false;
  let rebuild = false;
  if (set.has('rotateFlip')) {
    const turned = g.rotate90 !== sg.rotate90 || g.flipH !== sg.flipH || g.flipV !== sg.flipV;
    // 反転の向きが変わると、同じ見た目の傾きは角度の符号が逆になる（flip() と同じ）
    if ((g.flipH !== g.flipV) !== (sg.flipH !== sg.flipV) && !set.has('angle')) g.angle = -g.angle;
    g.rotate90 = sg.rotate90;
    g.flipH = sg.flipH;
    g.flipV = sg.flipV;
    // 向きが変わると今の切り抜き範囲は意味が変わるので、比率に合わせて作り直す
    if (turned) rebuild = true;
    geomChanged = true;
  }
  if (set.has('angle')) {
    g.angle = sg.angle;
    geomChanged = true;
  }
  if (set.has('cropRect')) {
    g.crop = { ...sg.crop };
    g.aspect = sg.aspect;
    geomChanged = true;
    rebuild = false;
  } else if (set.has('aspect')) {
    // 縦横比だけを揃える：その比率で最大の範囲を中央に置く
    g.aspect = sg.aspect;
    rebuild = true;
  }
  if (rebuild) {
    if (known) {
      const [w1, h1] = orientedSize(size.w, size.h, g.rotate90);
      g.crop = maxCenteredCrop(w1, h1, g.angle, aspectRatioOf(g.aspect, w1, h1));
    } else {
      // 大きさがまだ分からない：いったん全体にしておき、大きさが分かったときに reconcileCrop で比率に合わせる
      g.crop = { ...FULL_CROP };
    }
  } else if (geomChanged && known) {
    const [w1, h1] = orientedSize(size.w, size.h, g.rotate90);
    g.crop = fitCrop(g.crop, w1, h1, g.angle);
  }
  return out;
}

/**
 * 写真の大きさが初めて分かったときに、切り抜き範囲を合わせる（大きさが分かる前に縦横比や回転を写した場合）。
 * 縦横比と合っていなければその比率で作り直し、角度に対して画像の外が入る範囲は縮める。変える必要がなければ null。
 */
export function reconcileCrop(e: EditSettings, w: number, h: number): EditSettings | null {
  if (!(w > 0 && h > 0)) return null;
  const g = e.geometry;
  const [w1, h1] = orientedSize(w, h, g.rotate90);
  const ratio = aspectRatioOf(g.aspect, w1, h1);
  let crop = g.crop;
  if (ratio && Math.abs((crop.w * w1) / (crop.h * h1) / ratio - 1) > 0.01) crop = maxCenteredCrop(w1, h1, g.angle, ratio);
  crop = fitCrop(crop, w1, h1, g.angle);
  const c = g.crop;
  if (Math.abs(crop.x - c.x) < 1e-9 && Math.abs(crop.y - c.y) < 1e-9 && Math.abs(crop.w - c.w) < 1e-9 && Math.abs(crop.h - c.h) < 1e-9) return null;
  return { ...cloneEdit(e), geometry: { ...g, crop } };
}
