// モザイクの塗りを、元画像に重なる範囲の画像（効果ごとに 1 枚。不透明度が塗りの濃さ）に描く
import type { RedactKind, RedactStroke } from '../model/redact';

export const REDACT_ORDER: RedactKind[] = ['mosaic', 'blur', 'fill'];

/** 元画像のうち、いまの画像が受け持つ範囲（0〜1） */
export interface RedactRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const FULL_RECT: RedactRect = { x0: 0, y0: 0, x1: 1, y1: 1 };

/**
 * 1 つの効果の塗りを、w × h のキャンバスに描く（白で塗り、消しゴムは消す）。
 * rect は元画像のうち、このキャンバスが受け持つ範囲（書き出しで切り抜き範囲だけを取り出したとき）。
 * 画素を読み出さずに、そのまま GPU へ送る（読み出すと遅いため）
 */
export function drawRedact(c: OffscreenCanvas, strokes: RedactStroke[], w: number, h: number, rect: RedactRect = FULL_RECT) {
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const g = c.getContext('2d')!;
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, w, h);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  const rw = rect.x1 - rect.x0;
  const rh = rect.y1 - rect.y0;
  // 元画像の長辺（このキャンバスの画素で）
  const long = Math.max(w / rw, h / rh);
  const X = (x: number) => ((x - rect.x0) / rw) * w;
  const Y = (y: number) => ((y - rect.y0) / rh) * h;
  for (const s of strokes) {
    g.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    const lw = Math.max(1, s.size * long);
    g.lineWidth = lw;
    const p = s.points;
    g.beginPath();
    if (p.length === 2) {
      g.arc(X(p[0]), Y(p[1]), lw / 2, 0, Math.PI * 2);
      g.fill();
      continue;
    }
    g.moveTo(X(p[0]), Y(p[1]));
    for (let i = 2; i < p.length; i += 2) g.lineTo(X(p[i]), Y(p[i + 1]));
    g.stroke();
  }
}
