// 撮影情報の向き（1〜8）を RGBA の画素に反映する（ブラウザが自動でしてくれない TIFF 用）

export function applyOrientation(
  data: Uint8ClampedArray<ArrayBuffer>,
  w: number,
  h: number,
  orientation: number,
): { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } {
  if (!orientation || orientation === 1 || orientation > 8) return { data, width: w, height: h };
  const swap = orientation >= 5;
  const W = swap ? h : w;
  const H = swap ? w : h;
  const out = new Uint8ClampedArray(W * H * 4);
  const src32 = new Uint32Array(data.buffer, data.byteOffset, w * h);
  const dst32 = new Uint32Array(out.buffer);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let X: number;
      let Y: number;
      switch (orientation) {
        case 2: X = w - 1 - x; Y = y; break;
        case 3: X = w - 1 - x; Y = h - 1 - y; break;
        case 4: X = x; Y = h - 1 - y; break;
        case 5: X = y; Y = x; break;
        case 6: X = h - 1 - y; Y = x; break;
        case 7: X = h - 1 - y; Y = w - 1 - x; break;
        default: X = y; Y = w - 1 - x; break; // 8
      }
      dst32[Y * W + X] = src32[y * w + x];
    }
  }
  return { data: out, width: W, height: H };
}
