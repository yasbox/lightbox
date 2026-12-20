// アプリ全体で使うデータの形
import type { RawColor } from '../engine/rawColor';
import type { EditSettings } from './edit';

/** 撮影情報のうち、表示・並べ替え・書き出しに使うもの */
export interface ExifSummary {
  /** 撮影日時（ISO 8601、タイムゾーンなしのローカル時刻） */
  takenAt?: string;
  make?: string;
  model?: string;
  lens?: string;
  /** 秒 */
  exposureTime?: number;
  fNumber?: number;
  iso?: number;
  /** mm */
  focalLength?: number;
  artist?: string;
  copyright?: string;
  gps?: { lat: number; lon: number; alt?: number };
  /** 元画像の向き（1〜8）。展開時に反映済みなので補正処理では使わない */
  orientation?: number;
  /** 埋め込みカラープロファイルの名前（例: "Display P3"） */
  iccDescription?: string;
}

export type Flag = 'pick' | 'reject' | 'none';

export interface Session {
  id: string;
  name: string;
  /** フォルダを開いた場合のフォルダ参照 */
  dirHandle?: FileSystemDirectoryHandle;
  createdAt: number;
  lastOpenedAt: number;
  /** 写真の枚数（フォルダパネルの表示用） */
  photoCount?: number;
  /** サブフォルダも含めて開いたか（開き直すときに使う） */
  recursive?: boolean;
  /** 一覧から外した写真の相対パス（フォルダを開き直しても読み込まない） */
  excludedPaths?: string[];
}

export interface Photo {
  id: string;
  sessionId: string;
  /** フォルダ内の相対パス（ファイル単位で開いた場合はファイル名） */
  relPath: string;
  name: string;
  size: number;
  lastModified: number;
  /** ファイル単位で開いた場合のファイル参照（再起動後に開き直すため） */
  fileHandle?: FileSystemFileHandle;
  /** 向き補正後の元画像の大きさ（展開するまでは 0） */
  width: number;
  height: number;
  exif?: ExifSummary;
  /** RAW のときの色の情報（撮影時のホワイトバランスの表示・自動ホワイトバランスに使う。展開するまでは無い） */
  raw?: RawColor;
  flag: Flag;
  rating: number;
  edit: EditSettings;
  editedAt?: number;
  exportedAt?: number;
  /** 書き出したときの補正内容のハッシュ（「要更新」の判定用） */
  exportedEditHash?: string;
  /** 読み込み順（並べ替え用） */
  order: number;
}

export interface HistoryEntry {
  id: string;
  label: string;
  /** この操作の後の補正内容 */
  edit: EditSettings;
  at: number;
  /** 複数枚へ同時に行った操作の識別子（まとめて取り消すため） */
  groupId?: string;
  /** スライダーを動かしている間の連続した変更を1件にまとめるための識別子 */
  txn?: string;
}

/** 写真1枚分の操作履歴。index が今の状態（取り消すと減る） */
export interface HistoryRecord {
  photoId: string;
  sessionId: string;
  entries: HistoryEntry[];
  index: number;
}

export interface Version {
  id: string;
  photoId: string;
  name: string;
  edit: EditSettings;
  createdAt: number;
}
