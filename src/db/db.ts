// 補正内容などの保存先（ブラウザの IndexedDB）
import Dexie, { type Table } from 'dexie';
import type { HistoryRecord, Photo, Session, Version } from '../model/types';
import type { EditPreset } from '../model/presets';
import type { ExportPreset } from '../model/exportOptions';

export interface ThumbRecord {
  photoId: string;
  /** 補正前のサムネイル（長辺 400px） */
  original: Blob;
  /** 補正後のサムネイル */
  rendered?: Blob;
  /** rendered を作ったときの補正内容のハッシュ */
  renderedHash?: string;
  /** RAW のとき：同じ大きさのカメラの色のデータ（2.2 乗の値の JPEG。補正したサムネイルを RAW の入口で描くため） */
  rawCam?: Blob;
}

export interface SettingRecord {
  key: string;
  value: unknown;
}

export interface HandleRecord {
  key: string;
  handle: FileSystemDirectoryHandle;
}

class AppDB extends Dexie {
  sessions!: Table<Session, string>;
  photos!: Table<Photo, string>;
  history!: Table<HistoryRecord, string>;
  versions!: Table<Version, string>;
  presets!: Table<EditPreset, string>;
  exportPresets!: Table<ExportPreset, string>;
  thumbnails!: Table<ThumbRecord, string>;
  settings!: Table<SettingRecord, string>;
  handles!: Table<HandleRecord, string>;

  constructor() {
    super('photo-editor');
    this.version(1).stores({
      sessions: 'id, lastOpenedAt',
      photos: 'id, sessionId',
      history: 'photoId, sessionId',
      versions: 'id, photoId',
      presets: 'id, group',
      exportPresets: 'id',
      thumbnails: 'photoId',
      settings: 'key',
      handles: 'key',
    });
  }
}

export const db = new AppDB();

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const r = await db.settings.get(key);
  return r === undefined ? fallback : (r.value as T);
}

export function putSetting(key: string, value: unknown) {
  return db.settings.put({ key, value });
}

/** 保存領域がブラウザに消されないよう、永続化を求める */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

function isQuota(e: unknown): boolean {
  const err = e as { name?: string; inner?: { name?: string } };
  return err?.name === 'QuotaExceededError' || err?.inner?.name === 'QuotaExceededError';
}

/** 保存領域が足りないとき、今のセッション以外のサムネイルを消して空ける（補正内容は消さない） */
export async function pruneThumbnails(keep: Set<string>): Promise<number> {
  const ids = (await db.thumbnails.toCollection().primaryKeys()).filter((id) => !keep.has(id));
  await db.thumbnails.bulkDelete(ids);
  return ids.length;
}

export async function withQuotaRetry<T>(fn: () => Promise<T>, keep: Set<string>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isQuota(e)) throw e;
    await pruneThumbnails(keep);
    return fn();
  }
}
