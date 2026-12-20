// モザイク（画像の一部をブラシで塗って隠す）の補正内容。
// 効果はモザイク・ぼかし・塗りつぶしの 3 つで、効果ごとに強さを 1 つ持つ。塗った線は元画像（向き補正後）に対する位置で覚えるので、
// 切り抜き・回転を変えても写真の中身からずれない

export type RedactKind = 'mosaic' | 'blur' | 'fill';

export const REDACT_KINDS: { id: RedactKind; label: string }[] = [
  { id: 'mosaic', label: 'モザイク' },
  { id: 'blur', label: 'ぼかし' },
  { id: 'fill', label: '塗りつぶし' },
];

/** 1 筆 */
export interface RedactStroke {
  kind: RedactKind;
  /** 消しゴム（その効果の塗りを消す） */
  erase: boolean;
  /** ブラシの直径（元画像の長辺に対する割合） */
  size: number;
  /** 通った点（元画像に対する割合 0〜1。x, y の順に並べる） */
  points: number[];
}

export interface RedactSettings {
  strokes: RedactStroke[];
  /** モザイクのブロックの大きさ（元画像の長辺に対する %、0.5〜10） */
  mosaicSize: number;
  /** ぼかしの強さ（0〜100） */
  blurAmount: number;
  /** 塗りつぶしの色（#rrggbb） */
  fillColor: string;
}

export const MOSAIC_SIZE_MIN = 0.5;
export const MOSAIC_SIZE_MAX = 10;

export const DEFAULT_REDACT: RedactSettings = { strokes: [], mosaicSize: 2, blurAmount: 60, fillColor: '#000000' };

export function cloneRedact(r: RedactSettings): RedactSettings {
  return { ...r, strokes: r.strokes.map((s) => ({ ...s, points: s.points.slice() })) };
}

export function isRedactDefault(r: RedactSettings): boolean {
  return r.strokes.length === 0;
}

/** ぼかしの半径（元画像の長辺に対する割合）。強さ 0〜100 → 0.3%〜5% */
export function blurRadiusOf(amount: number): number {
  return 0.003 * Math.pow(5 / 0.3, Math.min(100, Math.max(0, amount)) / 100);
}

/** 塗りつぶしの色（#rrggbb）→ sRGB の 0〜1 */
export function fillRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  const v = m ? parseInt(m[1], 16) : 0;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** 保存データ・読み込んだファイルのモザイクを整える（形の合わない筆は捨てる） */
export function normalizeRedact(raw: unknown): RedactSettings {
  if (!isObj(raw)) return cloneRedact(DEFAULT_REDACT);
  const strokes: RedactStroke[] = [];
  if (Array.isArray(raw.strokes)) {
    for (const s of raw.strokes) {
      if (!isObj(s) || !['mosaic', 'blur', 'fill'].includes(s.kind as string) || !Array.isArray(s.points)) continue;
      const pts = (s.points as unknown[]).filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
      if (pts.length < 2 || pts.length % 2) continue;
      strokes.push({ kind: s.kind as RedactKind, erase: s.erase === true, size: num(s.size, 0.001, 1, 0.05), points: pts.map((p) => Math.min(1.5, Math.max(-0.5, p))) });
    }
  }
  return {
    strokes,
    mosaicSize: num(raw.mosaicSize, MOSAIC_SIZE_MIN, MOSAIC_SIZE_MAX, DEFAULT_REDACT.mosaicSize),
    blurAmount: num(raw.blurAmount, 0, 100, DEFAULT_REDACT.blurAmount),
    fillColor: typeof raw.fillColor === 'string' && /^#[0-9a-f]{6}$/i.test(raw.fillColor) ? raw.fillColor : DEFAULT_REDACT.fillColor,
  };
}
