// 埋め込みカラープロファイル（ICC、行列＋トーンカーブ型）を読み、sRGB に変換する。
// ブラウザが自動で変換してくれない TIFF で使う（Adobe RGB、Display P3 など）。

export interface ColorProfile {
  /** リニア RGB → XYZ（D50）の行列（行優先 3×3） */
  toXYZ: number[];
  /** 0〜255 の値をリニア値にする表 */
  decodeLut: Float32Array;
  description: string;
}

const SRGB_D50 = [0.4360747, 0.3850649, 0.1430804, 0.2225045, 0.7168786, 0.0606169, 0.0139322, 0.0971045, 0.7141733];
// Display P3（D65 白色、Bradford で D50 に順応）
const P3_D50 = [0.5151187, 0.2919778, 0.1571035, 0.2411892, 0.6922441, 0.0665668, -0.0010505, 0.0418791, 0.7840713];

function srgbDecode(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function lutFrom(fn: (v: number) => number): Float32Array {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) t[i] = fn(i / 255);
  return t;
}

export const DISPLAY_P3: ColorProfile = { toXYZ: P3_D50, decodeLut: lutFrom(srgbDecode), description: 'Display P3' };

function invert3(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
}

function mul3(a: number[], b: number[]): number[] {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

const SRGB_FROM_XYZ = invert3(SRGB_D50);

/** ICC の中身を読む。行列＋トーンカーブ型でない（変換できない）場合は null */
export function parseIcc(bytes: Uint8Array): ColorProfile | null {
  if (bytes.length < 132) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const str = (o: number, n: number) => String.fromCharCode(...bytes.subarray(o, o + n));
  if (str(36, 4) !== 'acsp' || str(16, 4) !== 'RGB ') return null;
  const count = dv.getUint32(128);
  const tags = new Map<string, { off: number; size: number }>();
  for (let i = 0; i < count && 132 + i * 12 + 12 <= bytes.length; i++) {
    const p = 132 + i * 12;
    tags.set(str(p, 4), { off: dv.getUint32(p + 4), size: dv.getUint32(p + 8) });
  }
  const s15 = (o: number) => dv.getInt32(o) / 65536;
  const xyz = (sig: string): [number, number, number] | null => {
    const t = tags.get(sig);
    if (!t || str(t.off, 4) !== 'XYZ ') return null;
    return [s15(t.off + 8), s15(t.off + 12), s15(t.off + 16)];
  };
  const r = xyz('rXYZ');
  const g = xyz('gXYZ');
  const b = xyz('bXYZ');
  if (!r || !g || !b) return null;

  const trc = tags.get('rTRC') ?? tags.get('gTRC');
  let decode: (v: number) => number = srgbDecode;
  if (trc) {
    const type = str(trc.off, 4);
    if (type === 'curv') {
      const n = dv.getUint32(trc.off + 8);
      if (n === 0) decode = (v) => v;
      else if (n === 1) {
        const gamma = dv.getUint16(trc.off + 12) / 256;
        decode = (v) => Math.pow(v, gamma);
      } else {
        const table = Array.from({ length: n }, (_, i) => dv.getUint16(trc.off + 12 + i * 2) / 65535);
        decode = (v) => {
          const x = v * (n - 1);
          const i0 = Math.floor(x);
          const i1 = Math.min(n - 1, i0 + 1);
          return table[i0] + (table[i1] - table[i0]) * (x - i0);
        };
      }
    } else if (type === 'para') {
      const fn = dv.getUint16(trc.off + 8);
      const p = Array.from({ length: 7 }, (_, i) => (trc.off + 12 + i * 4 + 4 <= bytes.length ? s15(trc.off + 12 + i * 4) : 0));
      const [gm, a, bb, c, d, e, f] = p;
      decode = (v) => {
        switch (fn) {
          case 0:
            return Math.pow(v, gm);
          case 1:
            return v >= -bb / a ? Math.pow(a * v + bb, gm) : 0;
          case 2:
            return v >= -bb / a ? Math.pow(a * v + bb, gm) + c : c;
          case 3:
            return v >= d ? Math.pow(a * v + bb, gm) : c * v;
          case 4:
            return v >= d ? Math.pow(a * v + bb, gm) + e : c * v + f;
          default:
            return srgbDecode(v);
        }
      };
    }
  }

  let description = '';
  const desc = tags.get('desc');
  if (desc) {
    const type = str(desc.off, 4);
    if (type === 'desc') {
      const n = dv.getUint32(desc.off + 8);
      description = str(desc.off + 12, Math.max(0, Math.min(n - 1, 128)));
    } else if (type === 'mluc') {
      const recLen = dv.getUint32(desc.off + 12);
      if (recLen >= 12) {
        const len = dv.getUint32(desc.off + 20);
        const off = dv.getUint32(desc.off + 24);
        let s = '';
        for (let i = 0; i < len / 2 && i < 128; i++) s += String.fromCharCode(dv.getUint16(desc.off + off + i * 2));
        description = s;
      }
    }
  }

  return {
    toXYZ: [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]],
    decodeLut: lutFrom(decode),
    description,
  };
}

/** sRGB とほぼ同じなら変換を省く */
export function isSrgbLike(p: ColorProfile): boolean {
  const m = mul3(SRGB_FROM_XYZ, p.toXYZ);
  const ident = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (m.some((v, i) => Math.abs(v - ident[i]) > 0.01)) return false;
  for (let i = 0; i < 256; i += 5) {
    if (Math.abs(p.decodeLut[i] - srgbDecode(i / 255)) > 0.004) return false;
  }
  return true;
}

let encodeLut: Uint8Array | null = null;
function getEncodeLut(): Uint8Array {
  if (!encodeLut) {
    encodeLut = new Uint8Array(65536);
    for (let i = 0; i < 65536; i++) {
      const v = i / 65535;
      const e = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
      encodeLut[i] = Math.round(e * 255);
    }
  }
  return encodeLut;
}

/** RGBA8 の画素をその場で sRGB に変換する（色域外は切り詰め） */
export function convertToSrgbInPlace(data: Uint8ClampedArray | Uint8Array, p: ColorProfile) {
  const m = mul3(SRGB_FROM_XYZ, p.toXYZ);
  const dec = p.decodeLut;
  const enc = getEncodeLut();
  const q = (v: number) => enc[v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535)];
  for (let i = 0; i < data.length; i += 4) {
    const r = dec[data[i]];
    const g = dec[data[i + 1]];
    const b = dec[data[i + 2]];
    data[i] = q(m[0] * r + m[1] * g + m[2] * b);
    data[i + 1] = q(m[3] * r + m[4] * g + m[5] * b);
    data[i + 2] = q(m[6] * r + m[7] * g + m[8] * b);
  }
}
