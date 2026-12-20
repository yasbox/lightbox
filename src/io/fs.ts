import { get, set } from 'idb-keyval';
import { isHeicName, isImageName, SUPPORTED_EXTENSIONS } from './decode';
import type { Photo, Session } from '../model/types';
import type { Collision } from '../model/exportOptions';

export const fsSupported = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
export const filePickerSupported = typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';

export interface FolderEntry {
  name: string;
  relPath: string;
  handle: FileSystemFileHandle;
}

export async function pickDirectory(mode: FsPermissionMode, id: string): Promise<FileSystemDirectoryHandle> {
  if (!window.showDirectoryPicker) throw new Error('このブラウザはフォルダの選択に対応していません');
  return window.showDirectoryPicker({ id, mode });
}

/** 写真を選ぶ。ファイル参照を返すので、次回起動時にも開き直せる */
export async function pickImageFiles(): Promise<FileSystemFileHandle[]> {
  if (!window.showOpenFilePicker) throw new Error('このブラウザはファイルの選択に対応していません');
  return window.showOpenFilePicker({
    id: 'photos',
    multiple: true,
    types: [{ description: '画像・RAW', accept: { 'image/*': SUPPORTED_EXTENSIONS.map((e) => `.${e}`) } }],
  });
}

/** skipped を渡すと、対応していない HEIC の数を数える */
export async function listImages(dir: FileSystemDirectoryHandle, recursive = false, prefix = '', skipped?: { heic: number }): Promise<FolderEntry[]> {
  const out: FolderEntry[] = [];
  for await (const entry of dir.values()) {
    if (entry.kind === 'file' && isImageName(entry.name)) {
      out.push({ name: entry.name, relPath: prefix + entry.name, handle: entry as FileSystemFileHandle });
    } else if (entry.kind === 'file' && skipped && isHeicName(entry.name)) {
      skipped.heic++;
    } else if (recursive && entry.kind === 'directory') {
      out.push(...(await listImages(entry as FileSystemDirectoryHandle, true, `${prefix}${entry.name}/`, skipped)));
    }
  }
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath, 'ja', { numeric: true }));
}

export async function resolvePath(dir: FileSystemDirectoryHandle, relPath: string): Promise<FileSystemFileHandle> {
  const parts = relPath.split('/');
  let cur = dir;
  for (const p of parts.slice(0, -1)) cur = await cur.getDirectoryHandle(p);
  return cur.getFileHandle(parts[parts.length - 1]);
}

// ファイル参照なしで開いた写真（<input type=file> など）は、その間だけメモリに持つ
const memoryFiles = new Map<string, File>();
export const rememberFile = (photoId: string, file: File) => memoryFiles.set(photoId, file);
export const forgetFiles = () => memoryFiles.clear();
export const forgetFile = (photoId: string) => memoryFiles.delete(photoId);

/** 写真の元ファイルを取り出す */
export async function getPhotoFile(photo: Photo, session: Session | undefined): Promise<File> {
  const mem = memoryFiles.get(photo.id);
  if (mem) return mem;
  if (photo.fileHandle) return photo.fileHandle.getFile();
  if (session?.dirHandle) return (await resolvePath(session.dirHandle, photo.relPath)).getFile();
  throw new Error('元画像が見つかりません（もう一度開いてください）');
}

export async function queryPermission(handle: FileSystemHandle, mode: FsPermissionMode): Promise<PermissionState> {
  try {
    return await handle.queryPermission({ mode });
  } catch {
    return 'denied';
  }
}

/** アクセス許可を確認し、必要なら求める（ボタン操作の中で呼ぶこと） */
export async function ensurePermission(handle: FileSystemHandle, mode: FsPermissionMode): Promise<boolean> {
  if ((await queryPermission(handle, mode)) === 'granted') return true;
  return (await handle.requestPermission({ mode })) === 'granted';
}

async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch {
    return false;
  }
}

/**
 * ファイルを書き込む。同じ名前があるときは collision に従う（連番を付ける／上書き／飛ばす）。
 * 書き込んだ名前を返す。飛ばした場合は null。
 */
export async function writeFile(
  dir: FileSystemDirectoryHandle,
  name: string,
  blob: Blob,
  collision: Collision,
  reserved: Set<string> = new Set(),
): Promise<string | null> {
  const candidate = await withNameLock(async () => {
    const dot = name.lastIndexOf('.');
    const base = dot < 0 ? name : name.slice(0, dot);
    const ext = dot < 0 ? '' : name.slice(dot);
    let c = name;
    // reserved：この書き出しで先に使った名前と、守る名前（元画像）。上書きの設定でもここには書かない
    const taken = async (n: string) => reserved.has(n.toLowerCase()) || (collision !== 'overwrite' && (await exists(dir, n)));
    if (await taken(c)) {
      if (collision === 'skip') return null;
      for (let n = 1; await taken(c); n++) c = `${base}-${n}${ext}`;
    }
    reserved.add(c.toLowerCase());
    return c;
  });
  if (candidate === null) return null;
  const fh = await dir.getFileHandle(candidate, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
  return candidate;
}

let nameLock: Promise<unknown> = Promise.resolve();
/** 名前の確認と予約を1件ずつ順に行う */
function withNameLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = nameLock.then(fn, fn);
  nameLock = run.catch(() => {});
  return run;
}

// フォルダへの参照は IndexedDB にそのまま保存でき、次回起動時に許可を取り直して使える
export const saveHandle = (key: string, h: FileSystemDirectoryHandle) => set(`handle:${key}`, h);
export const loadHandle = (key: string) => get<FileSystemDirectoryHandle>(`handle:${key}`);

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
