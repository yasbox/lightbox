// 切り抜きパネル
import { useRef } from 'react';
import { FlipHorizontal2, FlipVertical2, Lock, LockOpen, RotateCcw, RotateCw, Ruler } from 'lucide-react';
import { putSetting } from '../db/db';
import { DEFAULT_EDIT, type CropRect } from '../model/edit';
import { ASPECT_PRESETS, cropPixelSize, fitCrop, orientedSize } from '../model/geometry';
import { cancelCrop, commitCrop, setAspect } from '../state/commands';
import { flip, rotate, updateEdits } from '../state/editing';
import { saveUiPrefs } from '../state/library';
import { getState, setState, useStore, type CropGuide } from '../state/store';
import { Slider } from './Slider';

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

export function CropPanel() {
  const photo = useStore((s) => (s.activeId ? s.photos[s.activeId] : null));
  const customAspects = useStore((s) => s.customAspects);
  const guide = useStore((s) => s.cropGuide);
  const guideAlways = useStore((s) => s.cropGuideAlways);
  const straighten = useStore((s) => s.straighten);
  const angleStart = useRef<{ txn: string; crop: CropRect } | null>(null);
  if (!photo) return <aside className="right-panel" />;
  const g = photo.edit.geometry;
  const [w1, h1] = orientedSize(photo.width || 1, photo.height || 1, g.rotate90);
  const px = cropPixelSize(g.crop, w1, h1);
  const locked = g.aspect !== 'custom';
  const known = ASPECT_PRESETS.some((a) => a.value === g.aspect) || customAspects.includes(g.aspect);

  const addCustom = () => {
    const v = prompt('追加する縦横比を「幅:高さ」で入力してください（例: 1200:630）', '1200:630');
    if (!v) return;
    const m = /^\s*(\d+(?:\.\d+)?)\s*[:x×]\s*(\d+(?:\.\d+)?)\s*$/.exec(v);
    if (!m) return alert('「1200:630」のように入力してください');
    const aspect = `${m[1]}:${m[2]}`;
    const list = [...new Set([...customAspects, aspect])];
    setState({ customAspects: list });
    void putSetting('customAspects', list);
    setAspect(aspect);
  };

  return (
    <aside className="right-panel">
      <div className="panel-scroll">
        <div className="panel-title">切り抜き</div>
        <div className="crop-section">
          <div className="crop-row">
            <span className="crop-label">縦横比</span>
            <select
              className="select"
              value={known ? g.aspect : '__current'}
              onChange={(e) => (e.target.value === '__add' ? addCustom() : setAspect(e.target.value))}
            >
              {ASPECT_PRESETS.map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
              {customAspects.map((a) => (
                <option key={a} value={a}>
                  {a.replace(':', ' : ')}
                </option>
              ))}
              {!known && <option value="__current">{g.aspect.replace(':', ' : ')}</option>}
              <option value="__add">比率を追加…</option>
            </select>
            <button
              className={`icon-btn${locked ? ' is-on' : ''}`}
              title={locked ? '縦横比を固定中（クリックで解除）' : '縦横比を固定'}
              onClick={() => {
                if (locked) setAspect('custom', '縦横比の固定を解除');
                else {
                  const d = gcd(px.w, px.h) || 1;
                  setAspect(`${px.w / d}:${px.h / d}`, '縦横比を固定');
                }
              }}
            >
              {locked ? <Lock size={15} /> : <LockOpen size={15} />}
            </button>
          </div>
          <div className="crop-size">
            {px.w} × {px.h} px
          </div>
        </div>

        <div className="crop-section">
          <Slider
            key={photo.id}
            spec={{ label: '角度', min: -45, max: 45, step: 0.01, decimals: 2, track: 'plain' }}
            value={g.angle}
            onChange={(v, txn) => {
              if (getState().activeId !== photo.id) return; // 入力の途中で別の写真に移った
              const cur = getState().photos[photo.id].edit.geometry;
              if (!txn || angleStart.current?.txn !== txn) angleStart.current = { txn: txn ?? '', crop: { ...cur.crop } };
              const start = txn ? angleStart.current.crop : cur.crop;
              updateEdits(
                [photo.id],
                (e) => {
                  e.geometry.angle = v;
                  e.geometry.crop = fitCrop(start, w1, h1, v);
                  return e;
                },
                '角度',
                { txn },
              );
            }}
          />
          <div className="panel-buttons">
            <button className="btn small" disabled title="この版では使えません">
              自動
            </button>
            <button
              className={`btn small${straighten ? ' is-on' : ''}`}
              title="写真上で水平線や建物の縁に沿ってドラッグすると、その線が水平（または垂直）になります"
              onClick={() => setState({ straighten: !straighten })}
            >
              <Ruler size={14} /> 水平ツール
            </button>
          </div>
        </div>

        <div className="crop-section">
          <div className="crop-row">
            <span className="crop-label">回転・反転</span>
            <button className="icon-btn" title="左へ90度回転（Ctrl+[）" onClick={() => rotate(-1, [photo.id])}>
              <RotateCcw size={16} />
            </button>
            <button className="icon-btn" title="右へ90度回転（Ctrl+]）" onClick={() => rotate(1, [photo.id])}>
              <RotateCw size={16} />
            </button>
            <button className={`icon-btn${g.flipH ? ' is-on' : ''}`} title="左右反転" onClick={() => flip('h', [photo.id])}>
              <FlipHorizontal2 size={16} />
            </button>
            <button className={`icon-btn${g.flipV ? ' is-on' : ''}`} title="上下反転" onClick={() => flip('v', [photo.id])}>
              <FlipVertical2 size={16} />
            </button>
          </div>
          <div className="crop-row">
            <span className="crop-label">ガイド</span>
            <select
              className="select small"
              value={guide}
              onChange={(e) => {
                setState({ cropGuide: e.target.value as CropGuide });
                saveUiPrefs();
              }}
            >
              <option value="thirds">三分割</option>
              <option value="grid">格子</option>
              <option value="none">なし</option>
            </select>
            <label className="check">
              <input
                type="checkbox"
                checked={guideAlways}
                onChange={(e) => {
                  setState({ cropGuideAlways: e.target.checked });
                  saveUiPrefs();
                }}
              />
              常に表示
            </label>
          </div>
        </div>

        <div className="panel-buttons spread">
          <button
            className="btn small"
            onClick={() => updateEdits([photo.id], (e) => ({ ...e, geometry: { ...DEFAULT_EDIT.geometry, crop: { ...DEFAULT_EDIT.geometry.crop } } }), '切り抜きをリセット')}
          >
            リセット
          </button>
          <span>
            <button className="btn small" onClick={cancelCrop}>
              キャンセル
            </button>
            <button className="btn small primary" onClick={commitCrop}>
              完了
            </button>
          </span>
        </div>
        <p className="hint">枠の内側をドラッグで写真を移動、外側をドラッグで回転。Enter で確定、Esc で取り消し、X で縦横の入替、O でガイドの切替。</p>
      </div>
    </aside>
  );
}
