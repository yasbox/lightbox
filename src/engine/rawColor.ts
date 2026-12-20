// RAW の色：ホワイトバランス（色温度 K・色かぶり補正）とカメラの倍率の変換、カメラの色 → sRGB → 初めの見た目。
// 色温度・色かぶり補正と色度の変換は DNG の仕様と同じ Robertson 法（CIE 1960 の uv で、等色温度線に沿って色かぶり補正をずらす）。
// カメラの色の行列は LibRaw のもの：camXyz は XYZ（D65 の白で正規化）→ カメラ、rgbCam は白を合わせたカメラの色 → sRGB（リニア）
import { rawTone } from './rawLook';

export type Vec3 = [number, number, number];
export type Mat3 = [Vec3, Vec3, Vec3];

/** RAW 1 枚の色の情報（LibRaw から読む） */
export interface RawColor {
  /** 撮影時のホワイトバランスの倍率（赤・緑・青。緑を 1 にそろえる） */
  asShot: Vec3;
  /** XYZ → カメラの色 */
  camXyz: Mat3;
  /** 白を合わせたカメラの色 → sRGB（リニア） */
  rgbCam: Mat3;
}

/** 展開した RAW（カメラの色、撮影時のホワイトバランスで白を合わせた 16bit・リニアの RGBA、撮影時の向きを反映済み） */
export interface RawImage {
  rgba16: Uint16Array;
  width: number;
  height: number;
  color: RawColor;
}

/** RAW のホワイトバランスの範囲 */
export const RAW_TEMP_MIN = 2000;
export const RAW_TEMP_MAX = 50000;
export const RAW_TINT_MIN = -150;
export const RAW_TINT_MAX = 150;

// Robertson 法の表：[逆色温度（ミレッド）, u, v, 等色温度線の傾き]
const TABLE: [number, number, number, number][] = [
  [0, 0.18006, 0.26352, -0.24341],
  [10, 0.18066, 0.26589, -0.25479],
  [20, 0.18133, 0.26846, -0.26876],
  [30, 0.18208, 0.27119, -0.28539],
  [40, 0.18293, 0.27407, -0.3047],
  [50, 0.18388, 0.27709, -0.32675],
  [60, 0.18494, 0.28021, -0.35156],
  [70, 0.18611, 0.28342, -0.37915],
  [80, 0.1874, 0.28668, -0.40955],
  [90, 0.1888, 0.28997, -0.44278],
  [100, 0.19032, 0.29326, -0.47888],
  [125, 0.19462, 0.30141, -0.58204],
  [150, 0.19962, 0.30921, -0.70471],
  [175, 0.20525, 0.31647, -0.84901],
  [200, 0.21142, 0.32312, -1.0182],
  [225, 0.21807, 0.32909, -1.2168],
  [250, 0.22511, 0.33439, -1.4512],
  [275, 0.23247, 0.33904, -1.7298],
  [300, 0.2401, 0.34308, -2.0637],
  [325, 0.24702, 0.34655, -2.4681],
  [350, 0.25591, 0.34951, -2.9641],
  [375, 0.264, 0.352, -3.5814],
  [400, 0.27218, 0.35407, -4.3633],
  [425, 0.28039, 0.35577, -5.3762],
  [450, 0.28863, 0.35714, -6.7262],
  [475, 0.29685, 0.35823, -8.5955],
  [500, 0.30505, 0.35907, -11.324],
  [525, 0.3132, 0.35968, -15.628],
  [550, 0.32129, 0.36011, -23.325],
  [575, 0.32931, 0.36038, -40.77],
  [600, 0.33724, 0.36051, -116.45],
];
/** 色かぶり補正 1 あたりの、等色温度線に沿った uv のずれ（DNG の仕様と同じ） */
const TINT_SCALE = -3000;

/** 色温度 K・色かぶり補正 → 白の色度 xy */
export function tempTintToXy(temp: number, tint: number): [number, number] {
  const r = 1e6 / temp;
  const offset = tint / TINT_SCALE;
  for (let i = 0; i < TABLE.length - 1; i++) {
    if (r < TABLE[i + 1][0] || i === TABLE.length - 2) {
      const f = (TABLE[i + 1][0] - r) / (TABLE[i + 1][0] - TABLE[i][0]);
      let u = TABLE[i][1] * f + TABLE[i + 1][1] * (1 - f);
      let v = TABLE[i][2] * f + TABLE[i + 1][2] * (1 - f);
      const n1 = Math.hypot(1, TABLE[i][3]);
      const n2 = Math.hypot(1, TABLE[i + 1][3]);
      let du = (1 / n1) * f + (1 / n2) * (1 - f);
      let dv = (TABLE[i][3] / n1) * f + (TABLE[i + 1][3] / n2) * (1 - f);
      const n3 = Math.hypot(du, dv);
      du /= n3;
      dv /= n3;
      u += du * offset;
      v += dv * offset;
      const d = u - 4 * v + 2;
      return [(1.5 * u) / d, v / d];
    }
  }
  return [0.3127, 0.329];
}

/** 白の色度 xy → 色温度 K・色かぶり補正 */
export function xyToTempTint(x: number, y: number): { temp: number; tint: number } {
  const den = 1.5 - x + 6 * y;
  const u = (2 * x) / den;
  const v = (3 * y) / den;
  let lastDt = 0;
  let lastDu = 0;
  let lastDv = 0;
  for (let i = 1; i < TABLE.length; i++) {
    const n = Math.hypot(1, TABLE[i][3]);
    let du = 1 / n;
    let dv = TABLE[i][3] / n;
    const uu = u - TABLE[i][1];
    const vv = v - TABLE[i][2];
    let dt = -uu * dv + vv * du;
    if (dt <= 0 || i === TABLE.length - 1) {
      if (dt > 0) dt = 0;
      dt = -dt;
      const f = i === 1 ? 0 : dt / (lastDt + dt);
      const temp = 1e6 / (TABLE[i - 1][0] * f + TABLE[i][0] * (1 - f));
      const uu2 = u - (TABLE[i - 1][1] * f + TABLE[i][1] * (1 - f));
      const vv2 = v - (TABLE[i - 1][2] * f + TABLE[i][2] * (1 - f));
      du = du * (1 - f) + lastDu * f;
      dv = dv * (1 - f) + lastDv * f;
      const n2 = Math.hypot(du, dv);
      return { temp, tint: ((uu2 * du) / n2 + (vv2 * dv) / n2) * TINT_SCALE };
    }
    lastDt = dt;
    lastDu = du;
    lastDv = dv;
  }
  return { temp: 6500, tint: 0 };
}

const mul3 = (m: Mat3, c: Vec3): Vec3 => [
  m[0][0] * c[0] + m[0][1] * c[1] + m[0][2] * c[2],
  m[1][0] * c[0] + m[1][1] * c[1] + m[1][2] * c[2],
  m[2][0] * c[0] + m[2][1] * c[1] + m[2][2] * c[2],
];

function inv3(m: Mat3): Mat3 {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}

/** 色温度 K・色かぶり補正の光を白にするカメラの倍率（緑を 1 にそろえる） */
export function mulForTempTint(rc: RawColor, temp: number, tint: number): Vec3 {
  const [x, y] = tempTintToXy(temp, tint);
  const cam = mul3(rc.camXyz, [x / y, 1, (1 - x - y) / y]);
  const m = cam.map((v) => 1 / Math.max(v, 1e-6)) as Vec3;
  return [m[0] / m[1], 1, m[2] / m[1]];
}

/** カメラの倍率 → その倍率で白になる光の色温度 K・色かぶり補正 */
export function tempTintForMul(rc: RawColor, mul: Vec3): { temp: number; tint: number } {
  const cam: Vec3 = [1 / mul[0], 1 / mul[1], 1 / mul[2]];
  const [X, Y, Z] = mul3(inv3(rc.camXyz), cam);
  const s = X + Y + Z;
  const r = xyToTempTint(X / s, Y / s);
  return { temp: Math.min(RAW_TEMP_MAX, Math.max(RAW_TEMP_MIN, r.temp)), tint: Math.min(RAW_TINT_MAX, Math.max(RAW_TINT_MIN, r.tint)) };
}

/** 撮影時のホワイトバランスの色温度 K・色かぶり補正（表示用に丸める） */
export function asShotTempTint(rc: RawColor): { temp: number; tint: number } {
  const r = tempTintForMul(rc, rc.asShot);
  return { temp: Math.round(r.temp / 50) * 50, tint: Math.round(r.tint) };
}

/**
 * 補正のホワイトバランスの、撮影時に対する倍率（展開した画像は撮影時のホワイトバランスで白を合わせてあるので、その上に掛ける）。
 * temp が 0 なら撮影時のまま
 */
export function rawWbRel(rc: RawColor, temp: number, tint: number): Vec3 {
  if (!temp) return [1, 1, 1];
  const m = mulForTempTint(rc, temp, tint);
  return [m[0] / rc.asShot[0], 1, m[2] / rc.asShot[2]];
}

/**
 * GPU の入口（シェーダーの rawDisplay）と同じ：カメラの色（撮影時のホワイトバランスで白を合わせた値、0〜1）→ 初めの見た目（リニアの sRGB）。
 * rel はホワイトバランスの倍率、gain は露光量（2^段）。白飛びした所はホワイトバランスで色が付かないよう無彩色へ寄せる
 */
export function rawDisplay(cam: Vec3, rc: RawColor, rel: Vec3, gain: number): Vec3 {
  const mx = Math.max(cam[0], cam[1], cam[2]);
  let c: Vec3 = [cam[0] * rel[0], cam[1] * rel[1], cam[2] * rel[2]];
  const k = Math.min(1, Math.max(0, (mx - 0.9) / 0.1));
  if (k > 0) {
    const t = k * k * (3 - 2 * k);
    const a = (c[0] + c[1] + c[2]) / 3;
    c = c.map((v) => v + (a - v) * t) as Vec3;
  }
  const s = mul3(rc.rgbCam, c);
  return [rawTone(Math.max(0, s[0]) * gain), rawTone(Math.max(0, s[1]) * gain), rawTone(Math.max(0, s[2]) * gain)];
}

/** ケルビンのスライダーの位置（ミレッドで等間隔。0 が 2000 K、1000 が 50000 K） */
export function tempToPos(temp: number): number {
  const lo = 1e6 / RAW_TEMP_MIN;
  const hi = 1e6 / RAW_TEMP_MAX;
  return Math.round(((lo - 1e6 / temp) / (lo - hi)) * 1000);
}

export function posToTemp(pos: number): number {
  const lo = 1e6 / RAW_TEMP_MIN;
  const hi = 1e6 / RAW_TEMP_MAX;
  const t = 1e6 / (lo - (pos / 1000) * (lo - hi));
  // 細かすぎる値にならないよう、低い所は 10 K、高い所は 100 K 単位に丸める
  const q = t < 10000 ? 10 : 100;
  return Math.round(t / q) * q;
}

// 4×4 の規則的なディザー（0〜1）。8bit にするときの階調の段差を目立たなくする
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
let ENC8: Float32Array | null = null;

/**
 * カメラの色の 16bit の RGBA（撮影時のホワイトバランス）→ 初めの見た目の 8bit の sRGB の RGBA。
 * step × step の範囲の平均で縮める（空気の色の推定・サムネイル・表示用の小さな画像）
 */
export function cameraToRgba8(rgba16: Uint16Array, w: number, h: number, rgbCam: Mat3, step = 1): { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } {
  if (!ENC8) {
    ENC8 = new Float32Array(4097);
    for (let i = 0; i <= 4096; i++) {
      const l = i / 4096;
      ENC8[i] = 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);
    }
  }
  const rc: RawColor = { asShot: [1, 1, 1], camXyz: rgbCam, rgbCam };
  const one: Vec3 = [1, 1, 1];
  const ow = Math.max(1, Math.floor(w / step));
  const oh = Math.max(1, Math.floor(h / step));
  const out = new Uint8ClampedArray(ow * oh * 4);
  const n = step * step * 65535;
  for (let y = 0; y < oh; y++) {
    const row = (y & 3) * 4;
    for (let x = 0; x < ow; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < step; j++) {
        for (let i = 0, p = ((y * step + j) * w + x * step) * 4; i < step; i++, p += 4) {
          r += rgba16[p];
          g += rgba16[p + 1];
          b += rgba16[p + 2];
        }
      }
      const c = rawDisplay([r / n, g / n, b / n], rc, one, 1);
      const d = BAYER[row + (x & 3)];
      const q = (y * ow + x) * 4;
      out[q] = ENC8[Math.round(Math.min(1, c[0]) * 4096)] + d;
      out[q + 1] = ENC8[Math.round(Math.min(1, c[1]) * 4096)] + d;
      out[q + 2] = ENC8[Math.round(Math.min(1, c[2]) * 4096)] + d;
      out[q + 3] = 255;
    }
  }
  return { data: out, width: ow, height: oh };
}
