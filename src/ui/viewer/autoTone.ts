// 自動補正：今の写真のプレビューから計算して、ライトと自然な彩度に反映する
import { computeAutoTone } from '../../engine/autoTone';
import { wbApply, wbLog } from '../../engine/Renderer';
import { rawDisplay, rawWbRel } from '../../engine/rawColor';
import { rawTone, rawToneInv } from '../../engine/rawLook';
import { editActive } from '../../state/editing';
import { getState } from '../../state/store';
import { getPreview, previewPixels } from './previewCache';

export async function applyAutoTone() {
  const s = getState();
  const id = s.activeId;
  if (!id) return;
  const photo = s.photos[id];
  const p = await getPreview(id);
  // 計算に使う画像を待つ間に別の写真へ移っていたら、その写真に当ててしまわないよう何もしない
  if (getState().activeId !== id) return;
  let r;
  if (p.raw) {
    // RAW：今のホワイトバランスで初めの見た目にした画素から求め、露光量はトーンカーブの前に倍率を掛ける形で決める
    const { rgba16, width, height, color } = p.raw;
    const rel = rawWbRel(color, photo.edit.color.rawTemp, photo.edit.color.rawTint);
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 150_000)));
    const data: number[] = [];
    const enc = (l: number) => Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055));
    for (let y = 0; y < height; y += step) {
      for (let x = 0, i = y * width * 4; x < width; x += step, i += 4 * step) {
        const c = rawDisplay([rgba16[i] / 65535, rgba16[i + 1] / 65535, rgba16[i + 2] / 65535], color, rel, 1);
        data.push(enc(c[0]), enc(c[1]), enc(c[2]), 255);
      }
    }
    r = computeAutoTone({ data: Uint8ClampedArray.from(data) }, (c) => c, (ev) => (x) => rawTone(Math.pow(2, ev) * rawToneInv(x)));
  } else {
    const L = wbLog({ temp: photo.edit.color.temp, tint: photo.edit.color.tint }, s.tuning);
    r = computeAutoTone(previewPixels(p), (c) => wbApply(c, L, s.tuning));
  }
  editActive(
    (e) => {
      e.light = { exposure: r.exposure, contrast: r.contrast, highlights: r.highlights, shadows: r.shadows, whites: r.whites, blacks: r.blacks };
      if (!e.color.monochrome) e.color.vibrance = r.vibrance;
    },
    '自動補正',
    null,
  );
}
