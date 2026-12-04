// 書き出しの状況（上部バーの進捗をクリックで開く）
import { useEffect } from 'react';
import { canRetry, cancelExport, retryFailed } from '../../state/exporting';
import { setState, useStore } from '../../state/store';

export function ExportStatusDialog() {
  const p = useStore((s) => s.exportProgress);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ dialog: null });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (!p) return null;
  const sec = ((p.finishedAt ?? Date.now()) - p.startedAt) / 1000;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setState({ dialog: null })}>
      <div className="modal">
        <h2>書き出しの状況</h2>
        <p>
          {p.destinationLabel}　{p.running ? `書き出し中 ${p.done} / ${p.total}` : `完了：${p.ok}枚を書き出しました（${sec.toFixed(1)}秒）`}
        </p>
        <div className="progress">
          <div className="progress-bar" style={{ width: `${(p.done / Math.max(1, p.total)) * 100}%` }} />
          <span>{p.current || (p.running ? '' : '完了')}</span>
        </div>
        {p.skipped > 0 && <p className="dim">同じ名前のファイルがあったため {p.skipped}枚を飛ばしました。</p>}
        {p.failures.length > 0 && (
          <>
            <div className="list-caption">失敗した写真（{p.failures.length}枚）</div>
            <ul className="failure-list">
              {p.failures.map((f) => (
                <li key={f.photoId}>
                  <b>{f.name}</b>：{f.error}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="modal-actions">
          {p.running && (
            <button className="btn" onClick={cancelExport}>
              中止
            </button>
          )}
          {!p.running && canRetry() && (
            <button className="btn" onClick={() => void retryFailed()}>
              失敗分を再実行
            </button>
          )}
          <button className="btn primary" onClick={() => setState({ dialog: null })}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
