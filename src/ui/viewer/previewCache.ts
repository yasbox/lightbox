// 表示用に展開した画像の置き場（前後1枚を先読み）
import { estimateAirlight } from '../../engine/airlight';
import type { Vec3 } from '../../engine/Renderer';
import { decodeImage } from '../../io/decode';
import { markDirty, photoFile, reconcileCropAfterSize } from '../../state/library';
import { getState, setState } from '../../state/store';

/** プレビューの長辺の上限 */
export const PREVIEW_LONG_EDGE = 2560;
const KEEP = 4;

export interface Preview {
  bitmap: ImageBitmap;
  airlight: Vec3;
  /** 向き補正後の元画像の大きさ */
  originalWidth: number;
  originalHeight: number;
  decodeMs: number;
  via: string;
  profile: string;
  /** スポイト・自動ホワイトバランス用の画素（必要になったときに作る） */
  pixels?: ImageData;
}

const cache = new Map<string, Preview>();
const inflight = new Map<string, Promise<Preview>>();

function rememberSize(id: string, w: number, h: number) {
  const p = getState().photos[id];
  if (p && (p.width !== w || p.height !== h)) {
    const wasUnknown = !(p.width > 0);
    setState((s) => ({ photos: { ...s.photos, [id]: { ...s.photos[id], width: w, height: h } } }));
    markDirty([id]);
    if (wasUnknown) reconcileCropAfterSize(id);
  }
}

export function getCachedPreview(id: string): Preview | undefined {
  return cache.get(id);
}

export function getPreview(id: string): Promise<Preview> {
  const hit = cache.get(id);
  if (hit) {
    cache.delete(id);
    cache.set(id, hit); // 最近使ったものを後ろへ
    return Promise.resolve(hit);
  }
  const running = inflight.get(id);
  if (running) return running;
  const job = (async () => {
    const file = await photoFile(id);
    const d = await decodeImage(file, PREVIEW_LONG_EDGE);
    const p: Preview = {
      bitmap: d.bitmap,
      airlight: estimateAirlight(d.bitmap, d.width, d.height),
      originalWidth: d.originalWidth,
      originalHeight: d.originalHeight,
      decodeMs: d.decodeMs,
      via: d.via,
      profile: d.profile,
    };
    rememberSize(id, d.originalWidth, d.originalHeight);
    cache.set(id, p);
    trim();
    return p;
  })();
  inflight.set(id, job);
  job.finally(() => inflight.delete(id)).catch(() => {});
  return job;
}

function trim() {
  const active = getState().activeId;
  while (cache.size > KEEP) {
    const oldest = [...cache.keys()].find((k) => k !== active);
    if (!oldest) break;
    cache.get(oldest)!.bitmap.close();
    cache.delete(oldest);
  }
}

/** 画素を読む（スポイト・自動ホワイトバランス用） */
export function previewPixels(p: Preview): ImageData {
  if (!p.pixels) {
    const c = new OffscreenCanvas(p.bitmap.width, p.bitmap.height);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(p.bitmap, 0, 0);
    p.pixels = g.getImageData(0, 0, c.width, c.height);
  }
  return p.pixels;
}

// 100% 表示用の元の解像度の画像（1枚だけ持つ）
let full: { id: string; bitmap: ImageBitmap } | null = null;
let fullJob: { id: string; job: Promise<ImageBitmap> } | null = null;

export function getFullRes(id: string): Promise<ImageBitmap> {
  if (full?.id === id) return Promise.resolve(full.bitmap);
  if (fullJob?.id === id) return fullJob.job;
  const job = (async () => {
    const d = await decodeImage(await photoFile(id));
    if (full) full.bitmap.close();
    full = { id, bitmap: d.bitmap };
    return d.bitmap;
  })();
  fullJob = { id, job };
  job.finally(() => {
    if (fullJob?.job === job) fullJob = null;
  }).catch(() => {});
  return job;
}

/** セッションを切り替えたときなどに全部捨てる */
export function clearPreviews() {
  for (const p of cache.values()) p.bitmap.close();
  cache.clear();
  if (full) full.bitmap.close();
  full = null;
}
