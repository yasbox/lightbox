// バックアップ：セッション・補正内容・プリセットを1つの JSON に保存し、読み込むと相対パスで照合して戻す
import { db } from '../db/db';
import { cloneEdit, normalizeEdit, sanitizeItems, type EditSettings } from '../model/edit';
import { DEFAULT_EXPORT_OPTIONS, type ExportOptions, type ExportPreset } from '../model/exportOptions';
import type { Flag, HistoryEntry, Photo } from '../model/types';
import { downloadBlob } from '../io/fs';
import { savePreset, updateEdits } from './editing';
import { flush, markDirty } from './library';
import { errMsg, getState, setState, toast } from './store';
import { scheduleThumbRender } from './thumbs';

interface BackupPhoto {
  relPath: string;
  /** 元画像のバイト数（同じ名前の別のフォルダに戻さないための照合用。古いバックアップにはない） */
  size?: number;
  edit: unknown;
  flag: Flag;
  rating: number;
}

interface Backup {
  app: 'photo-editor';
  kind: 'backup';
  version: 1;
  createdAt: string;
  sessions: { name: string; photos: BackupPhoto[] }[];
  presets: { name: string; group: string; items: string[]; edit: unknown }[];
  exportPresets: { name: string; options: unknown }[];
}

const HISTORY_LIMIT = 100;
const FLAGS: Flag[] = ['pick', 'reject', 'none'];

export async function exportBackup() {
  try {
    await flush();
    const sessions = await db.sessions.toArray();
    const out: Backup = {
      app: 'photo-editor',
      kind: 'backup',
      version: 1,
      createdAt: new Date().toISOString(),
      sessions: [],
      presets: (await db.presets.toArray()).map(({ name, group, items, edit }) => ({ name, group, items, edit })),
      exportPresets: (await db.exportPresets.toArray()).map(({ name, options }) => ({ name, options })),
    };
    for (const s of sessions) {
      const photos = await db.photos.where('sessionId').equals(s.id).toArray();
      out.sessions.push({
        name: s.name,
        photos: photos.map((p) => ({ relPath: p.relPath, size: p.size, edit: p.edit, flag: p.flag, rating: p.rating })),
      });
    }
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    downloadBlob(new Blob([JSON.stringify(out)], { type: 'application/json' }), `photo-editor-backup-${stamp}.json`);
    toast('バックアップを書き出しました');
  } catch (e) {
    toast(`バックアップを書き出せませんでした: ${errMsg(e)}`, 'error');
  }
}

/** 開いていないセッションの写真：記録を直接書き換え、履歴にも1件足す（開いたときに履歴と補正内容が食い違わないように） */
async function restoreClosedPhoto(p: Photo, edit: EditSettings, flag: Flag, rating: number) {
  await db.photos.update(p.id, { edit, flag, rating });
  const h = await db.history.get(p.id);
  if (!h) return;
  const entry: HistoryEntry = { id: crypto.randomUUID(), label: 'バックアップを読み込み', edit: cloneEdit(edit), at: Date.now() };
  let entries = [...h.entries.slice(0, h.index + 1), entry];
  if (entries.length > HISTORY_LIMIT) entries = entries.slice(entries.length - HISTORY_LIMIT);
  await db.history.put({ ...h, entries, index: entries.length - 1 });
}

export async function importBackup(file: File) {
  try {
    const data = JSON.parse(await file.text()) as Partial<Backup>;
    if (data?.app !== 'photo-editor' || data.kind !== 'backup') throw new Error('このアプリのバックアップではありません');
    // 保存待ちの変更を先に書いておく（読み込み中に裏で記録された大きさ・撮影情報を古い値で上書きしないため）
    await flush();
    let restored = 0;
    const sessions = await db.sessions.toArray();
    const open = new Map<string, { edit: EditSettings; flag: Flag; rating: number }>();
    for (const bs of Array.isArray(data.sessions) ? data.sessions : []) {
      for (const ls of sessions.filter((s) => s.name === bs.name)) {
        const photos = await db.photos.where('sessionId').equals(ls.id).toArray();
        const byPath = new Map(photos.map((p) => [p.relPath, p]));
        for (const bp of Array.isArray(bs.photos) ? bs.photos : []) {
          const p = byPath.get(bp.relPath);
          if (!p) continue;
          // 大きさを記録してあるバックアップでは、大きさも同じ写真にだけ戻す（同じ名前の別のフォルダに戻さないように）
          if (typeof bp.size === 'number' && p.size && bp.size !== p.size) continue;
          const edit = normalizeEdit(bp.edit);
          const flag = FLAGS.includes(bp.flag) ? bp.flag : 'none';
          const rating = Number.isInteger(bp.rating) ? Math.min(5, Math.max(0, bp.rating)) : 0;
          if (getState().photos[p.id]) open.set(p.id, { edit, flag, rating });
          else await restoreClosedPhoto(p, edit, flag, rating);
          restored++;
        }
      }
    }
    if (open.size) {
      // 開いているセッションの写真は、取り消しできる1つの操作として戻す
      const ids = [...open.keys()];
      updateEdits(ids, (_e, id) => cloneEdit(open.get(id)!.edit), 'バックアップを読み込み');
      setState((s) => {
        const photos = { ...s.photos };
        for (const [id, v] of open) if (photos[id]) photos[id] = { ...photos[id], flag: v.flag, rating: v.rating };
        return { photos };
      });
      markDirty(ids);
      ids.forEach((id) => scheduleThumbRender(id));
    }

    const existing = new Set(getState().presets.map((p) => `${p.group}/${p.name}`));
    let presets = 0;
    for (const p of Array.isArray(data.presets) ? data.presets : []) {
      if (typeof p?.name !== 'string' || existing.has(`${p.group}/${p.name}`)) continue;
      await savePreset({
        id: crypto.randomUUID(),
        name: p.name,
        group: typeof p.group === 'string' ? p.group : 'ユーザー',
        items: sanitizeItems(p.items),
        edit: normalizeEdit(p.edit),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      presets++;
    }

    // 書き出しプリセット（同じ名前があるものは飛ばす）
    const exportNames = new Set(getState().exportPresets.map((p) => p.name));
    const added: ExportPreset[] = [];
    for (const p of Array.isArray(data.exportPresets) ? data.exportPresets : []) {
      if (typeof p?.name !== 'string' || exportNames.has(p.name) || !p.options || typeof p.options !== 'object') continue;
      const preset: ExportPreset = { id: crypto.randomUUID(), name: p.name, options: { ...DEFAULT_EXPORT_OPTIONS, ...(p.options as Partial<ExportOptions>) } };
      await db.exportPresets.put(preset);
      added.push(preset);
      exportNames.add(p.name);
    }
    if (added.length) setState((s) => ({ exportPresets: [...s.exportPresets, ...added] }));

    toast(
      `バックアップを読み込みました（補正 ${restored}枚、プリセット ${presets}件${added.length ? `、書き出しプリセット ${added.length}件` : ''}）。まだ開いていないフォルダは、開いた後にもう一度読み込んでください`,
    );
  } catch (e) {
    toast(`バックアップを読み込めませんでした: ${errMsg(e)}`, 'error');
  }
}
