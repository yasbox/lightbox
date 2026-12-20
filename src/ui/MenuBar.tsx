// メニューバー
import { useEffect, useRef, useState } from 'react';
import { exportBackup, importBackup } from '../state/backup';
import {
  cmdAddPhotos,
  cmdOpenFolder,
  confirmRemove,
  openPanel,
  removalTargets,
  setView,
  toggleCrop,
  toggleRedact,
  toggleFullscreen,
  toggleZoom,
} from '../state/commands';
import {
  copySettings,
  flip,
  pastePrevious,
  pasteSettings,
  redo,
  resetEdits,
  rotate,
  selectAll,
  selectNone,
  setFlag,
  setRating,
  undo,
} from '../state/editing';
import { setState, useStore } from '../state/store';
import { saveUiPrefs } from '../state/library';

interface Item {
  label: string;
  shortcut?: string;
  action?: () => void;
  disabled?: boolean;
  checked?: boolean;
}
type Entry = Item | 'sep';

export function MenuBar({ fileInput }: { fileInput: React.RefObject<HTMLInputElement | null> }) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const s = useStore();
  const hasPhotos = s.order.length > 0;
  const hasActive = !!s.activeId;
  const backupInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(null);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const menus: { id: string; label: string; items: Entry[] }[] = [
    {
      id: 'file',
      label: 'ファイル',
      items: [
        { label: 'フォルダを開く…', shortcut: 'Ctrl+O', action: () => void cmdOpenFolder() },
        { label: 'フォルダを開く（サブフォルダも含める）…', action: () => void cmdOpenFolder(true) },
        { label: '写真を追加…', action: () => void cmdAddPhotos(fileInput.current) },
        'sep',
        { label: '書き出し…', shortcut: 'Ctrl+Shift+E', action: () => setState({ dialog: { kind: 'export' } }), disabled: !hasPhotos },
        'sep',
        { label: 'バックアップを書き出し…', action: () => void exportBackup() },
        { label: 'バックアップを読み込み…', action: () => backupInput.current?.click() },
      ],
    },
    {
      id: 'edit',
      label: '編集',
      items: [
        { label: '取り消し', shortcut: 'Ctrl+Z', action: undo, disabled: !hasActive },
        { label: 'やり直し', shortcut: 'Ctrl+Shift+Z', action: redo, disabled: !hasActive },
        'sep',
        { label: '設定をコピー', shortcut: 'Ctrl+C', action: () => copySettings(), disabled: !hasActive },
        { label: '設定を選んでコピー…', shortcut: 'Ctrl+Shift+C', action: () => setState({ dialog: { kind: 'items', purpose: 'copy' } }), disabled: !hasActive },
        { label: '設定をペースト', shortcut: 'Ctrl+V', action: () => pasteSettings(), disabled: !s.clipboard },
        { label: '前の写真の設定をペースト', shortcut: 'Ctrl+Alt+V', action: pastePrevious, disabled: !s.previousId },
        'sep',
        { label: 'すべて選択', shortcut: 'Ctrl+A', action: selectAll, disabled: !hasPhotos },
        { label: '選択解除', shortcut: 'Ctrl+D', action: selectNone, disabled: !hasPhotos },
      ],
    },
    {
      id: 'photo',
      label: '写真',
      items: [
        { label: '左へ90度回転', shortcut: 'Ctrl+[', action: () => rotate(-1), disabled: !hasActive },
        { label: '右へ90度回転', shortcut: 'Ctrl+]', action: () => rotate(1), disabled: !hasActive },
        { label: '左右反転', action: () => flip('h'), disabled: !hasActive },
        { label: '上下反転', action: () => flip('v'), disabled: !hasActive },
        'sep',
        { label: '採用', shortcut: 'P', action: () => setFlag('pick'), disabled: !hasActive },
        { label: '除外', shortcut: 'X', action: () => setFlag('reject'), disabled: !hasActive },
        { label: 'フラグなし', shortcut: 'U', action: () => setFlag('none'), disabled: !hasActive },
        ...[0, 1, 2, 3, 4, 5].map((n) => ({
          label: n ? `星 ${'★'.repeat(n)}` : '星なし',
          shortcut: String(n),
          action: () => setRating(n),
          disabled: !hasActive,
        })),
        'sep',
        { label: '編集をリセット', shortcut: 'Ctrl+Shift+R', action: () => resetEdits(), disabled: !hasActive },
        'sep',
        { label: '一覧から外す…', shortcut: 'Delete', action: () => void confirmRemove(removalTargets()), disabled: !hasActive || s.view === 'crop' },
      ],
    },
    {
      id: 'view',
      label: '表示',
      items: [
        { label: '写真グリッド', shortcut: 'G', action: () => setView('grid'), checked: s.view === 'grid' },
        { label: '正方形グリッド', shortcut: 'Shift+G', action: () => setView('squareGrid'), checked: s.view === 'squareGrid' },
        { label: '詳細', shortcut: 'D', action: () => setView('detail'), checked: s.view === 'detail', disabled: !hasPhotos },
        { label: '編集', shortcut: 'E', action: () => openPanel('edit'), checked: s.view === 'edit', disabled: !hasPhotos },
        { label: '切り抜き', shortcut: 'C', action: toggleCrop, checked: s.view === 'crop', disabled: !hasPhotos },
        { label: 'モザイク', shortcut: 'M', action: toggleRedact, checked: s.view === 'redact', disabled: !hasPhotos },
        'sep',
        { label: 'フォルダパネル', action: () => { setState({ leftOpen: !s.leftOpen }); saveUiPrefs(); }, checked: s.leftOpen },
        { label: 'フィルムストリップ', action: () => { setState({ filmstripOpen: !s.filmstripOpen }); saveUiPrefs(); }, checked: s.filmstripOpen },
        { label: 'パネルを隠す', shortcut: 'Tab', action: () => setState({ panelsHidden: !s.panelsHidden }), checked: s.panelsHidden },
        'sep',
        { label: '100%表示', shortcut: 'Z', action: toggleZoom, checked: s.zoom !== 'fit' },
        { label: '補正前を表示', shortcut: '\\', action: () => setState({ before: !s.before }), checked: s.before },
        { label: '補正前後を並べる', shortcut: 'Y', action: () => setState({ compare: !s.compare }), checked: s.compare },
        { label: '白飛び・黒つぶれの警告', shortcut: 'J', action: () => setState({ clipWarn: !s.clipWarn }), checked: s.clipWarn },
        { label: '全画面表示', shortcut: 'F', action: toggleFullscreen, checked: s.fullscreen },
      ],
    },
    {
      id: 'help',
      label: 'ヘルプ',
      items: [
        { label: 'ショートカット一覧', shortcut: 'Ctrl+/', action: () => setState({ dialog: { kind: 'shortcuts' } }) },
        { label: 'ショートカットの検証…', action: () => setState({ dialog: { kind: 'tester' } }) },
        'sep',
        { label: 'このアプリについて', action: () => setState({ dialog: { kind: 'about' } }) },
      ],
    },
  ];

  return (
    <div className="menubar" ref={ref}>
      {menus.map((m) => (
        <div key={m.id} className="menu">
          <button
            className={`menu-title${open === m.id ? ' is-open' : ''}`}
            onMouseDown={() => setOpen(open === m.id ? null : m.id)}
            onMouseEnter={() => open && setOpen(m.id)}
          >
            {m.label}
          </button>
          {open === m.id && (
            <div className="menu-pop">
              {m.items.map((it, i) =>
                it === 'sep' ? (
                  <div key={i} className="menu-sep" />
                ) : (
                  <button
                    key={i}
                    className="menu-item"
                    disabled={it.disabled}
                    onClick={() => {
                      setOpen(null);
                      it.action?.();
                    }}
                  >
                    <span className="menu-check">{it.checked ? '✓' : ''}</span>
                    <span className="menu-label">{it.label}</span>
                    <span className="menu-key">{it.shortcut}</span>
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      ))}
      <input
        ref={backupInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importBackup(f);
          e.target.value = '';
        }}
      />
    </div>
  );
}
