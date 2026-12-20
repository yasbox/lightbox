// メニュー・キーボード・ボタンから呼ぶ操作
import { cloneEdit, type EditSettings } from '../model/edit';
import { aspectRatioOf, cropWithRatio, orientedSize, swapAspect } from '../model/geometry';
import { filePickerSupported, pickDirectory, pickImageFiles } from '../io/fs';
import { openFileHandles, openFolder, removePhotos, saveUiPrefs } from './library';
import { updateEdits } from './editing';
import { errMsg, getState, isAbort, setState, toast, useStore, type RightPanel, type ViewMode } from './store';

export async function cmdOpenFolder(recursive = false) {
  try {
    const dir = await pickDirectory('read', 'source');
    await openFolder(dir, recursive);
  } catch (e) {
    if (!isAbort(e)) toast(`フォルダを開けませんでした: ${errMsg(e)}`, 'error');
  }
}

/** 写真を追加。ファイル参照が取れない環境では <input type=file> を使う */
export async function cmdAddPhotos(fallbackInput?: HTMLInputElement | null) {
  if (!filePickerSupported) {
    fallbackInput?.click();
    return;
  }
  try {
    await openFileHandles(await pickImageFiles());
  } catch (e) {
    if (!isAbort(e)) toast(`写真を開けませんでした: ${errMsg(e)}`, 'error');
  }
}

let cropSnapshot: { id: string; edit: EditSettings } | null = null;

useStore.subscribe((s, prev) => {
  // 表示・パネル・写真が変わったら、プリセットや履歴にマウスを乗せたときの試し表示をやめる
  // （キー操作でパネルを閉じると、マウスが離れた知らせが来ないまま残ってしまうため）
  if (
    s.previewEdit &&
    (s.rightPanel !== prev.rightPanel || s.view !== prev.view || s.panelsHidden !== prev.panelsHidden || s.activeId !== prev.activeId)
  ) {
    setState({ previewEdit: null });
  }
  // 切り抜き表示のまま別の写真へ移ったら、前の写真の切り抜きは確定し、Esc で戻す基準を新しい写真で取り直す
  if (s.view === 'crop' && prev.view === 'crop' && s.activeId !== prev.activeId) {
    const p = s.activeId ? s.photos[s.activeId] : null;
    cropSnapshot = p ? { id: p.id, edit: cloneEdit(p.edit) } : null;
  }
});

export function setView(v: ViewMode) {
  const s = getState();
  if (s.view === 'crop' && v !== 'crop') cropSnapshot = null;
  if ((v === 'detail' || v === 'edit' || v === 'crop' || v === 'redact') && !s.activeId) {
    if (!s.order.length) return;
    setState({ activeId: s.order[0], selection: [s.order[0]] });
  }
  if (v === 'crop') {
    const id = getState().activeId!;
    cropSnapshot = { id, edit: cloneEdit(getState().photos[id].edit) };
  }
  setState({ view: v, zoom: 'fit', wbPicker: false, straighten: false });
}

/** C キー：切り抜き表示に入る／確定して戻る */
export function toggleCrop() {
  const s = getState();
  if (s.view === 'crop') commitCrop();
  else setView('crop');
}

/** M キー：モザイク（画像の一部をブラシで塗って隠す）の表示に入る／編集表示へ戻る */
export function toggleRedact() {
  const s = getState();
  if (s.view === 'redact') setView('edit');
  else setView('redact');
}

/** モザイクのブラシの大きさを変える（[ ] キー。今の大きさの 1.25 倍・0.8 倍） */
export function stepRedactBrush(dir: 1 | -1) {
  const b = getState().redactBrush;
  setState({ redactBrush: { ...b, size: Math.min(0.5, Math.max(0.005, b.size * (dir > 0 ? 1.25 : 0.8))) } });
}

export function commitCrop() {
  cropSnapshot = null;
  setState({ view: 'edit', straighten: false });
}

/** Esc：切り抜き表示に入ってからの変更を取り消す */
export function cancelCrop() {
  const snap = cropSnapshot;
  cropSnapshot = null;
  if (snap && snap.id === getState().activeId) updateEdits([snap.id], (e) => ({ ...e, geometry: snap.edit.geometry }), '切り抜きを取り消し');
  setState({ view: 'edit', straighten: false });
}

/** ツール列・ショートカットからパネルを開く。グリッド表示なら編集表示へ移る（情報パネル以外） */
export function openPanel(panel: RightPanel) {
  const s = getState();
  if (panel === 'info' && s.rightPanel === 'info' && (s.view === 'grid' || s.view === 'squareGrid' || s.view === 'detail')) {
    setState({ rightPanel: 'edit', panelsHidden: false });
    return;
  }
  if (panel !== 'info' && s.view !== 'edit') setView('edit');
  setState({ rightPanel: panel, panelsHidden: false });
}

export function toggleZoom() {
  const s = getState();
  if (s.view !== 'edit' && s.view !== 'detail') return;
  // 全体表示が 100% 以上（小さな写真）なら、その次の倍率へ
  const next = s.fitZoom < 0.99 ? 1 : (zoomStepsAboveFit(s.fitZoom)[0] ?? ZOOM_MAX);
  setState({ zoom: s.zoom === 'fit' ? next : 'fit', zoomCenter: { x: 0.5, y: 0.5 } });
}

/** 拡大の上限（1600%） */
export const ZOOM_MAX = 16;
/** 下の帯の倍率メニューと Ctrl+＋／－ で選ぶ倍率（全体表示の倍率より大きいものだけを使う） */
export const ZOOM_STEPS = [0.25, 1 / 3, 0.5, 2 / 3, 1, 1.5, 2, 3, 4, 6, 8, 12, 16];

/** 全体表示の倍率以下は全体表示にする */
export function zoomStepsAboveFit(fit: number): number[] {
  return ZOOM_STEPS.filter((v) => v > fit * 1.01);
}

/** 表示倍率を指定する。全体表示の倍率以下は全体表示。全体表示から拡大するときは中央を表示する */
export function setZoomLevel(z: 'fit' | number) {
  const s = getState();
  if (s.view !== 'edit' && s.view !== 'detail') return;
  if (z !== 'fit' && z <= s.fitZoom * 1.01) z = 'fit';
  setState(s.zoom === 'fit' && z !== 'fit' ? { zoom: z, zoomCenter: { x: 0.5, y: 0.5 } } : { zoom: z });
}

/** Ctrl+＋／－：次の倍率へ（全体 → 25%・50% など → 100% → 200% → … → 1600%） */
export function zoomStep(dir: 1 | -1) {
  const s = getState();
  const steps = zoomStepsAboveFit(s.fitZoom);
  const cur = s.zoom === 'fit' ? s.fitZoom : s.zoom;
  if (dir > 0) setZoomLevel(steps.find((v) => v > cur * 1.001) ?? ZOOM_MAX);
  else setZoomLevel([...steps].reverse().find((v) => v < cur * 0.999) ?? 'fit');
}

export function toggleFullscreen() {
  const s = getState();
  if (!s.fullscreen) {
    if (s.view === 'grid' || s.view === 'squareGrid') setView('detail');
    void document.documentElement.requestFullscreen?.().catch(() => {});
    setState({ fullscreen: true });
  } else {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setState({ fullscreen: false });
  }
}

export function cycleCropGuide() {
  const order = ['thirds', 'grid', 'none'] as const;
  const s = getState();
  setState({ cropGuide: order[(order.indexOf(s.cropGuide) + 1) % order.length] });
  saveUiPrefs();
}

/** 縦横比の変更（切り抜きパネル・X キー） */
export function setAspect(aspect: string, label = '縦横比') {
  const s = getState();
  const id = s.activeId;
  if (!id) return;
  const p = s.photos[id];
  updateEdits(
    [id],
    (e) => {
      const g = e.geometry;
      g.aspect = aspect;
      const [w1, h1] = orientedSize(p.width || 1, p.height || 1, g.rotate90);
      const r = aspectRatioOf(aspect, w1, h1);
      if (r) g.crop = cropWithRatio(g.crop, r, w1, h1, g.angle);
      return e;
    },
    label,
  );
}

export function swapCropAspect() {
  const s = getState();
  const id = s.activeId;
  if (!id) return;
  const g = s.photos[id].edit.geometry;
  const p = s.photos[id];
  if (g.aspect === 'original' || g.aspect === 'custom') {
    // 元画像の比率を入れ替える
    const [w1, h1] = orientedSize(p.width || 1, p.height || 1, g.rotate90);
    const ratio = h1 / w1;
    updateEdits([id], (e) => {
      e.geometry.aspect = `${h1}:${w1}`;
      e.geometry.crop = cropWithRatio(e.geometry.crop, ratio, w1, h1, e.geometry.angle);
      return e;
    }, '縦横の入れ替え');
  } else {
    setAspect(swapAspect(g.aspect), '縦横の入れ替え');
  }
}

/** 一覧から外す対象：グリッドでは選択中の写真、詳細・編集表示では表示中の写真（切り抜き中・モザイク中は外さない） */
export function removalTargets(): string[] {
  const s = getState();
  if (s.view === 'crop' || s.view === 'redact') return [];
  if (s.view === 'grid' || s.view === 'squareGrid') return s.selection;
  return s.activeId ? [s.activeId] : [];
}

/** 確認してから写真を一覧から外す（元画像のファイルは消さない） */
export async function confirmRemove(ids: string[]) {
  const s = getState();
  const list = ids.filter((id) => s.photos[id]);
  if (!list.length) return;
  const session = s.sessions.find((x) => x.id === s.sessionId);
  const what = list.length === 1 ? `「${s.photos[list[0]].name}」` : `${list.length}枚の写真`;
  const note = session?.dirHandle ? '\nフォルダを開き直しても読み込みません（左のフォルダ一覧を右クリック ›「外した写真を戻す」で戻せます）。' : '';
  if (!confirm(`${what}を一覧から外しますか？\n補正内容も削除されます（元画像のファイルは消えません）。${note}`)) return;
  try {
    const n = await removePhotos(list);
    if (n) toast(`${n}枚を一覧から外しました`);
  } catch (e) {
    toast(`一覧から外せませんでした: ${errMsg(e)}`, 'error');
  }
}
