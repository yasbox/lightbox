// 画面全体の配置
import { useEffect, useRef, useState } from 'react';
import { init, openFileHandles, openFiles, openFolder } from './state/library';
import { SUPPORTED_EXTENSIONS } from './io/decode';
import { useStore } from './state/store';
import { clearUndo } from './state/editing';
import { BottomBar } from './ui/BottomBar';
import { CropPanel } from './ui/CropPanel';
import { EditPanel } from './ui/EditPanel';
import { Filmstrip } from './ui/Filmstrip';
import { FolderPanel } from './ui/FolderPanel';
import { GridView } from './ui/GridView';
import { InfoPanel } from './ui/InfoPanel';
import { MenuBar } from './ui/MenuBar';
import { PermissionBanner, Toasts, UpdateBanner } from './ui/Overlays';
import { PresetsPanel } from './ui/PresetsPanel';
import { RedactPanel } from './ui/RedactPanel';
import { ToolStrip } from './ui/ToolStrip';
import { TopBar } from './ui/TopBar';
import { VersionsPanel } from './ui/VersionsPanel';
import { Viewer } from './ui/Viewer';
import { ExportDialog } from './ui/dialogs/ExportDialog';
import { ContextMenuHost } from './ui/ContextMenu';
import { SmallScreenNotice } from './ui/SmallScreenNotice';
import { ExportStatusDialog } from './ui/dialogs/ExportStatusDialog';
import { ItemsDialog } from './ui/dialogs/ItemsDialog';
import { ShortcutTester } from './ui/dialogs/ShortcutTester';
import { AboutDialog, ShortcutsDialog } from './ui/dialogs/SmallDialogs';
import { useKeyboard } from './ui/useKeyboard';
import { clearPreviews } from './ui/viewer/previewCache';
import { installDebugHook } from './debugHook';

export default function App() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const view = useStore((s) => s.view);
  const rightPanel = useStore((s) => s.rightPanel);
  const leftOpen = useStore((s) => s.leftOpen);
  const filmstripOpen = useStore((s) => s.filmstripOpen);
  const panelsHidden = useStore((s) => s.panelsHidden);
  const fullscreen = useStore((s) => s.fullscreen);
  const dialog = useStore((s) => s.dialog);
  const sessionId = useStore((s) => s.sessionId);
  const ready = useStore((s) => s.ready);
  useKeyboard();

  useEffect(() => {
    void init();
    installDebugHook();
  }, []);
  useEffect(() => {
    clearPreviews();
    clearUndo();
  }, [sessionId]);

  const isGrid = view === 'grid' || view === 'squareGrid';
  const chrome = !fullscreen;
  const showLeft = leftOpen && !panelsHidden && chrome;
  const showRight = !panelsHidden && chrome && (view === 'edit' || view === 'crop' || view === 'redact' || rightPanel === 'info');
  const right =
    view === 'crop' ? (
      <CropPanel />
    ) : view === 'redact' ? (
      <RedactPanel />
    ) : rightPanel === 'info' ? (
      <InfoPanel />
    ) : rightPanel === 'presets' ? (
      <PresetsPanel />
    ) : rightPanel === 'versions' ? (
      <VersionsPanel />
    ) : (
      <EditPanel />
    );

  // ドラッグ＆ドロップ（フォルダも可）
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const items = [...e.dataTransfer.items].filter((it) => it.kind === 'file');
    const handles = items.map((it) => it.getAsFileSystemHandle?.() ?? Promise.resolve(null));
    const files = [...e.dataTransfer.files];
    try {
      const hs = (await Promise.all(handles)).filter(Boolean) as FileSystemHandle[];
      const dir = hs.find((h): h is FileSystemDirectoryHandle => h.kind === 'directory');
      if (dir) return void openFolder(dir);
      const fileHandles = hs.filter((h): h is FileSystemFileHandle => h.kind === 'file');
      if (fileHandles.length) return void openFileHandles(fileHandles);
    } catch {
      // 参照が取れない場合はファイルとして扱う
    }
    if (files.length) void openFiles(files);
  };

  return (
    <div
      className={`app${fullscreen ? ' is-fullscreen' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.relatedTarget) setDragOver(false);
      }}
      onDrop={onDrop}
      onContextMenu={(e) => {
        // 文字の入力欄では、コピー・貼り付けのできる標準のメニューを使う
        if (!(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) e.preventDefault();
      }}
    >
      {chrome && <MenuBar fileInput={fileInput} />}
      {chrome && <TopBar fileInput={fileInput} />}
      <PermissionBanner />
      <UpdateBanner />
      <div className="main">
        {showLeft && <FolderPanel fileInput={fileInput} />}
        <div className="center">
          {!ready ? <div className="viewer" /> : isGrid ? <GridView fileInput={fileInput} /> : <Viewer />}
          {!isGrid && filmstripOpen && !panelsHidden && chrome && <Filmstrip />}
          {chrome && <BottomBar />}
        </div>
        {showRight && right}
        {chrome && <ToolStrip />}
      </div>
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={['image/*', ...SUPPORTED_EXTENSIONS.map((e) => `.${e}`)].join(',')}
        hidden
        onChange={(e) => {
          void openFiles([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <Toasts />
      <ContextMenuHost />
      <SmallScreenNotice />
      {dragOver && <div className="drop-overlay">ここにドロップして読み込む（フォルダも可）</div>}
      {dialog?.kind === 'export' && <ExportDialog />}
      {dialog?.kind === 'exportStatus' && <ExportStatusDialog />}
      {dialog?.kind === 'items' && <ItemsDialog spec={dialog} />}
      {dialog?.kind === 'shortcuts' && <ShortcutsDialog />}
      {dialog?.kind === 'tester' && <ShortcutTester />}
      {dialog?.kind === 'about' && <AboutDialog />}
    </div>
  );
}
