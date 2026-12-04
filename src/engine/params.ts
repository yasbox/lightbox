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
  toneRadius: number; // ハイライト・シャドウの基準（周りの明るさ）のぼかし半径。広いほど、明るい所どうし・暗い所どうしの明暗差が残る
  toneEps: number; // 同上、輪郭を保つ強さ（シャドウ用）。大きいほど小さな明暗差（雲と空など）をならして、その差を残す
  hlEps: number; // 同上、ハイライト用。大きいほど明るい所の中の明暗差（模様・雲など）が縮まずに残る
  hRegionRadius: number; // ハイライトのまとまり（広い範囲でならした明るさ）の半径。まとまりごとに同じ量だけ上げ下げし、その中の明暗差を保つ
  hRegionEps: number; // 同上、輪郭を保つ強さ（大きいほど広くならす）
  hRegion: number;
  hRegionLow: number; // まとまりの明るさで判断するとき、効き始めよりどれだけ下から、なだらかに効かせ始めるか（写真の白を 1 として）
  hPosRegionLow: number; // プラス側：まとまりの明るさで判断するとき、効き始めよりどれだけ下から効かせ始めるか（大きいほど全体が明るくなる）
  hPosContrast: number; // プラス側：明るい細部の明暗差を強める量（全体を明るくすることを優先して既定は 0）
  hGate: number; // 明るい所のそばの暗い画素を動かさない度合い（0 なら一緒に動かして明暗差を保つ、1 なら動かさない） // まとまりごとの上げ下げを使う割合（0 なら画素ごと、1 ならまとまりごと。小さな明るい所は画素ごとの判断で補う）
  hPixel: number; // ハイライトかどうかを、周りの明るさ（0）と、その点自体の明るさ（1）のどちらで判断するか。大きいほど暗い所の中の小さな明るい所にも効く
  hContrast: number; // ハイライト ±100 で、効く範囲の中の明暗差を強める量（0 で強めない。2 なら最も効く所で小さな差を 3 倍。大きな差はあまり強めない）
  clarityRadius: number;
  clarityEps: number;
  hNegAmt: number; // ハイライト -100 で、写真の白より明るい所を下げる量（知覚的な明るさ。効き始めからなだらかに増やす。明るい順を入れ替えない範囲に収める）
  hPosStart: number; // ハイライト +：明るいまとまりを持ち上げ始める明るさ（知覚的な明るさ。これより暗い所は動かない）
  hPosAmt: number; // ハイライト +100 で持ち上げる量（写真の白を 1 とした明るさで）。白に近い所は白を超えないように寄せる
  hlRefPct: number; // ハイライトの範囲の基準にする「写真の白」：明るい方から何 % の明るさか（暗い写真ではその写真の中の明るい所に効く）
  sStart: number; // シャドウ：効き始める明るさ（写真の白を 1 として。これより明るい所は、画素ごとの判断では動かない）
  sRegionLow: number; // シャドウ：まとまりの明るさで判断するとき、効き始めよりどれだけ上から効かせ始めるか（暗いまとまりの明るめの所も一緒に動かす）
  sFloor: number; // シャドウを動かすとき、明るい所も一緒に動かす割合（0 なら暗い所だけ。大きいほど明るい所との明暗差が縮まない）
  sContrast: number; // シャドウを動かすとき、暗い所の中の明暗差を強める量（持ち上げた暗い所が平坦に見えないように）
  sPosAmt: number; // シャドウ +100 で暗いまとまりを明るくする量（段。露光量と同じく明るさの比で上げるので、暗い所の中の明暗の比が保たれ、黒は黒のまま）
  sNegAmt: number; // シャドウ −100 で暗いまとまりを下げる量（目で見た明るさで同じ量だけ下げ、中の明暗差を保つ。黒の手前で弱めて黒は黒のまま）
  hNegStart: number; // ハイライト −：下げ始める明るさ（これより暗い所は動かない）
  hDetail: number; // ハイライト−：明るい部分の中の細かな明暗を残す割合（1 で目で見た明るさの差をそのまま残す。0 は明るさに掛け算で下げる＝細部の差も縮む）
  kC: number; // 明瞭度 +100 の強さ
  kT: number; // テクスチャ +100 の強さ
  texSigma: number; // テクスチャのぼかし半径（画像の長辺に対する割合）
  texEdge: number; // テクスチャで強い輪郭を避けるしきい値（段）
  contrastK: number;
  whitesK: number;
  blacksK: number;
  kTemp: number; // 色温度 ±100 での R/B の倍率（段）
  kTint: number;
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
  satKPos: number;
  vibK: number;
  vibRange: number; // 自然な彩度がよく効く彩度（OKLab の C）の上限
}

export const DEFAULT_TUNING: Tuning = {
  gridSize: 512,
  baseRadius: 0.05,
  baseEps: 0.3,
  toneRadius: 0.07,
  toneEps: 0.6,
  hlEps: 0.3,
  hRegionRadius: 0.1,
  hRegionEps: 3,
  hRegion: 1,
  hRegionLow: 0.3,
  hPosRegionLow: 0.6,
  hPosContrast: 0,
  hGate: 0,
  hPixel: 0,
  hContrast: 3,
  clarityRadius: 0.015,
  clarityEps: 0.15,
  hNegAmt: 0.15,
  hPosStart: 0.7,
  hPosAmt: 0.25,
  hlRefPct: 1,
  sStart: 0.5,
  sRegionLow: 0.3,
  sFloor: 0,
  sContrast: 1,
  sPosAmt: 2.4,
  sNegAmt: 0.1,
  hNegStart: 0.7,
  hDetail: 1,
  kC: 2.0,
  kT: 2.0,
  texSigma: 0.0009,
  texEdge: 0.3,
  contrastK: 0.8,
  whitesK: 0.15,
  blacksK: 0.15,
  kTemp: 2.0,
  kTint: 0.42,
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
  satKPos: 1.2,
  vibK: 1.45,
  vibRange: 0.25,
};

export const TUNING_LABELS: Record<keyof Tuning, string> = {
  gridSize: '局所処理の縮小サイズ(px)',
  baseRadius: 'かすみ 明暗差の基準の半径',
  baseEps: 'かすみ 明暗差の輪郭の保持',
  toneRadius: 'HL/SH 周りの明るさの半径',
  toneEps: 'SH 周りの明るさの輪郭の保持',
  hlEps: 'HL 周りの明るさの輪郭の保持',
  hRegionRadius: 'HL まとまりの半径',
  hRegionEps: 'HL まとまりの輪郭の保持',
  hRegion: 'HL まとまりごとに動かす割合',
  hRegionLow: 'HL まとまりの効き始めの下げ幅',
  hPosRegionLow: 'ハイライト+ まとまりの効き始めの下げ幅',
  hPosContrast: 'ハイライト+ 明暗差の強調',
  hGate: 'HL そばの暗い所を動かさない度合い',
  hPixel: 'ハイライト その点の明るさで判断',
  hContrast: 'ハイライト 明暗差の強調',
  clarityRadius: '明瞭度の半径',
  clarityEps: '明瞭度 輪郭の保持',
  hNegAmt: 'ハイライト− 最大の下げ幅',
  hPosStart: 'ハイライト+ 効き始め',
  hPosAmt: 'ハイライト+ 持ち上げ量',
  hlRefPct: 'ハイライト 写真の白（上位%）',
  sStart: 'シャドウ 効き始め',
  sRegionLow: 'シャドウ まとまりの効き始めの上げ幅',
  sFloor: 'シャドウ 明るい所も動かす割合',
  sContrast: 'シャドウ 明暗差の強調',
  sPosAmt: 'シャドウ+ 強さ(段)',
  sNegAmt: 'シャドウ− 下げ量',
  hNegStart: 'ハイライト− 効き始め',
  hDetail: 'ハイライト− 細部の保持',
  kC: '明瞭度 強さ',
  kT: 'テクスチャ 強さ',
  texSigma: 'テクスチャ 半径',
  texEdge: 'テクスチャ 輪郭しきい値',
  contrastK: 'コントラスト 強さ',
  whitesK: '白レベル 強さ',
  blacksK: '黒レベル 強さ',
  kTemp: '色温度 強さ(段)',
  kTint: '色かぶり 強さ(段)',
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
  vibK: '自然な彩度 強さ',
  vibRange: '自然な彩度 対象範囲',
};
