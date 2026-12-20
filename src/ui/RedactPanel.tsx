// モザイクパネル（画像の一部をブラシで塗って、モザイク・ぼかし・塗りつぶしで隠す）
import { setView } from '../state/commands';
import { editActive } from '../state/editing';
import { getState, setState, useStore } from '../state/store';
import { MOSAIC_SIZE_MAX, MOSAIC_SIZE_MIN, REDACT_KINDS, type RedactKind } from '../model/redact';
import type { EditSettings } from '../model/edit';
import { Slider } from './Slider';

const FILL_SWATCHES = ['#000000', '#808080', '#ffffff'];

export function RedactPanel() {
  const photo = useStore((s) => (s.activeId ? s.photos[s.activeId] : null));
  const brush = useStore((s) => s.redactBrush);
  if (!photo) return <aside className="right-panel" />;
  const r = photo.edit.redact;
  const pid = photo.id;
  const count = (k: RedactKind) => r.strokes.filter((s) => s.kind === k && !s.erase).length;
  const setBrush = (b: Partial<typeof brush>) => setState({ redactBrush: { ...getState().redactBrush, ...b } });
  const change = (fn: (e: EditSettings) => void, label: string, txn?: string) => getState().activeId === pid && editActive(fn, label, null, txn);

  return (
    <aside className="right-panel">
      <div className="panel-scroll">
        <div className="panel-title">モザイク</div>
        <div className="crop-section">
          <p className="dim small redact-hint">
            写真の上をドラッグして、隠したい所を塗ります。Alt を押しながら塗ると消しゴム、[ ] でブラシの大きさ、Space を押しながらドラッグで表示を動かします。
          </p>
          <div className="crop-row">
            <span className="crop-label">効果</span>
            {REDACT_KINDS.map((k) => (
              <button key={k.id} className={`btn small${brush.kind === k.id ? ' is-on' : ''}`} onClick={() => setBrush({ kind: k.id })}>
                {k.label}
                {count(k.id) ? `（${count(k.id)}）` : ''}
              </button>
            ))}
          </div>
          {brush.kind === 'mosaic' && (
            <Slider
              key={`${pid}:mosaicSize`}
              spec={{ label: 'ブロックの大きさ（%）', min: MOSAIC_SIZE_MIN, max: MOSAIC_SIZE_MAX, step: 0.1, decimals: 1, defaultValue: 2 }}
              value={r.mosaicSize}
              onChange={(v, txn) => change((e) => void (e.redact.mosaicSize = v), 'モザイク：ブロックの大きさ', txn)}
            />
          )}
          {brush.kind === 'blur' && (
            <Slider
              key={`${pid}:blurAmount`}
              spec={{ label: 'ぼかしの強さ', min: 0, max: 100, step: 1, decimals: 0, defaultValue: 60 }}
              value={r.blurAmount}
              onChange={(v, txn) => change((e) => void (e.redact.blurAmount = v), 'モザイク：ぼかしの強さ', txn)}
            />
          )}
          {brush.kind === 'fill' && (
            <div className="crop-row">
              <span className="crop-label">色</span>
              <input
                type="color"
                className="redact-color"
                value={r.fillColor}
                onChange={(ev) => change((e) => void (e.redact.fillColor = ev.target.value), 'モザイク：塗りつぶしの色')}
              />
              {FILL_SWATCHES.map((c) => (
                <button
                  key={c}
                  className={`redact-swatch${r.fillColor === c ? ' is-on' : ''}`}
                  style={{ background: c }}
                  title={c === '#000000' ? '黒' : c === '#ffffff' ? '白' : '灰色'}
                  onClick={() => change((e) => void (e.redact.fillColor = c), 'モザイク：塗りつぶしの色')}
                />
              ))}
            </div>
          )}
        </div>

        <div className="crop-section">
          <div className="crop-row">
            <span className="crop-label">ブラシ</span>
            <button className={`btn small${!brush.erase ? ' is-on' : ''}`} onClick={() => setBrush({ erase: false })}>
              塗る
            </button>
            <button className={`btn small${brush.erase ? ' is-on' : ''}`} onClick={() => setBrush({ erase: true })}>
              消しゴム
            </button>
          </div>
          <Slider
            spec={{ label: '大きさ（%）', min: 0.5, max: 50, step: 0.5, decimals: 1, defaultValue: 5 }}
            value={Math.round(brush.size * 1000) / 10}
            onChange={(v) => setBrush({ size: v / 100 })}
          />
        </div>

        <div className="panel-buttons spread">
          <span>
            <button
              className="btn small"
              disabled={!r.strokes.some((s) => s.kind === brush.kind)}
              onClick={() => change((e) => void (e.redact.strokes = e.redact.strokes.filter((s) => s.kind !== brush.kind)), `モザイク：${REDACT_KINDS.find((k) => k.id === brush.kind)!.label}を消す`)}
            >
              この効果を消す
            </button>
            <button className="btn small" disabled={!r.strokes.length} onClick={() => change((e) => void (e.redact.strokes = []), 'モザイクをすべて消す')}>
              すべて消す
            </button>
          </span>
          <button className="btn small primary" onClick={() => setView('edit')}>
            完了
          </button>
        </div>
      </div>
    </aside>
  );
}
