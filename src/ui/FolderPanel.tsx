// フォルダパネル（読み込んだフォルダ＝セッションの一覧）
import { Folder, FolderOpen, Images, Plus, X } from 'lucide-react';
import { cmdAddPhotos, cmdOpenFolder } from '../state/commands';
import { loadSession, removeSession } from '../state/library';
import { useStore } from '../state/store';
import { openContextMenu } from './ContextMenu';
import { folderMenu } from './contextMenus';

export function FolderPanel({ fileInput }: { fileInput: React.RefObject<HTMLInputElement | null> }) {
  const sessions = useStore((s) => s.sessions);
  const current = useStore((s) => s.sessionId);
  const count = useStore((s) => s.order.length);

  return (
    <aside className="folder-panel">
      <div className="panel-head">
        <span>フォルダ</span>
        <button className="icon-btn small" title="フォルダを開く" onClick={() => void cmdOpenFolder()}>
          <Plus size={16} />
        </button>
      </div>
      <div className="folder-list">
        {sessions.map((s) => (
          <div
            key={s.id}
            className={`folder-item${s.id === current ? ' is-current' : ''}`}
            onClick={() => s.id !== current && void loadSession(s.id)}
            onContextMenu={(e) => openContextMenu(e, folderMenu(s))}
            title={s.dirHandle ? `フォルダ「${s.name}」` : '個別に追加した写真'}
          >
            {s.dirHandle ? s.id === current ? <FolderOpen size={15} /> : <Folder size={15} /> : <Images size={15} />}
            <span className="folder-name">{s.name}</span>
            <span className="folder-count">{s.id === current ? count : s.photoCount ?? ''}</span>
            <button
              className="icon-btn tiny folder-remove"
              title="一覧から外す（補正内容も削除。元画像は消えません）"
              onClick={(e) => {
                e.stopPropagation();
                if (confirm(`「${s.name}」を一覧から外しますか？\n補正内容も削除されます（元画像は消えません）。`)) {
                  void removeSession(s.id);
                }
              }}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        {!sessions.length && (
          <div className="folder-empty">
            <p>まだ何も読み込んでいません</p>
            <button className="btn small" onClick={() => void cmdOpenFolder()}>
              フォルダを開く
            </button>
            <button className="btn small" onClick={() => void cmdAddPhotos(fileInput.current)}>
              写真を追加
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
