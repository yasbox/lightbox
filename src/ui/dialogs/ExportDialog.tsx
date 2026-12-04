// 書き出し画面
import { useEffect, useMemo, useRef, useState } from 'react';
import { LoaderCircle, Pencil, Trash2 } from 'lucide-react';
import { db } from '../../db/db';
import {
  BUILTIN_EXPORT_PRESETS,
  DEFAULT_EXPORT_OPTIONS,
  FORMAT_LABEL,
  type ExportFormat,
  type ExportOptions,
  type ExportPreset,
} from '../../model/exportOptions';
import { fsSupported, loadHandle, pickDirectory, queryPermission, saveHandle } from '../../io/fs';
import { exampleOf, prepareDestination, runExport } from '../../state/exporting';
import { sessionOf } from '../../state/library';
import { errMsg, getState, isAbort, setState, toast, useStore, useVisibleIds } from '../../state/store';

type WaitStep = '' | 'pick' | 'prepare' | 'permission';

const WAIT_TEXT: Record<WaitStep, string> = {
  '': '',
  pick: '書き出し先のフォルダを選ぶ画面を開いています。見当たらないときは、ほかのウィンドウの後ろに隠れていないか確認してください。',
  prepare: '書き出しの準備をしています…（進まないときは、書き出し先のフォルダを選び直してください）',
  permission:
    '書き込みの許可を待っています。ブラウザの確認（ウィンドウの上の方に出ます）で「許可」を押してください。確認が出ないときは、書き出し先のフォルダを選び直すと、その場で許可されて書き出しが始まります。',
};

export function ExportDialog() {
  const lastOptions = useStore((s) => s.lastExportOptions);
  const userPresets = useStore((s) => s.exportPresets);
  const selection = useStore((s) => s.selection);
  const visible = useVisibleIds();
  const hasSourceDir = !!sessionOf()?.dirHandle;
  const [o, setO] = useState<ExportOptions>({ ...DEFAULT_EXPORT_OPTIONS, ...(lastOptions ?? {}) });
  const [presetId, setPresetId] = useState<string>('');
  const [scope, setScope] = useState<'selection' | 'visible'>(selection.length > 1 ? 'selection' : 'visible');
  const [folder, setFolder] = useState<FileSystemDirectoryHandle | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * 書き出しを始めるまでに待っているもの（フォルダを選ぶ画面・準備・書き込みの許可）。
   * 待ちが長いときは何を待っているかを出し、ブラウザの画面が見えない・出ないときにここから抜けられるようにする
   */
  const [waitStep, setWaitStep] = useState<WaitStep>('');
  const [slow, setSlow] = useState(false);
  /** 書き出し先のフォルダへの書き込みが、今許可されているか（アプリを開き直すと、次に書き出すときに確認が出る） */
  const [writable, setWritable] = useState(true);
  /** やめた・選び直した後に返ってきた結果を使わないための番号 */
  const startToken = useRef(0);
  const set = <K extends keyof ExportOptions>(k: K, v: ExportOptions[K]) => {
    setO((x) => ({ ...x, [k]: v }));
    setPresetId('');
  };

  useEffect(() => {
    void loadHandle('output').then((h) => h && setFolder(h)).catch(() => {});
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ dialog: null });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (folder) void queryPermission(folder, 'readwrite').then((p) => setWritable(p === 'granted'));
    else setWritable(true);
  }, [folder]);

  const ids = scope === 'selection' ? selection : visible;
  const example = useMemo(() => exampleOf(ids[0] ?? null, o, ids.length), [ids, o]);
  const presets: ExportPreset[] = [...BUILTIN_EXPORT_PRESETS, ...userPresets];
  const lossy = o.format !== 'png';

  const chooseFolder = async () => {
    try {
      const d = await pickDirectory('readwrite', 'output');
      await saveHandle('output', d);
      setFolder(d);
      set('destination', 'folder');
    } catch (e) {
      if (!isAbort(e)) toast(`フォルダを選べませんでした: ${errMsg(e)}`, 'error');
    }
  };

  const savePreset = async () => {
    const name = prompt('書き出しプリセットの名前');
    if (!name) return;
    const p: ExportPreset = { id: crypto.randomUUID(), name, options: o };
    await db.exportPresets.put(p);
    setState((s) => ({ exportPresets: [...s.exportPresets, p] }));
    setPresetId(p.id);
  };

  const renamePreset = async (p: ExportPreset) => {
    const name = prompt('新しい名前', p.name);
    if (!name) return;
    const next = { ...p, name };
    await db.exportPresets.put(next);
    setState((s) => ({ exportPresets: s.exportPresets.map((x) => (x.id === p.id ? next : x)) }));
  };

  const deletePreset = async (id: string) => {
    await db.exportPresets.delete(id);
    setState((s) => ({ exportPresets: s.exportPresets.filter((p) => p.id !== id) }));
    if (presetId === id) setPresetId('');
  };

  const start = async (picked?: FileSystemDirectoryHandle) => {
    if (!ids.length) return;
    const token = ++startToken.current;
    const opts = picked ? { ...o, destination: 'folder' as const } : o;
    const step = (s: WaitStep) => {
      if (token !== startToken.current) return;
      console.info(`書き出しの準備: ${s}`);
      setWaitStep(s);
    };
    setBusy(true);
    setSlow(false);
    // 少したっても始まらないときは、何を待っているかを出す
    window.setTimeout(() => token === startToken.current && setSlow(true), 1500);
    try {
      let dirHandle = picked ?? folder;
      if (opts.destination === 'folder' && !dirHandle) {
        step('pick');
        dirHandle = await pickDirectory('readwrite', 'output');
        step('prepare');
        await saveHandle('output', dirHandle);
        setFolder(dirHandle);
      }
      step('prepare');
      // 書き込みの許可がまだなら、ブラウザの確認を待っていることを画面に出す
      const target = opts.destination === 'folder' ? dirHandle : opts.destination === 'subfolder' ? (sessionOf()?.dirHandle ?? null) : null;
      if (target && (await queryPermission(target, 'readwrite')) !== 'granted') step('permission');
      const dest = await prepareDestination(opts, dirHandle);
      if (token !== startToken.current || !dest) return;
      setState({ dialog: null });
      void runExport([...ids], opts, dest.dir, dest.label);
    } catch (e) {
      if (token === startToken.current && !isAbort(e)) toast(errMsg(e), 'error');
    } finally {
      if (token === startToken.current) {
        setBusy(false);
        setWaitStep('');
        setSlow(false);
      }
    }
  };

  /** 待つのをやめる（返ってきた結果は使わない） */
  const cancelWaiting = () => {
    startToken.current++;
    setBusy(false);
    setWaitStep('');
    setSlow(false);
  };

  /** 書き出し先のフォルダを選び直して、そのまま書き出す（選ぶとその場で書き込みが許可されるので、確認が出ないときの逃げ道になる） */
  const repickAndStart = async () => {
    startToken.current++;
    try {
      const d = await pickDirectory('readwrite', 'output');
      await saveHandle('output', d);
      setFolder(d);
      setO((x) => ({ ...x, destination: 'folder' }));
      await start(d);
    } catch (e) {
      if (!isAbort(e)) toast(`フォルダを選べませんでした: ${errMsg(e)}`, 'error');
    }
  };

  const running = getState().exportProgress?.running;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setState({ dialog: null })}>
      <div className="modal export-modal">
        <h2>書き出し</h2>
        <div className="export-body">
          <div className="export-presets">
            <div className="list-caption">プリセット</div>
            {presets.map((p) => (
              <div
                key={p.id}
                className={`preset-item${presetId === p.id ? ' is-current' : ''}`}
                onClick={() => {
                  setO({ ...DEFAULT_EXPORT_OPTIONS, ...p.options });
                  setPresetId(p.id);
                }}
              >
                <span className="preset-name">{p.name}</span>
                {!p.builtin && (
                  <button
                    className="icon-btn tiny"
                    title="名前を変更"
                    onClick={(e) => {
                      e.stopPropagation();
                      void renamePreset(p);
                    }}
                  >
                    <Pencil size={12} />
                  </button>
                )}
                {!p.builtin && (
                  <button
                    className="icon-btn tiny"
                    title="削除"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm(`「${p.name}」を削除しますか？`)) void deletePreset(p.id);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            ))}
            <button className="btn small block" onClick={savePreset}>
              今の設定をプリセットとして保存
            </button>
          </div>

          <div className="form-grid">
            <span>対象</span>
            <div className="seg">
              <label>
                <input type="radio" checked={scope === 'selection'} onChange={() => setScope('selection')} />
                選択中の写真（{selection.length}枚）
              </label>
              <label>
                <input type="radio" checked={scope === 'visible'} onChange={() => setScope('visible')} />
                表示中のすべて（{visible.length}枚）
              </label>
            </div>

            <span>書き出し先</span>
            <div className="seg column">
              <label>
                <input type="radio" checked={o.destination === 'folder'} disabled={!fsSupported} onChange={() => set('destination', 'folder')} />
                フォルダ：{folder ? `「${folder.name}」` : '（未選択）'}
                <button className="btn small" disabled={!fsSupported} onClick={chooseFolder}>
                  選ぶ…
                </button>
              </label>
              {o.destination === 'folder' && folder && !writable && (
                <div className="hint">このフォルダへの書き込みの許可が必要です。書き出すときにブラウザの確認が出るので「許可」を押してください（出ないときは「選ぶ…」で選び直してください）</div>
              )}
              <label>
                <input type="radio" checked={o.destination === 'subfolder'} disabled={!hasSourceDir} onChange={() => set('destination', 'subfolder')} />
                元のフォルダ内のサブフォルダ：
                <input
                  className="text small"
                  value={o.subfolderName}
                  disabled={!hasSourceDir}
                  onChange={(e) => set('subfolderName', e.target.value)}
                />
              </label>
              <label>
                <input type="radio" checked={o.destination === 'zip'} onChange={() => set('destination', 'zip')} />
                ZIP でダウンロード
              </label>
            </div>

            <span>形式</span>
            <div className="row">
              <select className="select" value={o.format} onChange={(e) => set('format', e.target.value as ExportFormat)}>
                {(Object.keys(FORMAT_LABEL) as ExportFormat[]).map((f) => (
                  <option key={f} value={f}>
                    {FORMAT_LABEL[f]}
                  </option>
                ))}
              </select>
              {o.format === 'png' && (
                <label className="check">
                  <input type="checkbox" checked={o.pngOptimize} onChange={(e) => set('pngOptimize', e.target.checked)} />
                  圧縮を最適化（小さくなるが時間がかかる）
                </label>
              )}
            </div>

            <span>画質</span>
            <div className="row">
              <input
                type="range"
                className="range track-plain"
                min={1}
                max={100}
                value={o.quality}
                disabled={!lossy}
                onChange={(e) => set('quality', Number(e.target.value))}
              />
              <span className="num">{lossy ? o.quality : '—'}</span>
            </div>

            <span>ファイルサイズ</span>
            <div className="row">
              <label className="check">
                <input type="checkbox" checked={o.maxKB > 0} disabled={!lossy} onChange={(e) => set('maxKB', e.target.checked ? 500 : 0)} />
                上限を設ける
              </label>
              {o.maxKB > 0 && (
                <>
                  <NumInput value={o.maxKB} min={10} onCommit={(v) => set('maxKB', v)} />
                  KB 以下
                </>
              )}
            </div>

            <span>サイズ</span>
            <div className="row">
              <select className="select" value={o.sizeMode} onChange={(e) => set('sizeMode', e.target.value as ExportOptions['sizeMode'])}>
                <option value="original">元のサイズ</option>
                <option value="long">長辺</option>
                <option value="short">短辺</option>
                <option value="width">幅</option>
                <option value="height">高さ</option>
              </select>
              {o.sizeMode !== 'original' && (
                <>
                  <NumInput value={o.sizeValue} min={16} onCommit={(v) => set('sizeValue', v)} />
                  px
                </>
              )}
              <label className="check">
                <input type="checkbox" checked={o.noEnlarge} onChange={(e) => set('noEnlarge', e.target.checked)} />
                拡大しない
              </label>
            </div>

            <span>出力シャープ</span>
            <select className="select" value={o.sharpen} onChange={(e) => set('sharpen', e.target.value as ExportOptions['sharpen'])}>
              <option value="none">なし</option>
              <option value="low">弱</option>
              <option value="standard">標準</option>
              <option value="high">強</option>
            </select>

            <span>透明部分</span>
            <div className="row">
              <input type="color" value={o.background} disabled={o.format !== 'jpeg'} onChange={(e) => set('background', e.target.value)} />
              <span className="dim">JPEG のときの塗り色</span>
            </div>

            <span>メタデータ</span>
            <div className="row">
              <select className="select" value={o.metadata} onChange={(e) => set('metadata', e.target.value as ExportOptions['metadata'])}>
                <option value="all">すべて</option>
                <option value="copyright">著作権のみ</option>
                <option value="none">なし</option>
              </select>
              <label className="check">
                <input type="checkbox" checked={o.removeGps} disabled={o.metadata !== 'all'} onChange={(e) => set('removeGps', e.target.checked)} />
                位置情報を削除
              </label>
              {o.format !== 'jpeg' && <span className="dim">（JPEG のみ対応）</span>}
            </div>

            <span>ファイル名</span>
            <div className="row">
              <select className="select" value={o.nameMode} onChange={(e) => set('nameMode', e.target.value as ExportOptions['nameMode'])}>
                <option value="original">元のファイル名</option>
                <option value="custom">任意の名前＋連番</option>
                <option value="date">撮影日＋元のファイル名</option>
                <option value="template">テンプレート</option>
              </select>
              {o.nameMode === 'custom' && <input className="text small" value={o.customName} onChange={(e) => set('customName', e.target.value)} />}
              {o.nameMode === 'template' && (
                <input className="text" value={o.template} title="{name} {seq:3} {date:YYYYMMDD} {w} {h}" onChange={(e) => set('template', e.target.value)} />
              )}
            </div>

            <span>同じ名前</span>
            <select className="select" value={o.collision} onChange={(e) => set('collision', e.target.value as ExportOptions['collision'])}>
              <option value="number">連番を付ける</option>
              <option value="overwrite">上書き</option>
              <option value="skip">飛ばす</option>
            </select>
          </div>
        </div>

        {example && (
          <div className="export-example">
            例：<b>{example.name}</b>　{example.size}　｜　色空間 sRGB
            {o.nameMode === 'template' && <span className="dim">　使える記号: {'{name} {seq:3} {date:YYYYMMDD} {w} {h}'}</span>}
          </div>
        )}

        {busy && (waitStep === 'permission' || (slow && waitStep)) && (
          <div className="export-waiting" role="status">
            <LoaderCircle size={14} className="spin" />
            <span>{WAIT_TEXT[waitStep]}</span>
            {waitStep !== 'pick' && (
              <button className="btn small" onClick={() => void repickAndStart()}>
                フォルダを選び直す…
              </button>
            )}
            <button className="link-btn" onClick={cancelWaiting}>
              やめる
            </button>
          </div>
        )}

        <div className="modal-actions">
          <button className="btn" onClick={() => setState({ dialog: null })}>
            キャンセル
          </button>
          <button className="btn primary" onClick={() => void start()} disabled={busy || !ids.length || !!running}>
            {running ? '書き出し中…' : `${ids.length}枚を書き出す`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 数値の入力欄。打っている途中は値を制限せず（1080 と打つと 1 の時点で最小値に直されないように）、確定したとき（Enter・欄を離れる）に最小値に揃える */
function NumInput({ value, min, onCommit }: { value: number; min: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const v = Math.round(Number(text.normalize('NFKC')));
    onCommit(Number.isFinite(v) && text.trim() !== '' ? Math.max(min, v) : value);
    setText(null);
  };
  return (
    <input
      className="text small num-input"
      type="number"
      min={min}
      value={text ?? value}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}
