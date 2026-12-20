// 編集パネル
import { useState } from 'react';
import { ChevronRight, Ellipsis, Eye, Pipette } from 'lucide-react';
import {
  ALL_SLIDERS,
  BLUR_SLIDERS,
  DEFAULT_TUNING,
  GRAIN_SLIDERS,
  NOISE_SLIDERS,
  SHARPEN_SLIDERS,
  SOFT_FOCUS_SLIDERS,
  SOFT_FOCUS_TYPES,
  TUNING_LABELS,
  VIGNETTE_SLIDERS,
  type ParamKey,
  type SliderDef,
  type Tuning,
} from '../engine/params';
import { DEFAULT_EDIT, type EditSettings, type ItemId, type WbMode } from '../model/edit';
import { asShotTempTint, posToTemp, RAW_TEMP_MAX, RAW_TEMP_MIN, RAW_TINT_MAX, RAW_TINT_MIN, tempToPos, type RawColor } from '../engine/rawColor';
import { editActive, resetEdits } from '../state/editing';
import { getState, setState, useStore } from '../state/store';
import { Histogram } from './Histogram';
import { Slider, type SliderSpec } from './Slider';
import { applyAutoTone } from './viewer/autoTone';
import { applyAutoWb } from './viewer/whiteBalance';

type SectionId = 'light' | 'color' | 'effects' | 'detail';
type SliderKey = Exclude<ParamKey, 'monochrome' | 'softFocusType' | 'rawTemp' | 'rawTint'>;

/** この版では作らない機能（ボタンだけ置いて押せなくしておく） */
const NOT_IN_THIS_VERSION = 'この版では使えません';

const GROUP_OF: Record<SliderKey, SectionId> = {
  exposure: 'light',
  contrast: 'light',
  highlights: 'light',
  shadows: 'light',
  whites: 'light',
  blacks: 'light',
  temp: 'color',
  tint: 'color',
  vibrance: 'color',
  saturation: 'color',
  texture: 'effects',
  clarity: 'effects',
  dehaze: 'effects',
  vignetteAmount: 'effects',
  vignetteMidpoint: 'effects',
  vignetteRoundness: 'effects',
  vignetteFeather: 'effects',
  vignetteHighlights: 'effects',
  grainAmount: 'effects',
  grainSize: 'effects',
  grainRoughness: 'effects',
  softFocus: 'effects',
  softFocusSpread: 'effects',
  sharpenAmount: 'detail',
  sharpenRadius: 'detail',
  sharpenDetail: 'detail',
  sharpenMasking: 'detail',
  noiseLuminance: 'detail',
  noiseColor: 'detail',
  blur: 'detail',
  blurRadius: 'detail',
};

const SECTION_TITLE: Record<SectionId, string> = { light: 'ライト', color: 'カラー', effects: '効果', detail: 'ディテール' };

const CLIP: Partial<Record<ParamKey, 2 | 3>> = { exposure: 2, whites: 2, blacks: 3 };

function getVal(e: EditSettings, k: SliderKey): number {
  return (e[GROUP_OF[k]] as unknown as Record<string, number>)[k];
}

function itemOf(k: SliderKey): ItemId {
  if (k === 'temp' || k === 'tint') return 'wb';
  if (k.startsWith('vignette')) return 'vignette';
  if (k.startsWith('grain')) return 'grain';
  if (k.startsWith('softFocus')) return 'softFocus';
  if (k.startsWith('sharpen')) return 'sharpen';
  if (k.startsWith('noise')) return 'noise';
  if (k.startsWith('blur')) return 'blur';
  return k as ItemId;
}

function setParam(k: SliderKey, v: number, label: string, txn?: string) {
  editActive(
    (e) => {
      (e[GROUP_OF[k]] as unknown as Record<string, number>)[k] = v;
      if (k === 'temp' || k === 'tint') e.color.wbMode = 'custom';
    },
    label,
    itemOf(k),
    txn,
  );
}

/** RAW の色温度（K）・色かぶり補正を変える。撮影時のままから動かしたときは、もう一方は撮影時の値から始める */
function setRawWb(kind: 'temp' | 'tint', v: number, asShot: { temp: number; tint: number }, txn?: string) {
  editActive(
    (e) => {
      if (e.color.rawTemp === 0) {
        e.color.rawTemp = asShot.temp;
        e.color.rawTint = asShot.tint;
      }
      if (kind === 'temp') e.color.rawTemp = v;
      else e.color.rawTint = v;
      e.color.wbMode = 'custom';
    },
    kind === 'temp' ? '色温度' : '色かぶり補正',
    'wb',
    txn,
  );
}

/** RAW の色温度・色かぶり補正のスライダー（色温度はケルビン。目盛りはミレッドで等間隔） */
function RawWbSliders({ pid, e, raw }: { pid: string; e: EditSettings; raw: RawColor }) {
  const asShot = asShotTempTint(raw);
  const temp = e.color.rawTemp || asShot.temp;
  const tint = e.color.rawTemp ? e.color.rawTint : asShot.tint;
  const onlyActive = (fn: () => void) => getState().activeId === pid && fn();
  return (
    <>
      <Slider
        key={`${pid}:rawTemp`}
        spec={{
          label: '色温度',
          min: RAW_TEMP_MIN,
          max: RAW_TEMP_MAX,
          step: 50,
          decimals: 0,
          track: 'temp',
          defaultValue: asShot.temp,
          scale: { toPos: tempToPos, fromPos: posToTemp, posMin: 0, posMax: 1000 },
        }}
        value={temp}
        onChange={(v, txn) => onlyActive(() => setRawWb('temp', v, asShot, txn))}
      />
      <Slider
        key={`${pid}:rawTint`}
        spec={{ label: '色かぶり補正', min: RAW_TINT_MIN, max: RAW_TINT_MAX, step: 1, decimals: 0, track: 'tint', defaultValue: asShot.tint }}
        value={tint}
        onChange={(v, txn) => onlyActive(() => setRawWb('tint', v, asShot, txn))}
      />
    </>
  );
}

function resetSection(section: SectionId) {
  editActive(
    (e) => {
      if (section === 'light') e.light = { ...DEFAULT_EDIT.light };
      if (section === 'color') e.color = { ...DEFAULT_EDIT.color };
      if (section === 'effects') e.effects = { ...DEFAULT_EDIT.effects };
      if (section === 'detail') e.detail = { ...DEFAULT_EDIT.detail };
    },
    `${SECTION_TITLE[section]}をリセット`,
    null,
  );
}

function toggleMonochrome() {
  const s = getState();
  const p = s.activeId ? s.photos[s.activeId] : null;
  if (!p) return;
  const on = !p.edit.color.monochrome;
  editActive((e) => void (e.color.monochrome = on), on ? '白黒' : 'カラー', 'monochrome');
}

function SectionHead({ id, title, open, onToggle }: { id: SectionId; title: string; open: boolean; onToggle: () => void }) {
  const [menu, setMenu] = useState(false);
  const bypassOn = (on: boolean) => setState((s) => ({ bypass: { ...s.bypass, [id]: on } }));
  return (
    <header className="section-head" onClick={onToggle}>
      <ChevronRight size={14} className={`chev${open ? ' is-open' : ''}`} />
      <span className="section-title">{title}</span>
      <button
        className="icon-btn tiny"
        title="押している間、このセクションの補正を外して表示"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          e.stopPropagation();
          bypassOn(true);
        }}
        onPointerUp={() => bypassOn(false)}
        onPointerLeave={() => bypassOn(false)}
      >
        <Eye size={14} />
      </button>
      <span className="menu-anchor" onClick={(e) => e.stopPropagation()}>
        <button className="icon-btn tiny" title="メニュー" onClick={() => setMenu((m) => !m)}>
          <Ellipsis size={14} />
        </button>
        {menu && (
          <div className="menu-pop right" onMouseLeave={() => setMenu(false)}>
            <button
              className="menu-item"
              onClick={() => {
                setMenu(false);
                resetSection(id);
              }}
            >
              <span className="menu-label">{title}をリセット</span>
            </button>
          </div>
        )}
      </span>
    </header>
  );
}

export function EditPanel() {
  const active = useStore((s) => (s.activeId ? s.photos[s.activeId] : null));
  const selCount = useStore((s) => s.selection.length);
  const autoSync = useStore((s) => s.autoSync);
  const wbPicker = useStore((s) => s.wbPicker);
  const tuning = useStore((s) => s.tuning);
  const [open, setOpen] = useState<Record<string, boolean>>({
    light: true,
    color: true,
    effects: true,
    detail: true,
    dev: false,
    vignette: false,
    grain: false,
    softFocus: false,
    sharpen: false,
    blur: false,
  });
  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));

  if (!active) {
    return (
      <aside className="right-panel">
        <div className="panel-empty">写真を選んでください</div>
      </aside>
    );
  }
  const e = active.edit;
  const mono = e.color.monochrome;
  const pid = active.id;
  const sliderOf = (def: SliderDef, disabled?: boolean, title?: string, group?: string) => {
    const k = def.key as SliderKey;
    const spec: SliderSpec = { ...def, track: mono && def.track === 'sat' ? 'plain' : (def.track ?? 'plain'), clip: CLIP[k] };
    // 履歴の名前：詳細のスライダーは「周辺光量補正：ハイライト」のように何の項目か分かるようにする
    const label = group ? `${group}：${def.label}` : def.label;
    const el = (
      <Slider
        key={`${pid}:${k}`}
        spec={spec}
        value={getVal(e, k)}
        disabled={disabled}
        onChange={(v, txn) => getState().activeId === pid && setParam(k, v, label, txn)}
      />
    );
    return title ? (
      <div key={`${pid}:${k}`} title={title}>
        {el}
      </div>
    ) : (
      el
    );
  };
  const slider = (k: SliderKey, disabled?: boolean, title?: string) => sliderOf(ALL_SLIDERS.find((d) => d.key === k)!, disabled, title);
  /** 先頭のスライダーと、「>」で開く詳細のスライダー（周辺光量補正・粒子・シャープ・ぼかし） */
  const group = (id: string, defs: SliderDef[]) => (
    <div className="slider-group" key={id}>
      <button className="disclosure" title={open[id] ? '詳細を閉じる' : '詳細を開く'} onClick={() => toggle(id)}>
        <ChevronRight size={12} className={`chev${open[id] ? ' is-open' : ''}`} />
      </button>
      {sliderOf(defs[0])}
      {open[id] && <div className="sub-sliders">{defs.slice(1).map((d) => sliderOf(d, false, undefined, defs[0].label))}</div>}
    </div>
  );

  return (
    <aside className="right-panel">
      <div className="panel-scroll">
        <Histogram />
        <div className="panel-buttons">
          <button className="btn small" title="写真に合わせてライトと自然な彩度を自動で調整（Shift+A）" onClick={() => void applyAutoTone()}>
            自動
          </button>
          <button className={`btn small${mono ? ' is-on' : ''}`} title="白黒に切り替え" onClick={toggleMonochrome}>
            白黒
          </button>
        </div>

        <section className="panel-section">
          <SectionHead id="light" title="ライト" open={open.light} onToggle={() => toggle('light')} />
          {open.light && (
            <div className="section-body">
              {(['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] as SliderKey[]).map((k) => slider(k))}
              <button className="btn small block" disabled title={NOT_IN_THIS_VERSION}>
                カーブ
              </button>
            </div>
          )}
        </section>

        <section className="panel-section">
          <SectionHead id="color" title="カラー" open={open.color} onToggle={() => toggle('color')} />
          {open.color && (
            <div className="section-body">
              <div className="wb-row">
                <span className="wb-label">ホワイトバランス</span>
                <select
                  className="select small"
                  value={e.color.wbMode}
                  onChange={(ev) => {
                    const mode = ev.target.value as WbMode;
                    if (mode === 'auto') void applyAutoWb();
                    else if (mode === 'asShot')
                      editActive(
                        (x) => {
                          x.color.wbMode = 'asShot';
                          x.color.temp = 0;
                          x.color.tint = 0;
                          x.color.rawTemp = 0;
                          x.color.rawTint = 0;
                        },
                        'ホワイトバランス：撮影時の設定',
                        'wb',
                      );
                    else editActive((x) => void (x.color.wbMode = 'custom'), 'ホワイトバランス：カスタム', 'wb');
                  }}
                >
                  <option value="asShot">撮影時の設定</option>
                  <option value="auto">自動</option>
                  <option value="custom">カスタム</option>
                </select>
                <button
                  className={`icon-btn small${wbPicker ? ' is-on' : ''}`}
                  title="ホワイトバランス選択ツール（W）"
                  onClick={() => setState({ wbPicker: !wbPicker })}
                >
                  <Pipette size={15} />
                </button>
              </div>
              {active.raw ? (
                <RawWbSliders pid={pid} e={e} raw={active.raw} />
              ) : (
                <>
                  {slider('temp')}
                  {slider('tint')}
                </>
              )}
              {slider('vibrance', mono, mono ? '白黒では使えません' : undefined)}
              {slider('saturation', mono, mono ? '白黒では使えません' : undefined)}
              <div className="panel-buttons">
                <button className="btn small" disabled title={NOT_IN_THIS_VERSION}>
                  カラーミキサー
                </button>
                <button className="btn small" disabled title={NOT_IN_THIS_VERSION}>
                  カラーグレーディング
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="panel-section">
          <SectionHead id="effects" title="効果" open={open.effects} onToggle={() => toggle('effects')} />
          {open.effects && (
            <div className="section-body">
              {(['texture', 'clarity', 'dehaze'] as SliderKey[]).map((k) => slider(k))}
              <div className="slider-group" key="softFocus">
                <button className="disclosure" title={open.softFocus ? '詳細を閉じる' : '詳細を開く'} onClick={() => toggle('softFocus')}>
                  <ChevronRight size={12} className={`chev${open.softFocus ? ' is-open' : ''}`} />
                </button>
                {sliderOf(SOFT_FOCUS_SLIDERS[0])}
                {open.softFocus && (
                  <div className="sub-sliders">
                    <div className="wb-row">
                      <span className="wb-label">種類</span>
                      <select
                        className="select small"
                        value={e.effects.softFocusType}
                        onChange={(ev) => {
                          const t = Number(ev.target.value);
                          editActive((x) => void (x.effects.softFocusType = t), `ソフトフォーカス：${SOFT_FOCUS_TYPES[t]}`, 'softFocus');
                        }}
                      >
                        {SOFT_FOCUS_TYPES.map((name, i) => (
                          <option key={name} value={i}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>
                    {SOFT_FOCUS_SLIDERS.slice(1).map((d) => sliderOf(d, false, undefined, SOFT_FOCUS_SLIDERS[0].label))}
                  </div>
                )}
              </div>
              {group('vignette', VIGNETTE_SLIDERS)}
              {group('grain', GRAIN_SLIDERS)}
            </div>
          )}
        </section>

        <section className="panel-section">
          <SectionHead id="detail" title="ディテール" open={open.detail} onToggle={() => toggle('detail')} />
          {open.detail && (
            <div className="section-body">
              {group('sharpen', SHARPEN_SLIDERS)}
              {group('blur', BLUR_SLIDERS)}
              {NOISE_SLIDERS.map((d) => sliderOf(d))}
            </div>
          )}
        </section>

        <section className="panel-section dev">
          <header className="section-head" onClick={() => toggle('dev')}>
            <ChevronRight size={14} className={`chev${open.dev ? ' is-open' : ''}`} />
            <span className="section-title">開発用：効き方の内部定数</span>
          </header>
          {open.dev && <TuningEditor tuning={tuning} />}
        </section>
      </div>

      {selCount > 1 && (
        <div className="sync-bar">
          <button className="btn small" onClick={() => setState({ dialog: { kind: 'items', purpose: 'sync' } })}>
            同期…
          </button>
          <label className="switch" title="オンの間は、主写真で動かした項目が選択中のすべての写真に反映されます">
            <input type="checkbox" checked={autoSync} onChange={(ev) => setState({ autoSync: ev.target.checked })} />
            <span>自動同期</span>
          </label>
          <span className="dim">{selCount}枚選択中</span>
        </div>
      )}
      {selCount <= 1 && (
        <div className="sync-bar quiet">
          <button className="link-btn" onClick={() => resetEdits([active.id])}>
            編集をリセット
          </button>
        </div>
      )}
    </aside>
  );
}

function TuningEditor({ tuning }: { tuning: Tuning }) {
  return (
    <div className="section-body tuning">
      {(Object.keys(DEFAULT_TUNING) as (keyof Tuning)[]).map((k) => (
        <label key={k} className="tuning-row">
          <span>{TUNING_LABELS[k]}</span>
          <input
            type="number"
            step={k === 'gridSize' ? 64 : Math.abs(DEFAULT_TUNING[k]) < 0.01 ? 0.0001 : 0.01}
            value={tuning[k]}
            onChange={(ev) => {
              const v = Number(ev.target.value);
              if (!Number.isNaN(v)) setState({ tuning: { ...getState().tuning, [k]: v } });
            }}
          />
        </label>
      ))}
      <div className="panel-buttons">
        <button className="btn small" onClick={() => setState({ tuning: { ...DEFAULT_TUNING } })}>
          既定に戻す
        </button>
        <button className="btn small" onClick={() => navigator.clipboard.writeText(JSON.stringify(tuning, null, 2))}>
          今の値をコピー
        </button>
      </div>
    </div>
  );
}
