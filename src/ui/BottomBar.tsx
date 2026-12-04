// 下部バー
import { Columns2, Film, Flag, Image, LayoutGrid, Grid2x2, X } from 'lucide-react';
import { setView, setZoomLevel, zoomStepsAboveFit } from '../state/commands';
import { setFlag, setRating } from '../state/editing';
import { saveUiPrefs } from '../state/library';
import { setState, useStore, type FilterKey, type SortKey } from '../state/store';
import { FILMSTRIP_DEFAULT, FILMSTRIP_MAX, FILMSTRIP_MIN } from './Filmstrip';

export function BottomBar() {
  const view = useStore((s) => s.view);
  const active = useStore((s) => (s.activeId ? s.photos[s.activeId] : null));
  const filmstripOpen = useStore((s) => s.filmstripOpen);
  const gridSize = useStore((s) => s.gridSize);
  const filmstripSize = useStore((s) => s.filmstripSize);
  const sort = useStore((s) => s.sort);
  const filter = useStore((s) => s.filter);
  const zoom = useStore((s) => s.zoom);
  const fitZoom = useStore((s) => s.fitZoom);
  const compare = useStore((s) => s.compare);
  const before = useStore((s) => s.before);
  const has = useStore((s) => s.order.length > 0);
  const isGrid = view === 'grid' || view === 'squareGrid';

  return (
    <footer className="bottombar">
      <div className="bb-left">
        <button className={`icon-btn${view === 'grid' ? ' is-on' : ''}`} title="写真グリッド（G）" onClick={() => setView('grid')}>
          <LayoutGrid size={17} />
        </button>
        <button className={`icon-btn bb-opt-view${view === 'squareGrid' ? ' is-on' : ''}`} title="正方形グリッド（Shift+G）" onClick={() => setView('squareGrid')}>
          <Grid2x2 size={17} />
        </button>
        <button className={`icon-btn bb-opt-view${view === 'detail' ? ' is-on' : ''}`} title="詳細（D）" disabled={!has} onClick={() => setView('detail')}>
          <Image size={17} />
        </button>
        {!isGrid && (
          <button
            className={`icon-btn${filmstripOpen ? ' is-on' : ''}`}
            title="フィルムストリップ"
            onClick={() => {
              setState({ filmstripOpen: !filmstripOpen });
              saveUiPrefs();
            }}
          >
            <Film size={17} />
          </button>
        )}
      </div>

      <div className="bb-center">
        {active && (
          <>
            <button
              className={`icon-btn${active.flag === 'pick' ? ' is-on' : ''}`}
              title="採用（P）"
              onClick={() => setFlag(active.flag === 'pick' ? 'none' : 'pick')}
            >
              <Flag size={15} fill={active.flag === 'pick' ? 'currentColor' : 'none'} />
            </button>
            <button
              className={`icon-btn${active.flag === 'reject' ? ' is-on' : ''}`}
              title="除外（X）"
              onClick={() => setFlag(active.flag === 'reject' ? 'none' : 'reject')}
            >
              <X size={15} />
            </button>
            <span className="stars">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  className={`star${n <= active.rating ? ' is-on' : ''}`}
                  title={`星 ${n}（${n}）`}
                  onClick={() => setRating(active.rating === n ? 0 : n)}
                >
                  ★
                </button>
              ))}
            </span>
          </>
        )}
      </div>

      <div className="bb-right">
        {isGrid ? (
          <>
            <input
              type="range"
              className="range size-range"
              min={100}
              max={360}
              value={gridSize}
              title="サムネイルの大きさ"
              onChange={(e) => setState({ gridSize: Number(e.target.value) })}
              onMouseUp={saveUiPrefs}
            />
            <select
              className="select small bb-opt-select"
              value={sort}
              title="並べ替え"
              onChange={(e) => {
                setState({ sort: e.target.value as SortKey });
                saveUiPrefs();
              }}
            >
              <option value="order">読み込み順</option>
              <option value="takenAt">撮影日時</option>
              <option value="name">ファイル名</option>
            </select>
            <FilterSelect value={filter} />
          </>
        ) : (
          <>
            {filmstripOpen && (
              <input
                type="range"
                className="range size-range"
                min={FILMSTRIP_MIN}
                max={FILMSTRIP_MAX}
                value={filmstripSize}
                title="下のサムネイルの大きさ"
                onChange={(e) => setState({ filmstripSize: Number(e.target.value) })}
                onMouseUp={saveUiPrefs}
                onDoubleClick={() => {
                  setState({ filmstripSize: FILMSTRIP_DEFAULT });
                  saveUiPrefs();
                }}
              />
            )}
            <FilterSelect value={filter} />
            <ZoomSelect zoom={zoom} fit={fitZoom} />
            <button className={`icon-btn bb-opt-compare${compare ? ' is-on' : ''}`} title="補正前後を並べる（Y）" onClick={() => setState({ compare: !compare })}>
              <Columns2 size={17} />
            </button>
            <button className={`btn small${before ? ' is-on' : ''}`} title="補正前を表示（\）" onClick={() => setState({ before: !before })}>
              補正前
            </button>
          </>
        )}
      </div>
    </footer>
  );
}

function FilterSelect({ value }: { value: FilterKey }) {
  return (
    <select className="select small bb-opt-select" value={value} title="絞り込み" onChange={(e) => setState({ filter: e.target.value as FilterKey })}>
      <option value="all">すべて</option>
      <option value="pick">採用のみ</option>
      <option value="notRejected">除外以外</option>
      <option value="unedited">未補正</option>
    </select>
  );
}

/** 表示倍率（全体・全体表示より大きい 25%〜1600%）。ホイールや長押しドラッグで半端な倍率になったときは、その倍率も並べる */
function ZoomSelect({ zoom, fit }: { zoom: 'fit' | number; fit: number }) {
  const steps = zoomStepsAboveFit(fit);
  const levels = zoom === 'fit' || steps.some((v) => Math.abs(v - zoom) < 1e-6) ? steps : [...steps, zoom].sort((a, b) => a - b);
  return (
    <select
      className="select small zoom-select"
      value={String(zoom)}
      title="表示倍率（Z で全体 ⇔ 100%、Ctrl+＋／－・マウスホイール・長押ししてから左右にドラッグで拡大・縮小）"
      onChange={(e) => setZoomLevel(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
    >
      <option value="fit">全体</option>
      {levels.map((v) => (
        <option key={v} value={String(v)}>
          {Math.round(v * 100)}%
        </option>
      ))}
    </select>
  );
}
