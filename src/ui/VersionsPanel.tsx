// バージョンパネル：名前付きバージョンと、自動で残る操作履歴
import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { normalizeEdit } from '../model/edit';
import type { Version } from '../model/types';
import { createVersion, deleteVersion, jumpToHistory, loadVersions, restoreVersion } from '../state/editing';
import { setState, useStore } from '../state/store';

const time = (t: number) => {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function VersionsPanel() {
  const activeId = useStore((s) => s.activeId);
  const history = useStore((s) => (s.activeId ? s.history[s.activeId] : undefined));
  const [versions, setVersions] = useState<Version[]>([]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!activeId) return;
    let alive = true;
    void loadVersions(activeId).then((v) => alive && setVersions(v));
    return () => {
      alive = false;
    };
  }, [activeId, tick]);

  if (!activeId) return <aside className="right-panel" />;
  const entries = history?.entries ?? [];
  const preview = (e: unknown) => setState({ previewEdit: e ? normalizeEdit(e) : null });

  return (
    <aside className="right-panel">
      <div className="panel-title">
        <span>バージョン</span>
        <button
          className="icon-btn small"
          title="今の状態に名前を付けて残す"
          onClick={async () => {
            const name = prompt('バージョンの名前（例: 明るめ、モノクロ）');
            if (name) {
              await createVersion(name);
              setTick((t) => t + 1);
            }
          }}
        >
          <Plus size={16} />
        </button>
      </div>
      <div className="panel-scroll" onMouseLeave={() => preview(null)}>
        <div className="list-caption">名前付き</div>
        {versions.map((v) => (
          <div key={v.id} className="history-item" onMouseEnter={() => preview(v.edit)} onClick={() => restoreVersion(v)}>
            <span className="history-label">{v.name}</span>
            <span className="history-time">{time(v.createdAt)}</span>
            <button
              className="icon-btn tiny"
              title="削除"
              onClick={async (e) => {
                e.stopPropagation();
                await deleteVersion(v.id);
                setTick((t) => t + 1);
              }}
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
        {!versions.length && <p className="hint">「＋」で今の状態に名前を付けて残せます。</p>}

        <div className="list-caption">履歴</div>
        {entries
          .map((e, i) => ({ e, i }))
          .reverse()
          .map(({ e, i }) => (
            <div
              key={e.id}
              className={`history-item${i === history!.index ? ' is-current' : ''}${i > history!.index ? ' is-future' : ''}`}
              onMouseEnter={() => preview(e.edit)}
              onClick={() => {
                preview(null);
                jumpToHistory(i);
              }}
            >
              <span className="history-label">{e.label}</span>
              <span className="history-time">{time(e.at)}</span>
            </div>
          ))}
        {!entries.length && <p className="hint">補正するとここに履歴が残ります。</p>}
      </div>
    </aside>
  );
}
