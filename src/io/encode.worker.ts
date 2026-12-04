// 書き出し用の圧縮を行う Worker（画面を止めないため）
import type { ExportFormat } from '../model/exportOptions';

interface Req {
  id: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
  format: ExportFormat;
  /** 1〜100 */
  quality: number;
  /** ファイルサイズの上限（バイト、0 で上限なし）。超える場合は画質を下げて収める */
  maxBytes: number;
  pngOptimize: boolean;
}

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

async function encode(img: ImageData, format: ExportFormat, quality: number, pngOptimize: boolean): Promise<ArrayBuffer> {
  switch (format) {
    case 'jpeg': {
      const { default: enc } = await import('@jsquash/jpeg/encode');
      // プログレッシブにしない（圧縮時間がおよそ半分になり、サイズの増加は数%）
      return enc(img, { quality, progressive: false });
    }
    case 'webp': {
      const { default: enc } = await import('@jsquash/webp/encode');
      return enc(img, { quality });
    }
    case 'avif': {
      const { default: enc } = await import('@jsquash/avif/encode');
      return enc(img, { quality, speed: 6 });
    }
    case 'png': {
      const canvas = new OffscreenCanvas(img.width, img.height);
      canvas.getContext('2d')!.putImageData(img, 0, 0);
      let out = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
      if (pngOptimize) {
        const { default: optimise } = await import('@jsquash/oxipng/optimise');
        out = await optimise(out, { level: 2, interlace: false, optimiseAlpha: true });
      }
      return out;
    }
  }
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const { id, width, height, buffer, format, quality, maxBytes, pngOptimize } = e.data;
  try {
    const img = new ImageData(new Uint8ClampedArray(buffer), width, height);
    const t0 = performance.now();
    let out = await encode(img, format, quality, pngOptimize);
    let usedQuality = quality;
    let overLimit = false;
    if (maxBytes > 0 && out.byteLength > maxBytes && format !== 'png') {
      // 画質を二分探索で下げ、上限に収まる最も高い画質を探す
      let lo = 1;
      let hi = quality - 1;
      let best: ArrayBuffer | null = null;
      let smallest = out;
      for (let i = 0; i < 7 && lo <= hi; i++) {
        const mid = Math.round((lo + hi) / 2);
        const r = await encode(img, format, mid, false);
        if (r.byteLength < smallest.byteLength) smallest = r;
        if (r.byteLength <= maxBytes) {
          best = r;
          usedQuality = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (best) out = best;
      else {
        out = smallest;
        usedQuality = 1;
        overLimit = true;
      }
    } else if (maxBytes > 0 && out.byteLength > maxBytes) {
      overLimit = true;
    }
    post({ id, buffer: out, ms: performance.now() - t0, usedQuality, overLimit }, [out]);
  } catch (err) {
    post({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
