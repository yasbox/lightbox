// サムネイルに補正後の状態を反映する（補正を変えると1秒以内に更新）
import { db, type ThumbRecord } from '../db/db';
import { estimateAirlight } from '../engine/airlight';
import { Renderer } from '../engine/Renderer';
import { decodeRawThumb } from '../io/raw';
import { editHash, isEdited, toEngineParams, type EditSettings } from '../model/edit';
import { getState, setState } from './store';

let renderer: Renderer | null = null;
const timers = new Map<string, number>();
const queue: string[] = [];
let running = false;

export function thumbUrlFor(rec: ThumbRecord, edit: EditSettings): string {
  return URL.createObjectURL(isEdited(edit) && rec.rendered ? rec.rendered : rec.original);
}

/** 補正を変えた写真のサムネイルを、少し待ってから作り直す */
export function scheduleThumbRender(id: string, delay = 500) {
  clearTimeout(timers.get(id));
  timers.set(
    id,
    window.setTimeout(() => {
      timers.delete(id);
      if (!queue.includes(id)) queue.push(id);
      void run();
    }, delay),
  );
}

async function run() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      try {
        await renderThumb(id);
      } catch (e) {
        console.warn('サムネイルの更新に失敗', e);
      }
    }
  } finally {
    running = false;
  }
}

async function renderThumb(id: string) {
  const p = getState().photos[id];
  if (!p) return;
  const rec = await db.thumbnails.get(id);
  if (!rec) return;
  let blob: Blob = rec.original;
  if (isEdited(p.edit)) {
    const hash = editHash(p.edit);
    if (rec.rendered && rec.renderedHash === hash) {
      blob = rec.rendered;
    } else {
      const bmp = await createImageBitmap(rec.original);
      if (!renderer || renderer.contextLost) {
        renderer = new Renderer(new OffscreenCanvas(1, 1), { preserveDrawingBuffer: true });
      }
      renderer.tuning = getState().tuning;
      // RAW はカメラの色のデータで描く（ホワイトバランス・露光量を RAW の入口で掛けるため）
      if (p.raw && rec.rawCam) renderer.setRawSource(await decodeRawThumb(rec.rawCam, p.raw));
      else renderer.setSource(bmp, bmp.width, bmp.height);
      renderer.airlight = estimateAirlight(bmp, bmp.width, bmp.height);
      const srcScale = p.width && p.height ? Math.max(bmp.width, bmp.height) / Math.max(p.width, p.height) : 1;
      renderer.render(toEngineParams(p.edit), p.edit.geometry, { mode: 'crop' }, { flipY: true, srcScale, redact: p.edit.redact });
      const img = renderer.readPixels();
      bmp.close();
      const c = new OffscreenCanvas(img.width, img.height);
      c.getContext('2d')!.putImageData(img, 0, 0);
      blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
      await db.thumbnails.update(id, { rendered: blob, renderedHash: hash });
    }
  }
  // 作っている間にさらに補正が変わっていたら、もう一度作る
  const now = getState().photos[id];
  if (now && editHash(now.edit) !== editHash(p.edit)) scheduleThumbRender(id, 0);
  setState((s) => {
    const old = s.thumbs[id];
    if (old) URL.revokeObjectURL(old);
    return { thumbs: { ...s.thumbs, [id]: URL.createObjectURL(blob) } };
  });
}
