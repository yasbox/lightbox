// ホワイトバランスの「自動」とスポイト
import { neutralizeWb, type Vec3 } from '../../engine/Renderer';
import { getState } from '../../state/store';
import { editActive } from '../../state/editing';
import { getPreview, previewPixels } from './previewCache';
import { estimateLight, estimateLightRaw } from '../../engine/autoWb';
import { tempTintForMul, type RawColor } from '../../engine/rawColor';

const LIN = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    t[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  return t;
})();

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

/** RAW：撮影時の白に対する光の色 light を無彩色にする色温度（50 K 単位）・色かぶり補正 */
function rawWbFor(raw: RawColor, light: Vec3): { temp: number; tint: number } {
  // 撮影時の白で合わせたデータの中で光が light の色なので、倍率を light で割れば白になる（緑を 1 にそろえる）
  const r = tempTintForMul(raw, [(raw.asShot[0] * light[1]) / light[0], 1, (raw.asShot[2] * light[1]) / light[2]]);
  return { temp: Math.round(r.temp / 50) * 50, tint: Math.round(r.tint) };
}

/** RAW のカメラの色の 16bit の RGBA の、(x, y) の周りの平均（リニア） */
function sampleRaw(rgba16: Uint16Array, w: number, h: number, x: number, y: number, radius = 2): Vec3 {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let j = -radius; j <= radius; j++) {
    for (let i = -radius; i <= radius; i++) {
      const px = Math.min(w - 1, Math.max(0, Math.round(x) + i));
      const py = Math.min(h - 1, Math.max(0, Math.round(y) + j));
      const k = (py * w + px) * 4;
      r += rgba16[k];
      g += rgba16[k + 1];
      b += rgba16[k + 2];
      n++;
    }
  }
  return [Math.max(r, 1) / n, Math.max(g, 1) / n, Math.max(b, 1) / n];
}

export async function applyAutoWb() {
  const id = getState().activeId;
  if (!id) return;
  const p = await getPreview(id);
  if (getState().activeId !== id) return; // 待つ間に別の写真へ移った
  if (p.raw) {
    const w = rawWbFor(p.raw.color, estimateLightRaw(p.raw.rgba16));
    editActive(
      (e) => {
        e.color.wbMode = 'auto';
        e.color.rawTemp = w.temp;
        e.color.rawTint = w.tint;
      },
      'ホワイトバランス：自動',
      'wb',
    );
    return;
  }
  const { temp, tint } = neutralizeWb(estimateLight(previewPixels(p)), getState().tuning);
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
  if (p.raw) {
    const w = rawWbFor(p.raw.color, sampleRaw(p.raw.rgba16, p.raw.width, p.raw.height, srcX, srcY));
    editActive(
      (e) => {
        e.color.wbMode = 'custom';
        e.color.rawTemp = w.temp;
        e.color.rawTint = w.tint;
      },
      'ホワイトバランス：選択ツール',
      'wb',
    );
    return;
  }
  const { temp, tint } = neutralizeWb(sampleColor(previewPixels(p), srcX, srcY), getState().tuning, 0.5);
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
