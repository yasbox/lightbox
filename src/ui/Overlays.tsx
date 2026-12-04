// 通知・アクセス許可のお願い
import { useStore } from '../state/store';
import { requestAccess } from '../state/library';
import { applyUpdate } from '../pwa';

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** 再起動直後はフォルダへのアクセス許可がないので、ボタンを1回押してもらう */
export function PermissionBanner() {
  const permission = useStore((s) => s.permission);
  const name = useStore((s) => s.sessions.find((x) => x.id === s.sessionId)?.name ?? '');
  const isFolder = useStore((s) => !!s.sessions.find((x) => x.id === s.sessionId)?.dirHandle);
  if (permission !== 'prompt') return null;
  return (
    <div className="permission-banner">
      <span>
        {isFolder ? `フォルダ「${name}」` : `「${name}」の写真`}を表示するには、アクセスを許可してください（保存済みのサムネイルは表示しています）。
      </span>
      <button className="btn primary small" onClick={() => void requestAccess()}>
        アクセスを許可
      </button>
    </div>
  );
}

/** 新しい版の通知（更新は押したときだけ行う） */
export function UpdateBanner() {
  const ready = useStore((s) => s.updateReady);
  if (!ready) return null;
  return (
    <div className="permission-banner">
      <span>新しい版があります。作業がひと区切りついたら更新してください（補正内容は保存されています）。</span>
      <button className="btn primary small" onClick={applyUpdate}>
        更新する
      </button>
    </div>
  );
}
