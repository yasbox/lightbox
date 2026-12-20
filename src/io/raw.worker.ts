// RAW の画素の変換をする Worker（画面を止めないため）。
// prep：LibRaw の出力（カメラの色の 16bit の RGB）→ GPU に載せる 16bit の RGBA と、初めの見た目の 8bit の RGBA（整数分の 1 に縮める）
// resize：16bit の RGBA の一部を、範囲の平均で縮める
import { cameraToRgba8 } from '../engine/rawColor';
import type { RawWorkerReq } from './raw';

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = (e: MessageEvent<RawWorkerReq & { id: number }>) => {
  const req = e.data;
  try {
    if (req.op === 'prep') {
      const { width: w, height: h, colors } = req;
      const rgb = new Uint16Array(req.buffer);
      const rgba16 = new Uint16Array(w * h * 4);
      for (let p = 0, q = 0, i = 0; i < w * h; i++, p += colors, q += 4) {
        rgba16[q] = rgb[p];
        rgba16[q + 1] = rgb[p + 1];
        rgba16[q + 2] = rgb[p + 2];
        rgba16[q + 3] = 65535;
      }
      const r = cameraToRgba8(rgba16, w, h, req.rgbCam, req.renditionStep);
      post({ id: req.id, rgba16, width: w, height: h, rendition: r.data, rw: r.width, rh: r.height }, [rgba16.buffer, r.data.buffer]);
    } else {
      const src = new Uint16Array(req.buffer);
      const { width: W, sx, sy, sw, sh, tw, th } = req;
      const out = new Uint16Array(tw * th * 4);
      const kx = sw / tw;
      const ky = sh / th;
      for (let ty = 0; ty < th; ty++) {
        const y0 = Math.floor(sy + ty * ky);
        const y1 = Math.max(y0 + 1, Math.floor(sy + (ty + 1) * ky));
        for (let tx = 0; tx < tw; tx++) {
          const x0 = Math.floor(sx + tx * kx);
          const x1 = Math.max(x0 + 1, Math.floor(sx + (tx + 1) * kx));
          let r = 0;
          let g = 0;
          let b = 0;
          let n = 0;
          for (let y = y0; y < y1; y++) {
            for (let x = x0, i = (y * W + x) * 4; x < x1; x++, i += 4) {
              r += src[i];
              g += src[i + 1];
              b += src[i + 2];
              n++;
            }
          }
          const o = (ty * tw + tx) * 4;
          out[o] = Math.round(r / n);
          out[o + 1] = Math.round(g / n);
          out[o + 2] = Math.round(b / n);
          out[o + 3] = 65535;
        }
      }
      post({ id: req.id, rgba16: out, width: tw, height: th }, [out.buffer]);
    }
  } catch (err) {
    post({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
};
