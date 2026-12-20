// 写真の読み込み・セッション・保存
import { db, getSetting, putSetting, requestPersistence, withQuotaRetry } from '../db/db';
import { cloneEdit, defaultEdit, editHash, isEdited, normalizeEdit, reconcileCrop } from '../model/edit';
import { samplePresets } from '../model/presets';
import type { HistoryRecord, Photo, Session } from '../model/types';
import { HEIC_MESSAGE, isHeicName, isImageName, isRawName, makeThumbnail, readExif } from '../io/decode';
import {
  ensurePermission,
  forgetFile,
  getPhotoFile,
  listImages,
  resolvePath,
  queryPermission,
  rememberFile,
} from '../io/fs';
import { errMsg, getState, setState, toast, visibleIds, type AppState } from './store';
import { scheduleThumbRender, thumbUrlFor } from './thumbs';

const MAX_PHOTOS = 500;

// ---- 保存（変更を少しためてからまとめて書く） ----
const dirtyPhotos = new Set<string>();
const dirtyHistory = new Set<string>();
let flushTimer = 0;

export function markDirty(ids: Iterable<string>, history = false) {
  for (const id of ids) {
    dirtyPhotos.add(id);
    if (history) dirtyHistory.add(id);
  }
  if (!flushTimer) flushTimer = window.setTimeout(flush, 400);
}

export async function flush() {
  flushTimer = 0;
  const s = getState();
  const photos = [...dirtyPhotos].map((id) => s.photos[id]).filter(Boolean);
  const hist = [...dirtyHistory].map((id) => s.history[id]).filter(Boolean);
  dirtyPhotos.clear();
  dirtyHistory.clear();
  if (!photos.length && !hist.length) return;
  try {
    const keep = new Set(s.order);
    await withQuotaRetry(
      () =>
        db.transaction('rw', db.photos, db.history, async () => {
          if (photos.length) await db.photos.bulkPut(photos);
          if (hist.length) await db.history.bulkPut(hist);
        }),
      keep,
    );
  } catch (e) {
    // 失敗した分は次の保存でもう一度書く（印を消したままにすると、次に補正するまで保存されない）
    markDirty(photos.map((p) => p.id));
    markDirty(hist.map((h) => h.photoId), true);
    toast(`保存に失敗しました: ${errMsg(e)}`, 'error');
  }
}

window.addEventListener('beforeunload', () => {
  if (dirtyPhotos.size || dirtyHistory.size) void flush();
});

// ---- 起動 ----
export async function init() {
  await requestPersistence();
  let presets = await db.presets.toArray();
  if (!presets.length && !(await getSetting('presetsSeeded', false))) {
    presets = samplePresets();
    await db.presets.bulkPut(presets);
    await putSetting('presetsSeeded', true);
  }
  // 初期の版の見本「白黒」（彩度 −100）は、白黒の切り替えを使う形に置き換える（変更していない場合だけ）
  const oldMono = presets.find(
    (p) => p.group === '基本' && p.name === '白黒' && p.items.join() === 'saturation,contrast' && p.edit.color?.saturation === -100 && p.edit.light?.contrast === 15,
  );
  if (oldMono) {
    const sample = samplePresets().find((p) => p.name === '白黒')!;
    const next = { ...oldMono, items: sample.items, edit: sample.edit, updatedAt: Date.now() };
    await db.presets.put(next);
    presets = presets.map((p) => (p.id === oldMono.id ? next : p));
  }
  const exportPresets = await db.exportPresets.toArray();
  const sessions = (await db.sessions.toArray()).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  const ui = await getSetting<Partial<AppState>>('ui', {});
  setState({
    presets: presets.map((p) => ({ ...p, edit: normalizeEdit(p.edit) })),
    exportPresets,
    sessions,
    customAspects: await getSetting<string[]>('customAspects', []),
    lastExportOptions: await getSetting('lastExportOptions', null),
    gridSize: ui.gridSize ?? 180,
    filmstripSize: ui.filmstripSize ?? 80,
    leftOpen: ui.leftOpen ?? true,
    filmstripOpen: ui.filmstripOpen ?? true,
    sort: ui.sort ?? 'order',
    cropGuide: ui.cropGuide ?? 'thirds',
    cropGuideAlways: ui.cropGuideAlways ?? false,
    ready: true,
  });
  if (sessions[0]) await loadSession(sessions[0].id);
}

/** 画面の好み（パネルの開閉など）を保存する */
export function saveUiPrefs() {
  const s = getState();
  void putSetting('ui', {
    gridSize: s.gridSize,
    filmstripSize: s.filmstripSize,
    leftOpen: s.leftOpen,
    filmstripOpen: s.filmstripOpen,
    sort: s.sort,
    cropGuide: s.cropGuide,
    cropGuideAlways: s.cropGuideAlways,
  });
}

// ---- セッション ----
function revokeThumbs() {
  for (const url of Object.values(getState().thumbs)) URL.revokeObjectURL(url);
}

export async function loadSession(id: string) {
  await flush();
  const session = await db.sessions.get(id);
  if (!session) return;
  const photos = await db.photos.where('sessionId').equals(id).toArray();
  const history = await db.history.where('sessionId').equals(id).toArray();
  const map: Record<string, Photo> = {};
  for (const p of photos) map[p.id] = { ...p, edit: normalizeEdit(p.edit) };
  const order = photos.sort((a, b) => a.order - b.order).map((p) => p.id);
  const hmap: Record<string, HistoryRecord> = {};
  // 前の版で保存した履歴にない項目は既定値で補う
  for (const h of history) hmap[h.photoId] = { ...h, entries: h.entries.map((e) => ({ ...e, edit: normalizeEdit(e.edit) })) };

  revokeThumbs();
  session.lastOpenedAt = Date.now();
  await db.sessions.put(session);
  setState((s) => ({
    sessionId: id,
    sessions: [session, ...s.sessions.filter((x) => x.id !== id)],
    photos: map,
    order,
    history: hmap,
    thumbs: {},
    missing: {},
    broken: {},
    selection: order.length ? [order[0]] : [],
    activeId: order[0] ?? null,
    anchorId: order[0] ?? null,
    previousId: null,
    zoom: 'fit',
    view: getState().view === 'crop' || getState().view === 'redact' ? 'edit' : getState().view,
  }));

  // 保存済みのサムネイルを表示する
  const thumbs = await db.thumbnails.where('photoId').anyOf(order).toArray();
  const urls: Record<string, string> = {};
  for (const t of thumbs) {
    const p = map[t.photoId];
    if (p) urls[t.photoId] = thumbUrlFor(t, p.edit);
  }
  setState({ thumbs: urls });
  for (const t of thumbs) {
    const p = map[t.photoId];
    if (p && isEdited(p.edit) && (!t.rendered || t.renderedHash !== editHash(p.edit))) scheduleThumbRender(p.id);
  }

  // フォルダへのアクセス許可を確認する（再起動直後は「許可」ボタンが必要）
  const handle = session.dirHandle ?? photos.find((p) => p.fileHandle)?.fileHandle;
  if (!handle) {
    setState({ permission: 'none' });
  } else {
    const st = await queryPermission(handle, 'read');
    setState({ permission: st === 'granted' ? 'granted' : 'prompt', restoredSessionName: session.name });
    if (st === 'granted') void ensureThumbnails();
  }
}

/** 「このフォルダへのアクセスを許可」ボタン */
export async function requestAccess() {
  const s = getState();
  const session = s.sessions.find((x) => x.id === s.sessionId);
  if (!session) return;
  try {
    let ok = true;
    if (session.dirHandle) ok = await ensurePermission(session.dirHandle, 'read');
    else {
      for (const id of s.order) {
        const h = s.photos[id].fileHandle;
        if (h && !(await ensurePermission(h, 'read'))) ok = false;
      }
    }
    setState({ permission: ok ? 'granted' : 'prompt' });
    if (ok) void ensureThumbnails();
    else toast('アクセスが許可されませんでした', 'error');
  } catch (e) {
    toast(`アクセスを許可できませんでした: ${errMsg(e)}`, 'error');
  }
}

function newPhoto(sessionId: string, name: string, relPath: string, file: File | undefined, order: number): Photo {
  return {
    id: crypto.randomUUID(),
    sessionId,
    relPath,
    name,
    size: file?.size ?? 0,
    lastModified: file?.lastModified ?? 0,
    width: 0,
    height: 0,
    flag: 'none',
    rating: 0,
    edit: defaultEdit(),
    order,
  };
}

async function activate(session: Session, photos: Photo[]) {
  session.photoCount = photos.length;
  await db.sessions.put(session);
  await db.photos.bulkPut(photos);
  await loadSession(session.id);
  setState({ permission: 'granted' });
  void ensureThumbnails();
}

/** フォルダを開く。同じフォルダを開き直した場合は、相対パスとサイズで照合して前回の補正を復元する */
export async function openFolder(dir: FileSystemDirectoryHandle, recursive = false) {
  setState((s) => ({ loadingCount: s.loadingCount + 1 }));
  try {
    let session: Session | undefined;
    for (const s of await db.sessions.toArray()) {
      if (s.dirHandle && (await s.dirHandle.isSameEntry(dir))) {
        session = s;
        break;
      }
    }
    const now = Date.now();
    session ??= { id: crypto.randomUUID(), name: dir.name, dirHandle: dir, createdAt: now, lastOpenedAt: now };
    session.dirHandle = dir;
    session.recursive = recursive;
    // 一覧から外した写真は読み込まない
    const excluded = new Set(session.excludedPaths ?? []);
    const skipped = { heic: 0 };
    const entries = (await listImages(dir, recursive, '', skipped)).filter((e) => !excluded.has(e.relPath)).slice(0, MAX_PHOTOS);
    const parkedId = parkedSessionId(session.id);
    const existing = await db.photos.where('sessionId').anyOf([session.id, parkedId]).toArray();
    const byPath = new Map(existing.map((p) => [p.relPath, p]));
    const photos: Photo[] = [];
    let restored = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const file = await e.handle.getFile().catch(() => undefined);
      const old = byPath.get(e.relPath);
      if (old && (!file || old.size === file.size)) {
        const edit = normalizeEdit(old.edit);
        photos.push({ ...old, sessionId: session.id, edit, order: i, lastModified: file?.lastModified ?? old.lastModified });
        if (old.sessionId !== session.id) await db.history.update(old.id, { sessionId: session.id });
        if (isEdited(edit)) restored++;
        byPath.delete(e.relPath);
      } else {
        photos.push(newPhoto(session.id, e.name, e.relPath, file, i));
      }
    }
    // 一覧にない写真：ファイルが本当に消えていれば記録から外す。
    // サブフォルダを含めずに開き直した・上限を超えたなどでファイルが残っている場合は、補正を消さずに取っておく
    const listed = new Set(entries.map((e) => e.relPath));
    const gone: string[] = [];
    for (const p of byPath.values()) {
      // 同じ場所に別のファイルが置かれた（大きさが違う）記録は消す
      const stillThere = !listed.has(p.relPath) && await resolvePath(dir, p.relPath).then(
        () => true,
        (e) => (e as DOMException)?.name !== 'NotFoundError' && (e as DOMException)?.name !== 'TypeError',
      );
      if (!stillThere) gone.push(p.id);
      else if (p.sessionId !== parkedId) {
        await db.photos.update(p.id, { sessionId: parkedId });
        await db.history.update(p.id, { sessionId: parkedId });
      }
    }
    if (gone.length) {
      await db.photos.bulkDelete(gone);
      await db.thumbnails.bulkDelete(gone);
      await db.history.bulkDelete(gone);
    }
    await activate(session, photos);
    toast(
      `フォルダ「${dir.name}」：${photos.length}枚${restored ? `（${restored}枚の補正を復元）` : ''}` +
        (entries.length >= MAX_PHOTOS ? `。上限の${MAX_PHOTOS}枚までを読み込みました` : '') +
        heicNote(skipped.heic),
    );
  } catch (e) {
    toast(`フォルダを開けませんでした: ${errMsg(e)}`, 'error');
  } finally {
    setState((s) => ({ loadingCount: s.loadingCount - 1 }));
  }
}

/** フォルダの一覧に入らなかった写真の記録を取っておく場所（セッションには表示しない） */
function parkedSessionId(sessionId: string) {
  return `${sessionId}:parked`;
}

/** HEIC を読み込まなかったときに添える一文 */
function heicNote(n: number): string {
  return n ? `（HEIC ${n}件は対応していないため読み込みませんでした）` : '';
}

function sessionNameFor(names: string[]): string {
  const d = new Date();
  const t = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return names.length === 1 ? names[0] : `写真 ${names.length}枚（${t}）`;
}

/** ファイル参照で開く（次回起動時も開き直せる） */
export async function openFileHandles(handles: FileSystemFileHandle[]) {
  const imgs = handles.filter((h) => isImageName(h.name)).slice(0, MAX_PHOTOS);
  const heic = handles.filter((h) => isHeicName(h.name)).length;
  if (!imgs.length) return toast(heic ? HEIC_MESSAGE : '画像ファイルが含まれていません', 'error');
  const now = Date.now();
  const session: Session = { id: crypto.randomUUID(), name: sessionNameFor(imgs.map((h) => h.name)), createdAt: now, lastOpenedAt: now };
  const photos: Photo[] = [];
  for (let i = 0; i < imgs.length; i++) {
    const file = await imgs[i].getFile().catch(() => undefined);
    photos.push({ ...newPhoto(session.id, imgs[i].name, imgs[i].name, file, i), fileHandle: imgs[i] });
  }
  await activate(session, photos);
  toast(`${photos.length}枚を読み込みました${heicNote(heic)}`);
}

/** ファイルで開く（参照が取れない場合。次回起動時は開き直しが必要） */
export async function openFiles(files: File[]) {
  const imgs = files.filter((f) => isImageName(f.name)).slice(0, MAX_PHOTOS);
  const heic = files.filter((f) => isHeicName(f.name)).length;
  if (!imgs.length) return toast(heic ? HEIC_MESSAGE : '画像ファイルが含まれていません', 'error');
  const now = Date.now();
  const session: Session = { id: crypto.randomUUID(), name: sessionNameFor(imgs.map((f) => f.name)), createdAt: now, lastOpenedAt: now };
  const photos = imgs.map((f, i) => newPhoto(session.id, f.name, f.name, f, i));
  photos.forEach((p, i) => rememberFile(p.id, imgs[i]));
  await activate(session, photos);
  toast(`${photos.length}枚を読み込みました${heicNote(heic)}`);
}

/**
 * 写真を一覧から外す（元画像のファイルは消さない）。補正内容・履歴・サムネイル・バージョンも消す。
 * フォルダを開いたセッションでは外した写真の場所を覚えておき、フォルダを開き直しても読み込まない（restoreExcluded で戻せる）。
 */
export async function removePhotos(ids: string[]): Promise<number> {
  const s = getState();
  const targets = ids.filter((id) => s.photos[id]);
  if (!targets.length) return 0;
  await flush();
  await db.photos.bulkDelete(targets);
  await db.thumbnails.bulkDelete(targets);
  await db.history.bulkDelete(targets);
  await db.versions.where('photoId').anyOf(targets).delete();
  targets.forEach(forgetFile);

  const gone = new Set(targets);
  const session = s.sessions.find((x) => x.id === s.sessionId);
  const updatedSession = session && {
    ...session,
    photoCount: s.order.length - targets.length,
    excludedPaths: session.dirHandle ? [...new Set([...(session.excludedPaths ?? []), ...targets.map((id) => s.photos[id].relPath)])] : session.excludedPaths,
  };
  if (updatedSession) await db.sessions.put(updatedSession);

  // 主写真を外したら、表示の順で次（なければ前）の写真へ移る
  const vis = visibleIds(s);
  let nextActive = s.activeId && !gone.has(s.activeId) ? s.activeId : null;
  if (!nextActive && s.activeId) {
    const i = vis.indexOf(s.activeId);
    nextActive = vis.slice(i + 1).find((id) => !gone.has(id)) ?? vis.slice(0, Math.max(0, i)).reverse().find((id) => !gone.has(id)) ?? null;
  }
  setState((st) => {
    const without = <T,>(rec: Record<string, T>) => Object.fromEntries(Object.entries(rec).filter(([k]) => !gone.has(k)));
    for (const id of targets) if (st.thumbs[id]) URL.revokeObjectURL(st.thumbs[id]);
    const order = st.order.filter((id) => !gone.has(id));
    const selection = st.selection.filter((id) => !gone.has(id));
    const active = nextActive && order.includes(nextActive) ? nextActive : order[0] ?? null;
    return {
      photos: without(st.photos),
      history: without(st.history),
      thumbs: without(st.thumbs),
      missing: without(st.missing),
      broken: without(st.broken),
      order,
      selection: selection.length ? selection : active ? [active] : [],
      activeId: active,
      anchorId: active,
      previousId: st.previousId && gone.has(st.previousId) ? null : st.previousId,
      previewEdit: null,
      sessions: updatedSession ? st.sessions.map((x) => (x.id === updatedSession.id ? updatedSession : x)) : st.sessions,
      // 写真がなくなったらグリッドに戻る
      view: active ? st.view : 'grid',
    };
  });
  return targets.length;
}

/** フォルダを開き直す（増えた写真を読み込む）。外した写真を戻すときは restore を true にする */
export async function reopenFolder(sessionId: string, restore = false) {
  const session = await db.sessions.get(sessionId);
  if (!session?.dirHandle) return;
  try {
    if (!(await ensurePermission(session.dirHandle, 'read'))) throw new Error('フォルダへのアクセスが許可されませんでした');
    const recursive = session.recursive ?? (await db.photos.where('sessionId').equals(sessionId).toArray()).some((p) => p.relPath.includes('/'));
    if (restore) await db.sessions.update(sessionId, { excludedPaths: [] });
    await openFolder(session.dirHandle, recursive);
  } catch (e) {
    toast(`フォルダを開き直せませんでした: ${errMsg(e)}`, 'error');
  }
}

/** セッションを一覧から外す（補正内容も削除する。元画像は消さない） */
export async function removeSession(id: string) {
  const photos = await db.photos.where('sessionId').anyOf([id, parkedSessionId(id)]).primaryKeys();
  await db.photos.bulkDelete(photos);
  await db.thumbnails.bulkDelete(photos);
  await db.history.bulkDelete(photos);
  await db.versions.where('photoId').anyOf(photos).delete();
  await db.sessions.delete(id);
  const rest = getState().sessions.filter((s) => s.id !== id);
  setState({ sessions: rest });
  if (getState().sessionId === id) {
    revokeThumbs();
    setState({ sessionId: null, photos: {}, order: [], thumbs: {}, history: {}, selection: [], activeId: null });
    if (rest[0]) await loadSession(rest[0].id);
  }
}

export function sessionOf(): Session | undefined {
  const s = getState();
  return s.sessions.find((x) => x.id === s.sessionId);
}

/** 写真の元ファイル。見つからなければ「見つかりません」の印を付けて例外を投げる */
export async function photoFile(id: string): Promise<File> {
  const s = getState();
  const p = s.photos[id];
  if (!p) throw new Error('写真がありません');
  try {
    const f = await getPhotoFile(p, sessionOf());
    if (s.missing[id]) setState((st) => {
      const m = { ...st.missing };
      delete m[id];
      return { missing: m };
    });
    return f;
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name === 'NotFoundError') setState((st) => ({ missing: { ...st.missing, [id]: true } }));
    if (name === 'NotAllowedError') setState({ permission: 'prompt' });
    throw e;
  }
}

/**
 * 大きさが分かる前に縦横比や回転を写した写真の切り抜きを、分かった大きさに合わせる。
 * 操作として記録はせず、履歴の今の項目も同じに直す（取り消しで比率の合わない範囲に戻らないように）。
 */
export function reconcileCropAfterSize(id: string) {
  const s = getState();
  const p = s.photos[id];
  if (!p || !(p.width > 0 && p.height > 0)) return;
  const fixed = reconcileCrop(p.edit, p.width, p.height);
  if (!fixed) return;
  const h = s.history[id];
  setState({
    photos: { ...s.photos, [id]: { ...p, edit: fixed } },
    history: h ? { ...s.history, [id]: { ...h, entries: h.entries.map((e, i) => (i === h.index ? { ...e, edit: cloneEdit(fixed) } : e)) } } : s.history,
  });
  markDirty([id], true);
  scheduleThumbRender(id);
}

// ---- サムネイルと撮影情報（読み込み後に裏で順に作る） ----
let thumbRun = 0;

export async function ensureThumbnails() {
  const run = ++thumbRun;
  const sessionId = getState().sessionId;
  const have = new Set(await db.thumbnails.where('photoId').anyOf(getState().order).primaryKeys());
  // RAW で、カメラの色のデータが無い古いサムネイル（RAW を 8bit の画像として扱っていた版で作ったもの）も作り直す
  const rawIds = getState().order.filter((id) => have.has(id) && isRawName(getState().photos[id]?.name ?? ''));
  const oldRaw = new Set(rawIds.length ? (await db.thumbnails.bulkGet(rawIds)).filter((r) => r && !r.rawCam).map((r) => r!.photoId) : []);
  const todo = getState().order.filter((id) => !have.has(id) || oldRaw.has(id));
  if (!todo.length) return;
  const t0 = performance.now();
  let next = 0;
  const failed: { id: string; name: string; reason: string }[] = [];
  const workerLoop = async () => {
    while (next < todo.length) {
      if (run !== thumbRun || getState().sessionId !== sessionId) return;
      const id = todo[next++];
      try {
        const file = await photoFile(id);
        const [thumb, exif] = await Promise.all([makeThumbnail(file), readExif(file)]);
        if (getState().sessionId !== sessionId) return;
        const rec = { photoId: id, original: thumb.blob, rawCam: thumb.rawCam };
        await withQuotaRetry(() => db.thumbnails.put(rec), new Set(getState().order));
        const sizeWasUnknown = !(getState().photos[id]?.width > 0);
        setState((s) => {
          const p = s.photos[id];
          if (!p) return {};
          const photo = { ...p, width: thumb.width, height: thumb.height, exif: exif ?? p.exif, raw: thumb.raw ?? p.raw };
          return {
            photos: { ...s.photos, [id]: photo },
            thumbs: { ...s.thumbs, [id]: thumbUrlFor(rec, photo.edit) },
          };
        });
        markDirty([id]);
        if (sizeWasUnknown) reconcileCropAfterSize(id);
        const p = getState().photos[id];
        if (p && isEdited(p.edit)) scheduleThumbRender(id);
      } catch (e) {
        const name = (e as DOMException)?.name;
        if (name !== 'NotFoundError' && name !== 'NotAllowedError') {
          const reason = errMsg(e);
          failed.push({ id, name: getState().photos[id]?.name ?? '', reason });
          setState((s) => ({ broken: { ...s.broken, [id]: reason } }));
        }
      }
    }
  };
  await Promise.all([workerLoop(), workerLoop()]);
  // 未対応・壊れたファイルは飛ばし、まとめて知らせる
  if (failed.length && run === thumbRun) {
    const names = failed.slice(0, 3).map((f) => f.name).join('、');
    toast(`${failed.length}件を読み込めませんでした：${names}${failed.length > 3 ? ' ほか' : ''}（${failed[0].reason}）`, 'error');
  }
  if (run === thumbRun) console.info(`サムネイル ${todo.length}枚 ${((performance.now() - t0) / 1000).toFixed(1)}秒`);
}
