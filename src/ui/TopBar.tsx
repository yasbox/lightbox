// 上部バー
import { useEffect, useRef, useState } from 'react';
import { FolderOpen, ImagePlus, LoaderCircle, PanelLeft, Plus, Share } from 'lucide-react';
import { cmdAddPhotos, cmdOpenFolder } from '../state/commands';
import { saveUiPrefs } from '../state/library';
import { setState, useStore, useVisibleIds } from '../state/store';

export function TopBar({ fileInput }: { fileInput: React.RefObject<HTMLInputElement | null> }) {
  const sessionName = useStore((s) => s.sessions.find((x) => x.id === s.sessionId)?.name ?? '');
  const total = useStore((s) => s.order.length);
  const loading = useStore((s) => s.loadingCount > 0);
  const leftOpen = useStore((s) => s.leftOpen);
  const progress = useStore((s) => s.exportProgress);
  const visible = useVisibleIds().length;
  const [addOpen, setAddOpen] = useState(false);
  const addRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!addOpen) return;
    const close = (e: MouseEvent) => !addRef.current?.contains(e.target as Node) && setAddOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [addOpen]);

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          className={`icon-btn${leftOpen ? ' is-on' : ''}`}
          title="フォルダパネル"
          onClick={() => {
            setState({ leftOpen: !leftOpen });
            saveUiPrefs();
          }}
        >
          <PanelLeft size={18} />
        </button>
        <div className="add-wrap" ref={addRef}>
          <button className="icon-btn add-btn" title="写真を追加" onClick={() => setAddOpen((o) => !o)}>
            <Plus size={20} />
          </button>
          {addOpen && (
            <div className="menu-pop">
              <button
                className="menu-item"
                onClick={() => {
                  setAddOpen(false);
                  void cmdOpenFolder();
                }}
              >
                <FolderOpen size={14} className="menu-icon" />
                <span className="menu-label">フォルダを開く…</span>
                <span className="menu-key">Ctrl+O</span>
              </button>
              <button
                className="menu-item"
                onClick={() => {
                  setAddOpen(false);
                  void cmdAddPhotos(fileInput.current);
                }}
              >
                <ImagePlus size={14} className="menu-icon" />
                <span className="menu-label">写真を追加…</span>
                <span className="menu-key" />
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="topbar-center">
        {loading && <LoaderCircle size={14} className="spin" />}
        {sessionName && (
          <>
            <span className="session-name">{sessionName}</span>
            <span className="dim">{visible === total ? `${total}枚` : `${visible} / ${total}枚`}</span>
          </>
        )}
      </div>
      <div className="topbar-right">
        {progress && (
          <button
            className="export-status"
            title="書き出しの状況"
            onClick={() => setState({ dialog: { kind: 'exportStatus' } })}
          >
            {progress.running ? <LoaderCircle size={14} className="spin" /> : null}
            <span>
              {progress.running
                ? `書き出し中 ${progress.done} / ${progress.total}`
                : `書き出し完了 ${progress.ok}枚${progress.failures.length ? `（失敗 ${progress.failures.length}）` : ''}`}
            </span>
            {progress.running && (
              <span className="export-progress" role="progressbar" aria-label="書き出しの進み具合" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
                <span style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
              </span>
            )}
          </button>
        )}
        <button className="btn primary" onClick={() => setState({ dialog: { kind: 'export' } })} disabled={!total}>
          <Share size={14} /> 書き出し
        </button>
      </div>
    </header>
  );
}
