// ショートカット一覧・このアプリについて
import { useEffect, useState } from 'react';
import { setState, useStore } from '../../state/store';
import { SHORTCUTS } from '../useKeyboard';

function useEsc() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ dialog: null });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function ShortcutsDialog() {
  useEsc();
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setState({ dialog: null })}>
      <div className="modal wide">
        <h2>ショートカット一覧</h2>
        <table className="sc-table">
          <tbody>
            {SHORTCUTS.map((s, i) => (
              <tr key={i}>
                <td className="dim">{s.group}</td>
                <td className="mono">{s.keys}</td>
                <td>{s.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">括弧内は、ブラウザのショートカットと重なって使えない場合の代わりのキーです。</p>
        <div className="modal-actions spread">
          <button className="link-btn" onClick={() => setState({ dialog: { kind: 'tester' } })}>
            ショートカットの検証…
          </button>
          <button className="btn primary" onClick={() => setState({ dialog: null })}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}

/** 利用しているオープンソースソフトウェアのライセンス（scripts/licenses.mjs がビルド時に作る） */
const LICENSES_URL = '/licenses.txt';

function Licenses({ onBack }: { onBack: () => void }) {
  const [text, setText] = useState('読み込み中…');
  useEffect(() => {
    fetch(LICENSES_URL)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then(setText, () => setText('ライセンスの一覧を読み込めませんでした。'));
  }, []);
  return (
    <>
      <h2>ライセンス</h2>
      <pre className="license-text">{text}</pre>
      <div className="modal-actions spread">
        <a className="link-btn" href={LICENSES_URL} target="_blank" rel="noreferrer">
          別のタブで開く
        </a>
        <span>
          <button className="btn" onClick={onBack}>
            戻る
          </button>
          <button className="btn primary" onClick={() => setState({ dialog: null })}>
            閉じる
          </button>
        </span>
      </div>
    </>
  );
}

export function AboutDialog() {
  useEsc();
  const [storage, setStorage] = useState('');
  const [licenses, setLicenses] = useState(false);
  const updateReady = useStore((s) => s.updateReady);
  useEffect(() => {
    void navigator.storage?.estimate?.().then((e) => {
      if (e.usage !== undefined) setStorage(`${(e.usage / 1024 / 1024).toFixed(1)} MB 使用中`);
    });
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setState({ dialog: null })}>
      <div className={`modal${licenses ? ' wide' : ''}`}>
        {licenses ? (
          <Licenses onBack={() => setLicenses(false)} />
        ) : (
          <>
            <h2>Lightbox</h2>
            <p>ブラウザで動く写真補正アプリです。写真や補正内容は外部へ送られず、すべてこの PC の中で処理・保存されます。</p>
            <dl className="info-list">
              <div className="info-row">
                <dt>版</dt>
                <dd>
                  {__APP_VERSION__}
                  {updateReady && <span className="dim">（新しい版があります。画面下の「更新する」で切り替わります）</span>}
                </dd>
              </div>
              <div className="info-row">
                <dt>保存データ</dt>
                <dd>{storage || '—'}</dd>
              </div>
              <div className="info-row">
                <dt>対応形式</dt>
                <dd>読み込み：JPEG・PNG・WebP・AVIF・TIFF・GIF・BMP・RAW（CR2・CR3・NEF・ARW・RAF・ORF・RW2・DNG など）／書き出し：JPEG・PNG・WebP・AVIF</dd>
              </div>
            </dl>
            <div className="modal-actions spread">
              <button className="link-btn" onClick={() => setLicenses(true)}>
                ライセンス（利用しているソフトウェア）…
              </button>
              <button className="btn primary" onClick={() => setState({ dialog: null })}>
                閉じる
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
