// 自動補正：今の写真のプレビューから計算して、ライトと自然な彩度に反映する
import { computeAutoTone } from '../../engine/autoTone';
import { wbGain } from '../../engine/Renderer';
import { DEFAULT_PARAMS } from '../../engine/params';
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
  const gain = wbGain({ ...DEFAULT_PARAMS, temp: photo.edit.color.temp, tint: photo.edit.color.tint }, s.tuning);
  const r = computeAutoTone(previewPixels(p), gain);
  editActive(
    (e) => {
      e.light = { exposure: r.exposure, contrast: r.contrast, highlights: r.highlights, shadows: r.shadows, whites: r.whites, blacks: r.blacks };
      if (!e.color.monochrome) e.color.vibrance = r.vibrance;
    },
    '自動補正',
    null,
  );
}
