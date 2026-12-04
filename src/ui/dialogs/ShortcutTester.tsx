import { useEffect, useState } from 'react';
import { setState, toast } from '../../state/store';

// 割り当てを予定しているキーのうち、ブラウザの機能と重なりそうなものと代表的なもの
const COMBOS: { combo: string; purpose: string; browser: string }[] = [
  { combo: 'Ctrl+Shift+C', purpose: '設定を選んでコピー', browser: '開発者ツール（要素の選択）' },
  { combo: 'Ctrl+Shift+R', purpose: '編集をリセット', browser: 'キャッシュを無視して再読み込み' },
  { combo: 'Ctrl+Alt+C', purpose: '設定を選んでコピー（代わりのキー）', browser: '—' },
  { combo: 'Ctrl+Alt+R', purpose: '編集をリセット（代わりのキー）', browser: '—' },
  { combo: 'Ctrl+Y', purpose: 'やり直し（代わりのキー）', browser: '履歴（一部のブラウザ）' },
  { combo: 'Shift+A', purpose: '自動補正', browser: '—' },
  { combo: 'Ctrl+Shift+E', purpose: '書き出し', browser: '—' },
  { combo: 'Ctrl+O', purpose: 'フォルダを開く', browser: 'ファイルを開く' },
  { combo: 'Ctrl+D', purpose: '選択解除', browser: 'ブックマークに追加' },
  { combo: 'Ctrl+A', purpose: 'すべて選択', browser: 'ページ内をすべて選択' },
  { combo: 'Ctrl+C', purpose: '設定をコピー', browser: 'コピー' },
  { combo: 'Ctrl+V', purpose: '設定をペースト', browser: '貼り付け' },
  { combo: 'Ctrl+Alt+V', purpose: '前の写真の設定をペースト', browser: '—' },
  { combo: 'Ctrl+Z', purpose: '取り消し', browser: '—' },
  { combo: 'Ctrl+Shift+Z', purpose: 'やり直し', browser: '—' },
  { combo: 'Ctrl+[', purpose: '左へ90度回転', browser: '—' },
  { combo: 'Ctrl+]', purpose: '右へ90度回転', browser: '—' },
  { combo: 'Ctrl+/', purpose: 'ショートカット一覧', browser: '—' },
  { combo: 'Tab', purpose: '右側のパネルを隠す／出す', browser: '次の項目へ移動' },
  { combo: 'Space', purpose: '全体表示⇔100%表示', browser: 'ページのスクロール' },
  { combo: '\\', purpose: '補正前を表示', browser: '—' },
  { combo: 'F', purpose: '写真だけを全画面表示', browser: '—' },
  { combo: 'Shift+P', purpose: 'プリセット', browser: '—' },
  { combo: 'Ctrl+Shift+I', purpose: '（割り当て予定なし・参考）', browser: '開発者ツールを開く' },
];
const COMBO_SET = new Set(COMBOS.map((c) => c.combo));

function keyName(e: KeyboardEvent): string {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return '';
  if (e.code.startsWith('Key')) return e.code.slice(3);
  if (e.code.startsWith('Digit')) return e.code.slice(5);
  if (e.key === ' ') return 'Space';
  if (e.key === '¥') return '\\';
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

export function comboId(e: KeyboardEvent): string {
  const k = keyName(e);
  if (!k) return '';
  return `${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${k}`;
}

export function ShortcutTester() {
  const onClose = () => setState({ dialog: null });
  const [hits, setHits] = useState<Record<string, number>>({});
  const [browserActed, setBrowserActed] = useState<Record<string, boolean>>({});
  const [last, setLast] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const id = comboId(e);
      if (!id) return;
      setLast(id);
      if (COMBO_SET.has(id)) {
        e.preventDefault();
        e.stopPropagation();
        setHits((h) => ({ ...h, [id]: (h[id] ?? 0) + 1 }));
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  const record = () => {
    const ok = COMBOS.filter((c) => hits[c.combo] && !browserActed[c.combo]).map((c) => c.combo);
    const conflict = COMBOS.filter((c) => browserActed[c.combo]).map((c) => c.combo);
    const untested = COMBOS.filter((c) => !hits[c.combo] && !browserActed[c.combo]).map((c) => c.combo);
    const text = [
      `ショートカット検証（${new Date().toLocaleString('ja-JP')}）`,
      `アプリ側で使える: ${ok.join(' ') || 'なし'}`,
      `ブラウザの動作が優先された: ${conflict.join(' ') || 'なし'}`,
      `未確認: ${untested.join(' ') || 'なし'}`,
    ].join('\n');
    void navigator.clipboard.writeText(text);
    toast('検証結果をコピーしました。貼り付けて共有できます');
  };

  return (
    <div className="modal-backdrop">
      <div className="modal wide">
        <h2>ショートカットの検証</h2>
        <p className="hint">
          各キーを押してください。ページが受け取れたキーは「受信」になり、ブラウザの既定の動作を止めます。
          それでも開発者ツールが開いた・再読み込みされた等、ブラウザの動作が起きたら右端にチェックを付けてください。
          アプリとしてインストールした画面と、ブラウザのタブの画面とで結果が違うことがあります。Esc で閉じます。
        </p>
        <p className="hint">直前に押したキー: <b>{last || '—'}</b></p>
        <table className="sc-table">
          <thead>
            <tr>
              <th>キー</th>
              <th>本アプリでの用途</th>
              <th>ブラウザの機能</th>
              <th>受信</th>
              <th>ブラウザの動作も起きた</th>
            </tr>
          </thead>
          <tbody>
            {COMBOS.map((c) => (
              <tr key={c.combo}>
                <td className="mono">{c.combo}</td>
                <td>{c.purpose}</td>
                <td className="dim">{c.browser}</td>
                <td>{hits[c.combo] ? <span className="ok">受信 ✓</span> : <span className="dim">未確認</span>}</td>
                <td>
                  <input
                    type="checkbox"
                    checked={!!browserActed[c.combo]}
                    onChange={(e) => setBrowserActed((b) => ({ ...b, [c.combo]: e.target.checked }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            閉じる
          </button>
          <button className="btn primary" onClick={record}>
            結果をコピー
          </button>
        </div>
      </div>
    </div>
  );
}
