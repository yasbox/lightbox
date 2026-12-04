// 一括書き出しの実行
import { putSetting } from '../db/db';
import { cloneEdit, editHash, type EditSettings } from '../model/edit';
import { outputFileName } from '../model/fileName';
import { orientedSize, cropPixelSize } from '../model/geometry';
import { targetSize, type ExportOptions } from '../model/exportOptions';
import type { ExifSummary, Photo, Session } from '../model/types';
import { db } from '../db/db';
import { exportPhoto } from '../io/exporter';
import { downloadBlob, ensurePermission, getPhotoFile, writeFile } from '../io/fs';
import { markDirty, photoFile, sessionOf } from './library';
import { errMsg, getState, setState, toast, type ExportFailure } from './store';

interface Job {
  id: string;
  name: string;
  relPath: string;
  edit: EditSettings;
  exif?: ExifSummary;
  w: number;
  h: number;
  /** ファイル名の連番（失敗した分だけをやり直すときも最初の番号を使う） */
  seq: number;
  total: number;
  /** 書き出しを始めたときの写真とセッション（途中で別のフォルダに切り替えても元画像を読めるように） */
  photo: Photo;
  session: Session | undefined;
}

let cancelFlag = false;
let lastRun: {
  options: ExportOptions;
  dir: FileSystemDirectoryHandle | null;
  failedIds: string[];
  seq: Map<string, { seq: number; total: number }>;
} | null = null;

/** ZIP は 4GB を超えると壊れるので、その手前で止める */
const ZIP_LIMIT = 3.8 * 1024 ** 3;

export function cancelExport() {
  cancelFlag = true;
}

export function canRetry(): boolean {
  return !!lastRun?.failedIds.length;
}

export async function retryFailed() {
  if (!lastRun?.failedIds.length) return;
  await runExport(lastRun.failedIds, lastRun.options, lastRun.dir, '', lastRun.seq);
}

/**
 * 書き出し先のフォルダの中にある元画像の名前（小文字）。この名前には書き込まない。
 * 開いたフォルダそのもの・そのサブフォルダ・個別に開いた写真のあるフォルダのどれでも守る。
 */
async function originalsIn(dir: FileSystemDirectoryHandle, session: Session | undefined, photos: Photo[]): Promise<Set<string>> {
  const names = new Set<string>();
  const rel = session?.dirHandle ? await session.dirHandle.resolve(dir).catch(() => null) : null;
  if (rel) {
    const prefix = rel.length ? rel.join('/') + '/' : '';
    for (const p of photos) {
      if (p.relPath.startsWith(prefix) && !p.relPath.slice(prefix.length).includes('/')) names.add(p.relPath.slice(prefix.length).toLowerCase());
    }
  }
  for (const p of photos) {
    if (!p.fileHandle) continue;
    const r = await dir.resolve(p.fileHandle).catch(() => null);
    if (r && r.length === 1) names.add(r[0].toLowerCase());
  }
  return names;
}

/** 書き出し先を用意する（ボタン操作の中で呼ぶこと。アクセス許可を求めるため） */
export async function prepareDestination(o: ExportOptions, folder: FileSystemDirectoryHandle | null): Promise<{ dir: FileSystemDirectoryHandle | null; label: string } | null> {
  if (o.destination === 'zip') return { dir: null, label: 'ZIP でダウンロード' };
  if (o.destination === 'folder') {
    if (!folder) throw new Error('書き出し先のフォルダを選んでください');
    if (!(await ensurePermission(folder, 'readwrite'))) throw new Error('書き出し先への書き込みが許可されませんでした');
    return { dir: folder, label: `フォルダ「${folder.name}」` };
  }
  const session = sessionOf();
  if (!session?.dirHandle) throw new Error('元のフォルダがありません（個別に追加した写真では使えません）');
  if (!(await ensurePermission(session.dirHandle, 'readwrite'))) throw new Error('元のフォルダへの書き込みが許可されませんでした');
  const dir = await session.dirHandle.getDirectoryHandle(o.subfolderName || 'export', { create: true });
  return { dir, label: `「${session.name}/${dir.name}」` };
}

export async function runExport(
  ids: string[],
  o: ExportOptions,
  dir: FileSystemDirectoryHandle | null,
  label = '',
  seqOf?: Map<string, { seq: number; total: number }>,
) {
  const s = getState();
  if (s.exportProgress?.running) return toast('書き出し中です。終わってから実行してください', 'error');
  const session = sessionOf();
  // 書き出し開始時点の補正内容で書き出す
  const photos = ids.map((id) => s.photos[id]).filter(Boolean);
  const jobs: Job[] = photos.map((p, i) => ({
    id: p.id,
    name: p.name,
    relPath: p.relPath,
    edit: cloneEdit(p.edit),
    exif: p.exif,
    w: p.width,
    h: p.height,
    seq: seqOf?.get(p.id)?.seq ?? i + 1,
    total: seqOf?.get(p.id)?.total ?? photos.length,
    photo: p,
    session,
  }));
  if (!jobs.length) return;
  cancelFlag = false;
  const failures: ExportFailure[] = [];
  const zip: Record<string, Uint8Array> = {};
  const zipNames = new Set<string>();
  let zipBytes = 0;
  // ZIP のときは、ダウンロードできてから書き出し済みの印を付ける
  const exported: { id: string; hash: string }[] = [];
  // 書き出し先に元画像があれば、その名前には書かない（元画像は一切書き換えない）
  const protect = dir ? await originalsIn(dir, session, s.order.map((id) => s.photos[id])) : new Set<string>();
  const reserved = new Set<string>(protect);
  const destinationLabel = label || (dir ? `フォルダ「${dir.name}」` : 'ZIP でダウンロード');
  setState({
    exportProgress: {
      running: true,
      total: jobs.length,
      done: 0,
      ok: 0,
      skipped: 0,
      current: '',
      failures,
      startedAt: Date.now(),
      options: o,
      destinationLabel,
    },
    lastExportOptions: o,
  });
  void putSetting('lastExportOptions', o);

  const t0 = performance.now();
  let next = 0;
  let ok = 0;
  let skipped = 0;
  let done = 0;
  const update = (current: string) =>
    setState((st) => (st.exportProgress ? { exportProgress: { ...st.exportProgress, done, ok, skipped, current, failures: [...failures] } } : {}));

  let queue = jobs.map((_, i) => i);
  const worker = async () => {
    while (next < queue.length && !cancelFlag) {
      const index = queue[next++];
      const j = jobs[index];
      update(j.name);
      try {
        // 途中で別のフォルダに切り替えても、書き出しを始めたときの写真の元画像を読む
        const file = getState().sessionId === j.session?.id && getState().photos[j.id] ? await photoFile(j.id) : await getPhotoFile(j.photo, j.session);
        const res = await exportPhoto(file, j.edit, j.exif, undefined, o, getState().tuning);
        const t = res.timings;
        console.info(`書き出し ${j.name} ${res.width}×${res.height}: 展開 ${t.decode.toFixed(0)} / 縮小 ${t.resize.toFixed(0)} / 補正 ${t.render.toFixed(0)} / 圧縮 ${t.encode.toFixed(0)} ms`);
        const name = outputFileName(o, { name: j.name, takenAt: j.exif?.takenAt, seq: j.seq, total: j.total, w: res.width, h: res.height });
        if (dir) {
          const written = await writeFile(dir, name, res.blob, o.collision, reserved);
          if (written === null) skipped++;
          else ok++;
          if (written !== null) markExported(j.id, editHash(j.edit));
        } else {
          // 名前は待たずに決めて予約する（2並列で同じ名前にならないように）。Windows で展開しても重ならないよう大文字小文字は区別しない
          let n = name;
          for (let k = 1; zipNames.has(n.toLowerCase()); k++) n = name.replace(/(\.[^.]+)$/, `-${k}$1`);
          zipNames.add(n.toLowerCase());
          zipBytes += res.blob.size;
          if (zipBytes > ZIP_LIMIT) throw new Error('ZIP が 4GB を超えるため入れられません。書き出し先をフォルダにしてください');
          zip[n] = new Uint8Array(await res.blob.arrayBuffer());
          exported.push({ id: j.id, hash: editHash(j.edit) });
          ok++;
        }
        if (res.overLimit) toast(`「${j.name}」は画質を最低にしても上限サイズに収まりませんでした`, 'error');
      } catch (e) {
        failures.push({ photoId: j.id, name: j.name, error: errMsg(e) });
      } finally {
        done++;
        update('');
      }
    }
  };
  await Promise.all([worker(), worker()]);

  // メモリ不足で失敗したものは、並列数を1に下げてもう一度試す
  const memFailed = failures.filter((f) => /memory|allocation|メモリ|context lost/i.test(f.error));
  if (memFailed.length && !cancelFlag) {
    const retry = new Set(memFailed.map((f) => f.photoId));
    const rest = failures.filter((f) => !retry.has(f.photoId));
    failures.length = 0;
    failures.push(...rest);
    queue = jobs.map((j, i) => (retry.has(j.id) ? i : -1)).filter((i) => i >= 0);
    next = 0;
    done -= queue.length;
    await worker();
  }

  let zipError = '';
  try {
    if (!dir && Object.keys(zip).length && !cancelFlag) {
      const { zipSync } = await import('fflate');
      const data = zipSync(zip, { level: 0 });
      downloadBlob(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), `${(session?.name ?? 'export').replace(/[\\/:*?"<>|]/g, '_')}-書き出し.zip`);
      for (const x of exported) markExported(x.id, x.hash);
    }
  } catch (e) {
    zipError = errMsg(e);
  } finally {
    const sec = (performance.now() - t0) / 1000;
    const seq = new Map(jobs.map((j) => [j.id, { seq: j.seq, total: j.total }]));
    lastRun = { options: o, dir, failedIds: failures.map((f) => f.photoId), seq };
    // ZIP を保存できなかったときは、何も書き出していない
    const saved = dir || (!cancelFlag && !zipError) ? ok : 0;
    setState((st) => ({
      exportProgress: st.exportProgress
        ? { ...st.exportProgress, running: false, done, ok: saved, skipped, current: '', failures: [...failures], finishedAt: Date.now() }
        : null,
    }));
    const msg = zipError
      ? `ZIP を作れませんでした: ${zipError}`
      : cancelFlag
        ? dir
          ? `書き出しを中止しました（${ok}枚書き出し済み）`
          : '書き出しを中止しました（ZIP は保存していません）'
        : `${ok}枚を書き出しました${skipped ? `（${skipped}枚は同じ名前があったため飛ばしました）` : ''}${failures.length ? `（失敗 ${failures.length}枚）` : ''}　${sec.toFixed(1)}秒`;
    toast(msg, failures.length || zipError ? 'error' : 'info');
    console.info(msg);
  }
}

/** 書き出し済みの印。別のフォルダに切り替えた後なら記録だけを書き換える */
function markExported(id: string, hash: string) {
  const exportedAt = Date.now();
  if (getState().photos[id]) {
    setState((st) => {
      const p = st.photos[id];
      return p ? { photos: { ...st.photos, [id]: { ...p, exportedAt, exportedEditHash: hash } } } : {};
    });
    markDirty([id]);
  } else {
    void db.photos.update(id, { exportedAt, exportedEditHash: hash });
  }
}

/** 書き出し画面の「例」の表示用 */
export function exampleOf(id: string | null, o: ExportOptions, total: number): { name: string; size: string } | null {
  const p = id ? getState().photos[id] : null;
  if (!p) return null;
  const g = p.edit.geometry;
  const [w1, h1] = orientedSize(p.width || 1, p.height || 1, g.rotate90);
  const c = cropPixelSize(g.crop, w1, h1);
  const t = targetSize(c.w, c.h, o);
  return {
    name: outputFileName(o, { name: p.name, takenAt: p.exif?.takenAt, seq: 1, total, w: t.w, h: t.h }),
    size: p.width ? `${t.w} × ${t.h} px` : '（読み込み後に決まります）',
  };
}
