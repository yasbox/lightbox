// ホワイトバランスの「自動」とスポイト
import { neutralizeWb, type Vec3 } from '../../engine/Renderer';
import { getState } from '../../state/store';
import { editActive } from '../../state/editing';
import { getPreview, previewPixels } from './previewCache';

const LIN = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    t[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  return t;
})();

/** 写真全体の、極端に明るい・暗い部分を除いた平均色（グレーワールド法） */
export function averageColor(img: ImageData): Vec3 {
  const d = img.data;
  const step = Math.max(1, Math.floor(d.length / 4 / 200_000)) * 4;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < d.length; i += step) {
    const R = LIN[d[i]];
    const G = LIN[d[i + 1]];
    const B = LIN[d[i + 2]];
    const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    if (y < 0.02 || y > 0.9) continue;
    r += R;
    g += G;
    b += B;
    n++;
  }
  return n ? [r / n, g / n, b / n] : [1, 1, 1];
}

export function sampleColor(img: ImageData, x: number, y: number, radius = 2): Vec3 {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let j = -radius; j <= radius; j++) {
    for (let i = -radius; i <= radius; i++) {
      const px = Math.min(img.width - 1, Math.max(0, Math.round(x) + i));
      const py = Math.min(img.height - 1, Math.max(0, Math.round(y) + j));
      const k = (py * img.width + px) * 4;
      r += LIN[img.data[k]];
      g += LIN[img.data[k + 1]];
      b += LIN[img.data[k + 2]];
      n++;
    }
  }
  return [r / n, g / n, b / n];
}

export async function applyAutoWb() {
  const id = getState().activeId;
  if (!id) return;
  const p = await getPreview(id);
  if (getState().activeId !== id) return; // 待つ間に別の写真へ移った
  const { temp, tint } = neutralizeWb(averageColor(previewPixels(p)), getState().tuning);
  editActive(
    (e) => {
      e.color.wbMode = 'auto';
      e.color.temp = temp;
      e.color.tint = tint;
    },
    'ホワイトバランス：自動',
    'wb',
  );
}

/** スポイトでクリックした位置（プレビュー画像の画素座標）を無彩色にする */
export async function applyWbPick(srcX: number, srcY: number) {
  const id = getState().activeId;
  if (!id) return;
  const p = await getPreview(id);
  if (getState().activeId !== id) return; // 待つ間に別の写真へ移った
  const { temp, tint } = neutralizeWb(sampleColor(previewPixels(p), srcX, srcY), getState().tuning);
  editActive(
    (e) => {
      e.color.wbMode = 'custom';
      e.color.temp = temp;
      e.color.tint = tint;
    },
    'ホワイトバランス：選択ツール',
    'wb',
  );
}
