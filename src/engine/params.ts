// 補正パラメータの定義（範囲・既定値）。

export interface EditParams {
  // ライト
  exposure: number; // -5.00〜+5.00 EV
  contrast: number; // -100〜+100
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  // カラー
  temp: number; // -100〜+100（JPEG は相対値）
  tint: number;
  /** RAW のホワイトバランス：色温度 K（0 なら撮影時のまま）と色かぶり補正（−150〜150） */
  rawTemp: number;
  rawTint: number;
  vibrance: number;
  saturation: number;
  /** 白黒（0 / 1） */
  monochrome: number;
  // 効果
  texture: number;
  clarity: number;
  dehaze: number;
  vignetteAmount: number; // -100〜100
  vignetteMidpoint: number; // 0〜100
  vignetteRoundness: number; // -100〜100
  vignetteFeather: number; // 0〜100
  vignetteHighlights: number; // 0〜100
  grainAmount: number; // 0〜100
  grainSize: number; // 0〜100
  grainRoughness: number; // 0〜100
  softFocus: number; // 0〜100
  softFocusSpread: number; // 0〜100（にじみの広がり。既定 50）
  softFocusType: number; // 0 レンズ風、1 ディフュージョン、2 オートン
  // ディテール
  sharpenAmount: number; // 0〜150
  sharpenRadius: number; // 0.5〜3.0（元画像の画素）
  sharpenDetail: number; // 0〜100
  sharpenMasking: number; // 0〜100
  noiseLuminance: number; // 0〜100
  noiseColor: number; // 0〜100
  blur: number; // 0〜100（シャープが効きすぎた写真を柔らかくする）
  blurRadius: number; // 0.5〜5.0（元画像の画素。ガウスの σ）
}

export type ParamKey = keyof EditParams;

export const DEFAULT_PARAMS: EditParams = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temp: 0,
  tint: 0,
  rawTemp: 0,
  rawTint: 0,
  vibrance: 0,
  saturation: 0,
  monochrome: 0,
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
  sharpenAmount: 0,
  sharpenRadius: 1,
  sharpenDetail: 25,
  sharpenMasking: 0,
  noiseLuminance: 0,
  noiseColor: 0,
  blur: 0,
  blurRadius: 1,
};

export type TrackStyle = 'temp' | 'tint' | 'sat';

export interface SliderDef {
  key: ParamKey;
  label: string;
  min: number;
  max: number;
  step: number;
  decimals: number;
  track?: TrackStyle;
  defaultValue?: number;
}

export interface SectionDef {
  id: string;
  title: string;
  sliders: SliderDef[];
}

const s = (key: ParamKey, label: string, track?: TrackStyle): SliderDef => ({
  key,
  label,
  min: -100,
  max: 100,
  step: 1,
  decimals: 0,
  track,
});

const u = (key: ParamKey, label: string, max = 100): SliderDef => ({
  key,
  label,
  min: 0,
  max,
  step: 1,
  decimals: 0,
  defaultValue: DEFAULT_PARAMS[key],
});

export const SECTIONS: SectionDef[] = [
  {
    id: 'light',
    title: 'ライト',
    sliders: [
      { key: 'exposure', label: '露光量', min: -5, max: 5, step: 0.01, decimals: 2 },
      s('contrast', 'コントラスト'),
      s('highlights', 'ハイライト'),
      s('shadows', 'シャドウ'),
      s('whites', '白レベル'),
      s('blacks', '黒レベル'),
    ],
  },
  {
    id: 'color',
    title: 'カラー',
    sliders: [
      s('temp', '色温度', 'temp'),
      s('tint', '色かぶり補正', 'tint'),
      s('vibrance', '自然な彩度', 'sat'),
      s('saturation', '彩度', 'sat'),
    ],
  },
  {
    id: 'effects',
    title: '効果',
    sliders: [s('texture', 'テクスチャ'), s('clarity', '明瞭度'), s('dehaze', 'かすみの除去')],
  },
];

/** 周辺光量補正（先頭が常に表示する項目、残りは「▸」で開く詳細） */
export const VIGNETTE_SLIDERS: SliderDef[] = [
  s('vignetteAmount', '周辺光量補正'),
  u('vignetteMidpoint', '中心点'),
  { ...s('vignetteRoundness', '丸み'), defaultValue: 0 },
  u('vignetteFeather', 'ぼかし'),
  u('vignetteHighlights', 'ハイライト'),
];

export const GRAIN_SLIDERS: SliderDef[] = [u('grainAmount', '粒子'), u('grainSize', 'サイズ'), u('grainRoughness', '粗さ')];

/** ソフトフォーカス（先頭が常に表示する項目。種類と広がりは「▸」で開く詳細） */
export const SOFT_FOCUS_SLIDERS: SliderDef[] = [u('softFocus', 'ソフトフォーカス'), u('softFocusSpread', '広がり')];

/** ソフトフォーカスの種類（softFocusType の番号順） */
export const SOFT_FOCUS_TYPES = ['レンズ風', 'ディフュージョン', 'オートン'] as const;

export const SHARPEN_SLIDERS: SliderDef[] = [
  u('sharpenAmount', 'シャープ', 150),
  { key: 'sharpenRadius', label: '半径', min: 0.5, max: 3, step: 0.1, decimals: 1, defaultValue: 1 },
  u('sharpenDetail', 'ディテール'),
  u('sharpenMasking', 'マスク'),
];

export const NOISE_SLIDERS: SliderDef[] = [u('noiseLuminance', 'ノイズ軽減'), u('noiseColor', 'カラーノイズ軽減')];

export const BLUR_SLIDERS: SliderDef[] = [
  u('blur', 'ぼかし'),
  { key: 'blurRadius', label: '半径', min: 0.5, max: 5, step: 0.1, decimals: 1, defaultValue: 1 },
];

export const ALL_SLIDERS: SliderDef[] = [
  ...SECTIONS.flatMap((x) => x.sliders),
  ...VIGNETTE_SLIDERS,
  ...GRAIN_SLIDERS,
  ...SOFT_FOCUS_SLIDERS,
  ...SHARPEN_SLIDERS,
  ...NOISE_SLIDERS,
  ...BLUR_SLIDERS,
];

export function isDefault(p: EditParams): boolean {
  return (Object.keys(DEFAULT_PARAMS) as ParamKey[]).every((k) => p[k] === DEFAULT_PARAMS[k]);
}

// 効き方の調整用の内部定数。画面の「開発用」から変えて見比べられる。
export interface Tuning {
  gridSize: number; // 局所処理用の縮小画像の長辺 px
  baseRadius: number; // かすみの除去の明暗差の基準となるぼかし半径（縮小画像の長辺に対する割合）
  baseEps: number; // 同上、輪郭を保つ強さ（log2 輝度の分散。小さいほど輪郭を保つ）
  hsRadius: number; // ハイライト・シャドウのまとまり（輪郭を保ってならした明るさ）の半径（縮小画像の長辺に対する割合）
  hsEps: number; // 同上、輪郭を保つ強さ（log2 輝度の分散。大きいほど広くならす）
  clarityRadius: number;
  clarityEps: number;
  kC: number; // 明瞭度 +100 の強さ
  kT: number; // テクスチャ +100 の、細かな明暗差の強さ
  kTNeg: number; // テクスチャ −100 の、細かな明暗差の強さ
  texSigma: number; // テクスチャの細かな明暗差のぼかし半径（画像の長辺に対する割合）
  texEdge: number; // テクスチャで強い輪郭を避けるしきい値（段）
  texMRadius: number; // テクスチャの中くらいの明暗差の基準の半径（縮小画像の長辺に対する割合）
  texMEps: number; // 同上、輪郭を保つ強さ（log2 輝度の分散。大きいほど普通のぼかしに近い）
  kTM: number; // テクスチャ +100 の、中くらいの明暗差の強さ
  kTMNeg: number; // テクスチャ −100 の、中くらいの明暗差の強さ
  texEdgeM: number; // 同上、強い明暗差を避けるしきい値（段）
  tempScale: number; // 色温度の効きの強さ（測った値に対する倍率。1 で測った値のまま）
  tintScale: number; // 色かぶり補正の効きの強さ（測った値に対する倍率。1 で測った値のまま）
  wbU0: number; // 色温度・色かぶり補正：色づきを弱め始める明るさ（知覚的。これより暗い所は同じ倍率、白に近づくほど弱め、白は白のまま）
  wbQ: number; // 同上、弱め方の形（1 で直線的、小さいほど白の近くまで色づく）
  dzStrength: number; // かすみの除去 +100：霞による黒の浮き（その付近の最も暗い色）を取り除く割合
  dzToe: number; // 同上、暗い部分は元の明るさのこの割合より暗くしない（黒つぶれ防止）
  dzLocal: number; // 同上、大きな範囲の明暗差を強める量
  dzSat: number; // 同上、彩度を足す量
  dzNegVeil: number; // かすみの除去 -100：足す霞の量
  dzNegLocal: number; // 同上、大きな範囲の明暗差を弱める量
  dzNegBright: number; // 同上、明るくする量（段）
  dzPatch: number; // 暗チャンネルの最小値フィルタ半径（縮小画像の長辺に対する割合）
  dzRadius: number; // 霞の濃さを滑らかにする半径
  dzEps: number;
  satKPos: number; // 彩度 ＋ の強さ（灰色との差を 1 + 値 × これ 倍にする）
  vibK: number; // 自然な彩度 ＋ の強さ（測った値に対する倍率。1 で測った値のまま）
  vibKNeg: number; // 自然な彩度 − の強さ（同上）
}

export const DEFAULT_TUNING: Tuning = {
  gridSize: 512,
  baseRadius: 0.05,
  baseEps: 0.3,
  hsRadius: 0.07,
  hsEps: 1,
  clarityRadius: 0.015,
  clarityEps: 0.15,
  kC: 2.0,
  kT: 0.92,
  kTNeg: 1.05,
  texSigma: 0.0005,
  texEdge: 0.43,
  texMRadius: 0.01,
  texMEps: 1,
  kTM: 0.6,
  kTMNeg: 0.53,
  texEdgeM: 1.08,
  tempScale: 1,
  tintScale: 1,
  wbU0: 0.118,
  wbQ: 0.81,
  dzStrength: 0.85,
  dzToe: 0.4,
  dzLocal: 0.8,
  dzSat: 0.15,
  dzNegVeil: 0.4,
  dzNegLocal: 0.6,
  dzNegBright: 0.25,
  dzPatch: 0.012,
  dzRadius: 0.03,
  dzEps: 0.001,
  satKPos: 0.94,
  vibK: 1,
  vibKNeg: 1,
};

export const TUNING_LABELS: Record<keyof Tuning, string> = {
  gridSize: '局所処理の縮小サイズ(px)',
  baseRadius: 'かすみ 明暗差の基準の半径',
  baseEps: 'かすみ 明暗差の輪郭の保持',
  hsRadius: 'HL/SH まとまりの半径',
  hsEps: 'HL/SH まとまりの輪郭の保持',
  clarityRadius: '明瞭度の半径',
  clarityEps: '明瞭度 輪郭の保持',
  kC: '明瞭度 強さ',
  kT: 'テクスチャ+ 細かな明暗の強さ',
  kTNeg: 'テクスチャ− 細かな明暗の強さ',
  texSigma: 'テクスチャ 細かな明暗の半径',
  texEdge: 'テクスチャ 輪郭しきい値',
  texMRadius: 'テクスチャ 中くらいの明暗の半径',
  texMEps: 'テクスチャ 中くらいの明暗の輪郭の保持',
  kTM: 'テクスチャ+ 中くらいの明暗の強さ',
  kTMNeg: 'テクスチャ− 中くらいの明暗の強さ',
  texEdgeM: 'テクスチャ 中くらいの明暗のしきい値',
  tempScale: '色温度 強さ(倍)',
  tintScale: '色かぶり 強さ(倍)',
  wbU0: '色温度 色づきを弱め始める明るさ',
  wbQ: '色温度 弱め方の形',
  dzStrength: 'かすみ除去+ 黒の引き下げ',
  dzToe: 'かすみ除去+ 暗部の保護',
  dzLocal: 'かすみ除去+ 明暗差',
  dzSat: 'かすみ除去+ 彩度',
  dzNegVeil: 'かすみ除去− 霞の量',
  dzNegLocal: 'かすみ除去− 明暗差の弱め',
  dzNegBright: 'かすみ除去− 明るさ(段)',
  dzPatch: 'かすみ 暗チャンネル半径',
  dzRadius: 'かすみ 平滑化半径',
  dzEps: 'かすみ 輪郭の保持',
  satKPos: '彩度+ 強さ',
  vibK: '自然な彩度+ 強さ(倍)',
  vibKNeg: '自然な彩度− 強さ(倍)',
};
