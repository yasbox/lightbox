// 補正の操作・履歴・コピー＆ペースト・同期・プリセット・選択
import { db, putSetting } from '../db/db';
import {
  ALL_ITEMS,
  applyItems,
  changedItems,
  cloneEdit,
  defaultEdit,
  DEFAULT_COPY_ITEMS,
  editsEqual,
  normalizeEdit,
  sanitizeItems,
  saveItemSelection,
  type EditSettings,
  type ItemId,
} from '../model/edit';
import { fitCrop, maxCenteredCrop, aspectRatioOf, orientedSize } from '../model/geometry';
import type { EditPreset } from '../model/presets';
import type { Flag, HistoryEntry, HistoryRecord, Version } from '../model/types';
import { markDirty } from './library';
import { getState, setState, toast, useVisibleIds, visibleIds } from './store';
import { scheduleThumbRender } from './thumbs';

const HISTORY_LIMIT = 100;

export function newTxn(): string {
  return crypto.randomUUID();
}

function baseHistory(photoId: string, edit: EditSettings): HistoryRecord {
  return {
    photoId,
    sessionId: getState().sessionId ?? '',
    entries: [{ id: crypto.randomUUID(), label: '読み込み', edit: cloneEdit(edit), at: Date.now() }],
    index: 0,
  };
}

export interface UpdateOptions {
  /** スライダー操作中の連続した変更は同じ txn でまとめて1件の履歴にする */
  txn?: string;
}

/**
 * 取り消し・やり直しの記録（このセッションで行った操作を新しい順に）。
 * 1つの操作が複数枚にまたがる場合（ペースト・同期）も1件として扱い、Ctrl+Z 一回でまとめて戻す。
 * 各写真の履歴の項目には、操作の識別子（groupId）を付けて対応させる。
 */
interface Op {
  id: string;
  label: string;
  photoIds: string[];
}
let undoStack: Op[] = [];
let redoStack: Op[] = [];
/** スライダー操作中（同じ txn）の操作。途中から変わり始めた写真も同じ操作に入れる */
let txnOp: { txn: string; op: Op } | null = null;

export function clearUndo() {
  undoStack = [];
  redoStack = [];
  txnOp = null;
}

/**
 * 写真の補正内容を変える。履歴に記録し、保存とサムネイル更新を予約する。
 */
export function updateEdits(
  ids: string[],
  fn: (e: EditSettings, id: string) => EditSettings,
  label: string,
  opts: UpdateOptions = {},
): number {
  const s = getState();
  // 同じ txn の操作がまだ取り消し記録の一番上にあれば、それに続けてまとめる
  const live = opts.txn && txnOp?.txn === opts.txn && undoStack.at(-1) === txnOp.op ? txnOp.op : null;
  const opId = live?.id ?? crypto.randomUUID();
  const photos = { ...s.photos };
  const history = { ...s.history };
  const changed: string[] = [];
  for (const id of ids) {
    const p = photos[id];
    if (!p) continue;
    const next = fn(cloneEdit(p.edit), id);
    if (editsEqual(next, p.edit)) continue;
    const h: HistoryRecord = history[id] ? { ...history[id], entries: [...history[id].entries] } : baseHistory(id, p.edit);
    const last = h.entries[h.index];
    if (live && last?.txn === opts.txn && last.groupId === live.id && h.index === h.entries.length - 1) {
      // スライダーを動かしている間の変更は、直前の項目を書き換えて1件にまとめる
      h.entries[h.index] = { ...last, edit: cloneEdit(next), at: Date.now() };
    } else {
      h.entries = h.entries.slice(0, h.index + 1);
      const entry: HistoryEntry = { id: crypto.randomUUID(), label, edit: cloneEdit(next), at: Date.now(), groupId: opId, txn: opts.txn };
      h.entries.push(entry);
      if (h.entries.length > HISTORY_LIMIT) h.entries = h.entries.slice(h.entries.length - HISTORY_LIMIT);
      h.index = h.entries.length - 1;
    }
    history[id] = h;
    photos[id] = { ...p, edit: next, editedAt: Date.now() };
    changed.push(id);
  }
  if (!changed.length) return 0;
  setState({ photos, history });
  markDirty(changed, true);
  for (const id of changed) scheduleThumbRender(id);
  if (s.activeId && changed.includes(s.activeId)) lastEditedId = s.activeId;
  if (live) {
    for (const id of changed) if (!live.photoIds.includes(id)) live.photoIds.push(id);
  } else {
    const op: Op = { id: opId, label, photoIds: changed };
    undoStack.push(op);
    if (undoStack.length > 300) undoStack.shift();
    redoStack = [];
    txnOp = opts.txn ? { txn: opts.txn, op } : null;
  }
  return changed.length;
}

let lastEditedId: string | null = null;

/** 主写真の値を1つ変える。自動同期がオンなら、選択中の他の写真にも同じ値を入れる */
export function editActive(fn: (e: EditSettings) => void, label: string, item: ItemId | ItemId[] | null, txn?: string) {
  const s = getState();
  const id = s.activeId;
  if (!id) return;
  const src = (() => {
    const e = cloneEdit(s.photos[id].edit);
    fn(e);
    return e;
  })();
  const items = item === null ? [] : Array.isArray(item) ? item : [item];
  const targets = s.autoSync && items.length ? s.selection : [id];
  updateEdits(
    targets.includes(id) ? targets : [id, ...targets],
    (e, pid) => (pid === id ? src : applyItems(src, e, items, sizeOf(pid))),
    label,
    { txn },
  );
}

function sizeOf(id: string) {
  const p = getState().photos[id];
  return { w: p?.width ?? 0, h: p?.height ?? 0 };
}

// ---- 取り消し・やり直し ----
/** 写真ごとの履歴を1つ動かす。動かせた写真の ID を返す */
function step(ids: string[], delta: -1 | 1, opId?: string): string[] {
  const s = getState();
  const photos = { ...s.photos };
  const history = { ...s.history };
  const moved: string[] = [];
  for (const pid of ids) {
    const hh = history[pid];
    if (!hh) continue;
    const target = hh.index + delta;
    if (target < 0 || target >= hh.entries.length) continue;
    // 取り消すなら今の項目、やり直すなら次の項目が、この操作のものか確かめる（履歴を直接たどった後のずれ対策）
    const e = delta < 0 ? hh.entries[hh.index] : hh.entries[target];
    if (opId && e.groupId !== opId) continue;
    history[pid] = { ...hh, index: target };
    photos[pid] = { ...photos[pid], edit: cloneEdit(hh.entries[target].edit), editedAt: Date.now() };
    scheduleThumbRender(pid);
    moved.push(pid);
  }
  if (moved.length) {
    setState({ photos, history });
    markDirty(moved, true);
  }
  return moved;
}

export function undo() {
  const op = undoStack.pop();
  if (op) {
    const moved = step(op.photoIds, -1, op.id);
    redoStack.push(op);
    if (moved.length) toast(`取り消し: ${op.label}${moved.length > 1 ? `（${moved.length}枚）` : ''}`);
    else undo();
    return;
  }
  // 再起動後などで記録がないときは、今の写真の履歴を1つ戻す
  const id = getState().activeId;
  if (id && step([id], -1).length) toast('取り消しました');
}

export function redo() {
  const op = redoStack.pop();
  if (op) {
    const moved = step(op.photoIds, 1, op.id);
    undoStack.push(op);
    if (moved.length) toast(`やり直し: ${op.label}${moved.length > 1 ? `（${moved.length}枚）` : ''}`);
    else redo();
    return;
  }
  const id = getState().activeId;
  if (id && step([id], 1).length) toast('やり直しました');
}

/** バージョンパネルで履歴の時点へ戻る */
export function jumpToHistory(index: number) {
  const s = getState();
  const id = s.activeId;
  if (!id) return;
  const h = s.history[id];
  if (!h || index < 0 || index >= h.entries.length) return;
  setState({
    history: { ...s.history, [id]: { ...h, index } },
    photos: { ...s.photos, [id]: { ...s.photos[id], edit: cloneEdit(h.entries[index].edit), editedAt: Date.now() } },
  });
  markDirty([id], true);
  scheduleThumbRender(id);
}

// ---- リセット・回転・反転 ----
export function resetEdits(ids = getState().selection) {
  const n = updateEdits(ids, () => defaultEdit(), '編集をリセット');
  if (n) toast(`${n}枚の編集をリセットしました`);
}

export function rotate(dir: 1 | -1, ids = targetIds()) {
  updateEdits(
    ids,
    (e, id) => {
      const g = e.geometry;
      // 反転している写真を見た目で時計回りに回すのは、元画像では反時計回りに回すことにあたる
      const d = g.flipH !== g.flipV ? -dir : dir;
      g.rotate90 = ((((g.rotate90 + d) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
      // 90度回すと縦横が入れ替わるので、切り抜き範囲も回す
      const c = g.crop;
      g.crop = dir === 1 ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w };
      const { w, h } = sizeOf(id);
      if (w && h) {
        const [w1, h1] = orientedSize(w, h, g.rotate90);
        g.crop = fitCrop(g.crop, w1, h1, g.angle);
      }
      return e;
    },
    dir === 1 ? '右へ90度回転' : '左へ90度回転',
  );
}

export function flip(axis: 'h' | 'v', ids = targetIds()) {
  updateEdits(
    ids,
    (e) => {
      const g = e.geometry;
      if (axis === 'h') {
        g.flipH = !g.flipH;
        g.crop = { ...g.crop, x: 1 - g.crop.x - g.crop.w };
        g.angle = -g.angle;
      } else {
        g.flipV = !g.flipV;
        g.crop = { ...g.crop, y: 1 - g.crop.y - g.crop.h };
        g.angle = -g.angle;
      }
      return e;
    },
    axis === 'h' ? '左右反転' : '上下反転',
  );
}

/** 切り抜きをやり直す（範囲を比率に合わせた最大にする） */
export function resetCropFor(e: EditSettings, w: number, h: number): EditSettings {
  const g = e.geometry;
  const [w1, h1] = orientedSize(w, h, g.rotate90);
  g.crop = maxCenteredCrop(w1, h1, g.angle, aspectRatioOf(g.aspect, w1, h1));
  return e;
}

// ---- 選択 ----
/** 編集表示では主写真、グリッドでは選択中の写真 */
export function targetIds(): string[] {
  const s = getState();
  // モザイクは写真ごとのものなので、自動同期中でも表示中の写真だけ
  if (s.view === 'redact') return s.activeId ? [s.activeId] : [];
  if (s.view === 'edit' || s.view === 'crop' || s.view === 'detail') return s.autoSync ? s.selection : s.activeId ? [s.activeId] : [];
  return s.selection;
}

export function setActive(id: string, mode: 'single' | 'toggle' | 'range' = 'single') {
  const s = getState();
  const vis = visibleIds(s);
  if (mode === 'toggle') {
    const sel = s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id];
    const active = sel.includes(id) ? id : sel[sel.length - 1] ?? null;
    setState({ selection: sel, activeId: active, anchorId: id });
  } else if (mode === 'range' && s.anchorId) {
    const a = vis.indexOf(s.anchorId);
    const b = vis.indexOf(id);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setState({ selection: vis.slice(lo, hi + 1), activeId: id });
    }
  } else {
    setState({ selection: [id], activeId: id, anchorId: id });
  }
  const after = getState();
  if (after.activeId !== s.activeId) {
    setState({
      // 別のフォルダに切り替えた後は、前のフォルダで補正した写真を「前の写真」にしない
      previousId: lastEditedId && lastEditedId !== after.activeId && after.photos[lastEditedId] ? lastEditedId : s.activeId,
      zoom: 'fit',
      previewEdit: null,
      wbPicker: false,
      straighten: false,
    });
  }
}

export function goRelative(delta: number) {
  const s = getState();
  const vis = visibleIds(s);
  const i = s.activeId ? vis.indexOf(s.activeId) : -1;
  const next = vis[Math.max(0, Math.min(vis.length - 1, i + delta))];
  if (next && next !== s.activeId) setActive(next);
}

export function selectAll() {
  const vis = visibleIds(getState());
  setState((s) => ({ selection: vis, activeId: s.activeId && vis.includes(s.activeId) ? s.activeId : vis[0] ?? null }));
}

export function selectNone() {
  setState((s) => ({ selection: s.activeId ? [s.activeId] : [] }));
}

export { useVisibleIds };

// ---- フラグ・星 ----
export function setFlag(flag: Flag, ids = targetIds()) {
  const s = getState();
  const photos = { ...s.photos };
  for (const id of ids) if (photos[id]) photos[id] = { ...photos[id], flag };
  setState({ photos });
  markDirty(ids);
}

export function setRating(rating: number, ids = targetIds()) {
  const s = getState();
  const photos = { ...s.photos };
  for (const id of ids) if (photos[id]) photos[id] = { ...photos[id], rating };
  setState({ photos });
  markDirty(ids);
}

// ---- コピー＆ペースト・同期 ----
export function copySettings(items: ItemId[] = DEFAULT_COPY_ITEMS) {
  const s = getState();
  if (!s.activeId) return;
  setState({ clipboard: { edit: cloneEdit(s.photos[s.activeId].edit), items } });
  void putSetting('lastCopyItems', saveItemSelection(items));
  toast('補正の設定をコピーしました');
}

export function pasteSettings(ids = targetIdsForPaste()) {
  const clip = getState().clipboard;
  if (!clip) return toast('コピーした設定がありません', 'error');
  const n = updateEdits(ids, (e, id) => applyItems(clip.edit, e, clip.items, sizeOf(id)), '設定をペースト');
  if (n) toast(`${n}枚に設定をペーストしました`);
}

function targetIdsForPaste(): string[] {
  const s = getState();
  return s.selection.length ? s.selection : s.activeId ? [s.activeId] : [];
}

export function pastePrevious() {
  const s = getState();
  const prev = s.previousId && s.photos[s.previousId];
  if (!prev || !s.activeId) return toast('前の写真がありません', 'error');
  const n = updateEdits(
    targetIdsForPaste(),
    (e, id) => applyItems(prev.edit, e, ALL_ITEMS.filter((i) => i !== 'cropRect' && i !== 'angle'), sizeOf(id)),
    '前の写真の設定をペースト',
  );
  if (n) toast(`「${prev.name}」の設定をペーストしました`);
}

/** 主写真の設定を、選択中の他の写真へ反映する */
export function syncSettings(items: ItemId[]) {
  const s = getState();
  const src = s.activeId && s.photos[s.activeId];
  if (!src) return;
  const others = s.selection.filter((id) => id !== s.activeId);
  const n = updateEdits(others, (e, id) => applyItems(src.edit, e, items, sizeOf(id)), '設定を同期');
  void putSetting('lastSyncItems', saveItemSelection(items));
  toast(`${n}枚に同期しました`);
}

// ---- プリセット ----
export function applyPreset(preset: EditPreset, ids = targetIdsForPaste()) {
  const n = updateEdits(ids, (e, id) => applyItems(preset.edit, e, preset.items, sizeOf(id)), `プリセット「${preset.name}」`);
  if (n > 1) toast(`${n}枚にプリセット「${preset.name}」を適用しました`);
}

export async function savePreset(p: EditPreset) {
  await db.presets.put(p);
  setState((s) => ({ presets: [...s.presets.filter((x) => x.id !== p.id), p] }));
}

export async function createPreset(name: string, group: string, items: ItemId[]) {
  const s = getState();
  const src = s.activeId && s.photos[s.activeId];
  if (!src) return;
  const now = Date.now();
  await savePreset({ id: crypto.randomUUID(), name, group: group || 'ユーザー', items, edit: cloneEdit(src.edit), createdAt: now, updatedAt: now });
  toast(`プリセット「${name}」を作成しました`);
}

/** 今の写真の設定でプリセットを上書きする */
export async function updatePresetFromActive(id: string, items?: ItemId[]) {
  const s = getState();
  const src = s.activeId && s.photos[s.activeId];
  const p = s.presets.find((x) => x.id === id);
  if (!src || !p) return;
  await savePreset({ ...p, items: items ?? p.items, edit: cloneEdit(src.edit), updatedAt: Date.now() });
  toast(`プリセット「${p.name}」を更新しました`);
}

export async function deletePreset(id: string) {
  await db.presets.delete(id);
  setState((s) => ({ presets: s.presets.filter((x) => x.id !== id) }));
}

export function exportPresetsJson(): string {
  const presets = getState().presets.map(({ name, group, items, edit }) => ({ name, group, items, edit }));
  return JSON.stringify({ app: 'photo-editor', kind: 'presets', version: 1, presets }, null, 2);
}

export async function importPresetsJson(text: string) {
  const data = JSON.parse(text);
  const list: Partial<EditPreset>[] = Array.isArray(data) ? data : data?.presets;
  if (!Array.isArray(list)) throw new Error('プリセットのファイルではありません');
  const now = Date.now();
  let n = 0;
  for (const raw of list) {
    if (!raw?.name) continue;
    const items = sanitizeItems(raw.items);
    await savePreset({
      id: crypto.randomUUID(),
      name: String(raw.name),
      group: String(raw.group ?? '読み込み'),
      items: items.length ? items : changedItems(normalizeEdit(raw.edit)),
      edit: normalizeEdit(raw.edit),
      createdAt: now,
      updatedAt: now,
    });
    n++;
  }
  toast(`${n}件のプリセットを読み込みました`);
}

// ---- 名前付きバージョン ----
export async function loadVersions(photoId: string): Promise<Version[]> {
  return (await db.versions.where('photoId').equals(photoId).toArray()).sort((a, b) => b.createdAt - a.createdAt);
}

export async function createVersion(name: string) {
  const s = getState();
  const id = s.activeId;
  if (!id) return;
  await db.versions.put({ id: crypto.randomUUID(), photoId: id, name, edit: cloneEdit(s.photos[id].edit), createdAt: Date.now() });
  toast(`バージョン「${name}」を作成しました`);
}

export function restoreVersion(v: Version) {
  setState({ previewEdit: null });
  updateEdits([v.photoId], () => normalizeEdit(v.edit), `バージョン「${v.name}」を復元`);
}

export async function deleteVersion(id: string) {
  await db.versions.delete(id);
}
