// 右クリックメニューの中身
import type { Flag, Session } from '../model/types';
import type { EditPreset } from '../model/presets';
import { cmdAddPhotos, cmdOpenFolder, confirmRemove, openPanel, toggleCrop, toggleZoom } from '../state/commands';
import {
  applyPreset,
  copySettings,
  createVersion,
  flip,
  pastePrevious,
  pasteSettings,
  resetEdits,
  rotate,
  selectAll,
  selectNone,
  setActive,
  setFlag,
  setRating,
  targetIds,
} from '../state/editing';
import { loadSession, removeSession, reopenFolder } from '../state/library';
import { getState, setState, toast } from '../state/store';
import type { MenuEntry } from './ContextMenu';

const FLAGS: { flag: Flag; label: string; key: string }[] = [
  { flag: 'pick', label: '採用', key: 'P' },
  { flag: 'reject', label: '除外', key: 'X' },
  { flag: 'none', label: 'フラグなし', key: 'U' },
];

function flagItems(current: Flag, ids: string[]): MenuEntry[] {
  return FLAGS.map((f) => ({ label: f.label, shortcut: f.key, checked: current === f.flag, action: () => setFlag(f.flag, ids) }));
}

function ratingItems(current: number, ids: string[]): MenuEntry[] {
  return [0, 1, 2, 3, 4, 5].map((n) => ({
    label: n ? '★'.repeat(n) : '星なし',
    shortcut: String(n),
    checked: current === n,
    action: () => setRating(n, ids),
  }));
}

function rotateItems(ids: string[]): MenuEntry[] {
  return [
    { label: '左へ90度回転', shortcut: 'Ctrl+[', action: () => rotate(-1, ids) },
    { label: '右へ90度回転', shortcut: 'Ctrl+]', action: () => rotate(1, ids) },
    'sep',
    { label: '左右反転', action: () => flip('h', ids) },
    { label: '上下反転', action: () => flip('v', ids) },
  ];
}

/** プリセットをグループごとの下位メニューにする（グループが1つならそのまま並べる） */
function presetItems(presets: EditPreset[], ids: string[]): MenuEntry[] {
  const groups = new Map<string, EditPreset[]>();
  for (const p of [...presets].sort((a, b) => a.name.localeCompare(b.name, 'ja'))) {
    if (!groups.has(p.group)) groups.set(p.group, []);
    groups.get(p.group)!.push(p);
  }
  const item = (p: EditPreset): MenuEntry => ({ label: p.name, action: () => applyPreset(p, ids) });
  if (groups.size <= 1) return presets.length ? [...groups.values()][0].map(item) : [];
  return [...groups.entries()].map(([g, list]) => ({ label: g, items: list.map(item) }));
}

const count = (n: number) => (n > 1 ? `（${n}枚）` : '');
const openExport = () => setState({ dialog: { kind: 'export' } });

/** 補正の設定（コピー・ペースト・プリセット・リセット）の項目 */
function settingsItems(ids: string[]): MenuEntry[] {
  const s = getState();
  return [
    { label: '設定をコピー', shortcut: 'Ctrl+C', action: () => copySettings() },
    { label: '設定を選んでコピー…', shortcut: 'Ctrl+Shift+C', action: () => setState({ dialog: { kind: 'items', purpose: 'copy' } }) },
    { label: `設定をペースト${count(ids.length)}`, shortcut: 'Ctrl+V', disabled: !s.clipboard, action: () => pasteSettings(ids) },
    { label: `前の写真の設定をペースト${count(ids.length)}`, shortcut: 'Ctrl+Alt+V', disabled: !s.previousId, action: pastePrevious },
    ...(s.selection.length > 1 ? [{ label: `設定を同期…（${s.selection.length}枚）`, action: () => setState({ dialog: { kind: 'items', purpose: 'sync' } }) }] : []),
    { label: 'プリセットを適用', disabled: !s.presets.length, items: presetItems(s.presets, ids) },
    { label: 'プリセットを作成…', action: () => setState({ dialog: { kind: 'items', purpose: 'presetCreate' } }) },
    { label: `編集をリセット${count(ids.length)}`, shortcut: 'Ctrl+Shift+R', action: () => resetEdits(ids) },
  ];
}

/** サムネイル（グリッド・フィルムストリップ）の右クリック。選択していない写真なら、まずその写真を選ぶ */
export function photoMenu(id: string, place: 'grid' | 'filmstrip'): MenuEntry[] {
  const before = getState();
  if (!before.selection.includes(id)) setActive(id, 'single');
  else if (before.activeId !== id) setState({ activeId: id });
  const s = getState();
  const p = s.photos[id];
  if (!p) return [];
  const ids = s.selection;
  return [
    ...(place === 'grid' ? [{ label: '編集', shortcut: 'E', action: () => openPanel('edit') }] : []),
    { label: `書き出し…${count(ids.length)}`, shortcut: 'Ctrl+Shift+E', action: openExport },
    'sep',
    ...settingsItems(ids),
    'sep',
    { label: 'フラグ', items: flagItems(p.flag, ids) },
    { label: '星', items: ratingItems(p.rating, ids) },
    { label: '回転・反転', items: rotateItems(ids) },
    'sep',
    { label: '情報を表示', shortcut: 'I', action: () => openPanel('info') },
    'sep',
    { label: `一覧から外す…${count(ids.length)}`, shortcut: 'Delete', danger: true, action: () => void confirmRemove(ids) },
  ];
}

/** 写真の表示（詳細・編集）の右クリック */
export function viewerMenu(): MenuEntry[] {
  const s = getState();
  const p = s.activeId ? s.photos[s.activeId] : null;
  if (!p) return [];
  const ids = targetIds();
  return [
    { label: '書き出し…', shortcut: 'Ctrl+Shift+E', action: openExport },
    'sep',
    { label: s.zoom !== 'fit' ? '全体表示' : '100%表示', shortcut: 'Z', action: toggleZoom },
    { label: '補正前を表示', shortcut: '\\', checked: s.before, action: () => setState({ before: !getState().before }) },
    { label: '補正前後を並べる', shortcut: 'Y', checked: s.compare, action: () => setState({ compare: !getState().compare }) },
    { label: '白飛び・黒つぶれの警告', shortcut: 'J', checked: s.clipWarn, action: () => setState({ clipWarn: !getState().clipWarn }) },
    'sep',
    { label: '切り抜き', shortcut: 'C', action: toggleCrop },
    { label: '回転・反転', items: rotateItems(ids) },
    'sep',
    ...settingsItems(ids),
    'sep',
    { label: 'フラグ', items: flagItems(p.flag, ids) },
    { label: '星', items: ratingItems(p.rating, ids) },
    {
      label: 'バージョンを作成…',
      action: () => {
        const name = prompt('バージョンの名前（例: 明るめ、モノクロ）');
        if (!name) return;
        void createVersion(name).then(() => {
          openPanel('versions');
          toast(`バージョン「${name}」を作成しました`);
        });
      },
    },
    { label: '情報を表示', shortcut: 'I', action: () => openPanel('info') },
    'sep',
    { label: '一覧から外す…', shortcut: 'Delete', danger: true, action: () => void confirmRemove([p.id]) },
  ];
}

/** グリッドの写真のない所の右クリック */
export function gridBackgroundMenu(fileInput: HTMLInputElement | null): MenuEntry[] {
  const has = getState().order.length > 0;
  return [
    { label: 'すべて選択', shortcut: 'Ctrl+A', disabled: !has, action: selectAll },
    { label: '選択解除', shortcut: 'Ctrl+D', disabled: !has, action: selectNone },
    'sep',
    { label: '写真を追加…', action: () => void cmdAddPhotos(fileInput) },
    { label: 'フォルダを開く…', shortcut: 'Ctrl+O', action: () => void cmdOpenFolder() },
    { label: 'フォルダを開く（サブフォルダも含める）…', action: () => void cmdOpenFolder(true) },
  ];
}

/** 左のフォルダ一覧の右クリック */
export function folderMenu(session: Session): MenuEntry[] {
  const s = getState();
  const current = s.sessionId === session.id;
  const excluded = session.excludedPaths?.length ?? 0;
  return [
    { label: '開く', disabled: current, action: () => void loadSession(session.id) },
    ...(session.dirHandle
      ? [
          { label: 'フォルダを読み直す（増えた写真を読み込む）', action: () => void reopenFolder(session.id) },
          { label: `外した写真を戻す${excluded ? `（${excluded}枚）` : ''}`, disabled: !excluded, action: () => void reopenFolder(session.id, true) },
        ]
      : []),
    'sep',
    {
      label: '一覧から外す…',
      danger: true,
      action: () => {
        if (confirm(`「${session.name}」を一覧から外しますか？\n補正内容も削除されます（元画像は消えません）。`)) void removeSession(session.id);
      },
    },
  ];
}
