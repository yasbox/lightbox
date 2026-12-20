// アプリ全体の状態。操作（写真を開く・補正する・書き出す など）は state/ 以下の各ファイルにある。
import { create } from 'zustand';
import { DEFAULT_TUNING, type Tuning } from '../engine/params';
import type { ClipMode } from '../engine/Renderer';
import type { EditSettings, ItemId } from '../model/edit';
import { isEdited } from '../model/edit';
import type { EditPreset } from '../model/presets';
import type { ExportPreset, ExportOptions } from '../model/exportOptions';
import type { HistoryRecord, Photo, Session } from '../model/types';
import type { RedactKind } from '../model/redact';

export type ViewMode = 'grid' | 'squareGrid' | 'detail' | 'edit' | 'crop' | 'redact';
export type RightPanel = 'edit' | 'presets' | 'versions' | 'info';
export type SortKey = 'takenAt' | 'name' | 'order';
export type FilterKey = 'all' | 'pick' | 'notRejected' | 'unedited';
export type CropGuide = 'thirds' | 'grid' | 'none';

export interface Toast {
  id: string;
  text: string;
  kind: 'info' | 'error';
}

export interface ExportFailure {
  photoId: string;
  name: string;
  error: string;
}

export interface ExportProgress {
  running: boolean;
  total: number;
  done: number;
  ok: number;
  skipped: number;
  current: string;
  failures: ExportFailure[];
  startedAt: number;
  finishedAt?: number;
  options: ExportOptions;
  destinationLabel: string;
}

export type Dialog =
  | null
  | { kind: 'export' }
  | { kind: 'items'; purpose: 'copy' | 'sync' | 'presetCreate' | 'presetUpdate'; presetId?: string }
  | { kind: 'shortcuts' }
  | { kind: 'tester' }
  | { kind: 'about' }
  | { kind: 'exportStatus' };

export interface AppState {
  ready: boolean;
  sessions: Session[];
  sessionId: string | null;
  photos: Record<string, Photo>;
  /** 今のセッションの写真（読み込み順） */
  order: string[];
  /** サムネイルの表示用 URL（補正済みなら補正後） */
  thumbs: Record<string, string>;
  missing: Record<string, true>;
  /** 読み込めなかった写真と理由 */
  broken: Record<string, string>;
  /** 新しい版が用意できた（PWA） */
  updateReady: boolean;
  /** 今のセッションのフォルダへのアクセス許可 */
  permission: 'granted' | 'prompt' | 'none';
  loadingCount: number;
  history: Record<string, HistoryRecord>;

  view: ViewMode;
  rightPanel: RightPanel;
  leftOpen: boolean;
  filmstripOpen: boolean;
  panelsHidden: boolean;
  fullscreen: boolean;
  gridSize: number;
  /** 下のサムネイル一覧（フィルムストリップ）のサムネイルの高さ（px） */
  filmstripSize: number;
  sort: SortKey;
  filter: FilterKey;
  selection: string[];
  activeId: string | null;
  anchorId: string | null;
  before: boolean;
  compare: boolean;
  /** 'fit' は全体表示。数値は元画像の 1px を画面の何 px で表すか（1 = 100%。全体表示の倍率〜ZOOM_MAX） */
  zoom: 'fit' | number;
  /** 全体表示のときの倍率（写真表示が求めて入れる。これより小さくはしない） */
  fitZoom: number;
  /** 拡大表示の中心（切り抜き範囲に対する割合） */
  zoomCenter: { x: number; y: number };
  clipWarn: boolean;
  /** Alt を押しながらスライダーを動かしている間の表示 */
  clipPreview: ClipMode;
  cropGuide: CropGuide;
  cropGuideAlways: boolean;
  /** ホワイトバランス選択ツール（スポイト）を使っている */
  wbPicker: boolean;
  /** 水平ツールを使っている */
  straighten: boolean;
  /** モザイクのブラシ：効果、消しゴム、大きさ（直径。元画像の長辺に対する割合） */
  redactBrush: { kind: RedactKind; erase: boolean; size: number };
  autoSync: boolean;
  clipboard: { edit: EditSettings; items: ItemId[] } | null;
  /** 直前に編集していた写真（「前の写真の設定をペースト」用） */
  previousId: string | null;
  presets: EditPreset[];
  exportPresets: ExportPreset[];
  customAspects: string[];
  /** プリセットやバージョンにマウスを載せている間、一時的に表示する補正内容 */
  previewEdit: EditSettings | null;
  /** セクションの「目」で一時的に外している補正 */
  bypass: Record<string, boolean>;
  exportProgress: ExportProgress | null;
  lastExportOptions: ExportOptions | null;
  toasts: Toast[];
  dialog: Dialog;
  tuning: Tuning;
  /** 前回の起動で開いていたセッション（許可待ちの表示用） */
  restoredSessionName: string;
}

export const useStore = create<AppState>(() => ({
  ready: false,
  sessions: [],
  sessionId: null,
  photos: {},
  order: [],
  thumbs: {},
  missing: {},
  broken: {},
  updateReady: false,
  permission: 'none',
  loadingCount: 0,
  history: {},

  view: 'grid',
  rightPanel: 'edit',
  leftOpen: true,
  filmstripOpen: true,
  panelsHidden: false,
  fullscreen: false,
  gridSize: 180,
  filmstripSize: 80,
  sort: 'order',
  filter: 'all',
  selection: [],
  activeId: null,
  anchorId: null,
  before: false,
  compare: false,
  zoom: 'fit',
  zoomCenter: { x: 0.5, y: 0.5 },
  fitZoom: 1,
  clipWarn: false,
  clipPreview: 0,
  cropGuide: 'thirds',
  cropGuideAlways: false,
  wbPicker: false,
  straighten: false,
  redactBrush: { kind: 'mosaic', erase: false, size: 0.05 },
  autoSync: false,
  clipboard: null,
  previousId: null,
  presets: [],
  exportPresets: [],
  customAspects: [],
  previewEdit: null,
  bypass: {},
  exportProgress: null,
  lastExportOptions: null,
  toasts: [],
  dialog: null,
  tuning: DEFAULT_TUNING,
  restoredSessionName: '',
}));

export const getState = useStore.getState;
export const setState = useStore.setState;

/** 並べ替え・絞り込み後の写真 ID */
export function visibleIds(s: Pick<AppState, 'order' | 'photos' | 'sort' | 'filter'>): string[] {
  let ids = s.order.filter((id) => s.photos[id]);
  switch (s.filter) {
    case 'pick':
      ids = ids.filter((id) => s.photos[id].flag === 'pick');
      break;
    case 'notRejected':
      ids = ids.filter((id) => s.photos[id].flag !== 'reject');
      break;
    case 'unedited':
      ids = ids.filter((id) => !isEdited(s.photos[id].edit));
      break;
  }
  if (s.sort === 'name') {
    ids = [...ids].sort((a, b) => s.photos[a].name.localeCompare(s.photos[b].name, 'ja', { numeric: true }));
  } else if (s.sort === 'takenAt') {
    const key = (id: string) => s.photos[id].exif?.takenAt ?? '9999';
    ids = [...ids].sort((a, b) => key(a).localeCompare(key(b)) || s.photos[a].order - s.photos[b].order);
  }
  return ids;
}

let visCache: { key: unknown[]; ids: string[] } | null = null;
/** 表示中の写真 ID（同じ入力なら同じ配列を返す） */
export function useVisibleIds(): string[] {
  return useStore((s) => {
    const key = [s.order, s.photos, s.sort, s.filter];
    if (visCache && visCache.key.every((k, i) => k === key[i])) return visCache.ids;
    const ids = visibleIds(s);
    visCache = { key, ids };
    return ids;
  });
}

let toastSeq = 0;
export function toast(text: string, kind: Toast['kind'] = 'info') {
  const id = `t${++toastSeq}`;
  setState((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, kind }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 7000 : 2500);
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const isAbort = (e: unknown) => (e as DOMException)?.name === 'AbortError';
