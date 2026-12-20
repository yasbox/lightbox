// グリッド表示（写真グリッド G ／ 正方形グリッド Shift+G）
import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, ImagePlus } from 'lucide-react';
import { cmdAddPhotos, cmdOpenFolder, setView } from '../state/commands';
import { setActive } from '../state/editing';
import { useStore, useVisibleIds } from '../state/store';
import { displayAspect, PhotoBadges } from './PhotoBadges';
import { openContextMenu } from './ContextMenu';
import { gridBackgroundMenu, photoMenu } from './contextMenus';

const GAP = 6;

export function GridView({ fileInput }: { fileInput: React.RefObject<HTMLInputElement | null> }) {
  const ids = useVisibleIds();
  const photos = useStore((s) => s.photos);
  const thumbs = useStore((s) => s.thumbs);
  const missing = useStore((s) => s.missing);
  const broken = useStore((s) => s.broken);
  const selection = useStore((s) => s.selection);
  const activeId = useStore((s) => s.activeId);
  const size = useStore((s) => s.gridSize);
  const square = useStore((s) => s.view === 'squareGrid');
  const total = useStore((s) => s.order.length);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth - 24));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 行ごとに高さを揃えて並べる（写真グリッド）
  const rows = useMemo(() => {
    if (square) return [];
    const out: { ids: string[]; h: number }[] = [];
    let cur: string[] = [];
    let sum = 0;
    for (const id of ids) {
      const a = photos[id] ? displayAspect(photos[id]) : 1.5;
      cur.push(id);
      sum += a;
      const rowW = sum * size + GAP * (cur.length - 1);
      if (rowW >= width) {
        out.push({ ids: cur, h: (width - GAP * (cur.length - 1)) / sum });
        cur = [];
        sum = 0;
      }
    }
    if (cur.length) out.push({ ids: cur, h: size });
    return out;
  }, [ids, photos, size, width, square]);

  useEffect(() => {
    ref.current?.querySelector('.grid-cell.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const sel = new Set(selection);
  const cell = (id: string, style: React.CSSProperties) => {
    const p = photos[id];
    if (!p) return null;
    return (
      <div
        key={id}
        className={`grid-cell${sel.has(id) ? ' is-selected' : ''}${id === activeId ? ' is-active' : ''}${
          p.flag === 'reject' ? ' is-rejected' : ''
        }`}
        style={style}
        title={p.name}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          setActive(id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single');
        }}
        onDoubleClick={() => setView('edit')}
        onContextMenu={(e) => openContextMenu(e, photoMenu(id, 'grid'))}
      >
        {thumbs[id] ? (
          <img src={thumbs[id]} alt="" draggable={false} />
        ) : (
          <div className="thumb-placeholder">{p.name}</div>
        )}
        <PhotoBadges photo={p} problem={missing[id] ? '元画像が見つかりません' : broken[id]} />
      </div>
    );
  };

  if (!total) {
    return (
      <div className="grid-view" ref={ref}>
        <div className="empty-state">
          <h2>写真を読み込んでください</h2>
          <p className="dim">フォルダや写真をこの画面へドラッグ＆ドロップしても読み込めます</p>
          <div className="empty-actions">
            <button className="btn primary big" onClick={() => void cmdOpenFolder()}>
              <FolderOpen size={16} /> フォルダを開く
            </button>
            <button className="btn big" onClick={() => void cmdAddPhotos(fileInput.current)}>
              <ImagePlus size={16} /> 写真を追加
            </button>
          </div>
          <p className="dim small">JPEG・PNG・WebP・AVIF・TIFF・RAW に対応。元画像は書き換えません。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="grid-view" ref={ref} onContextMenu={(e) => openContextMenu(e, gridBackgroundMenu(fileInput.current))}>
      {square ? (
        <div className="square-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))` }}>
          {ids.map((id) => cell(id, { aspectRatio: '1' }))}
        </div>
      ) : (
        rows.map((r, i) => (
          <div key={i} className="grid-row" style={{ height: r.h }}>
            {r.ids.map((id) => cell(id, { width: (photos[id] ? displayAspect(photos[id]) : 1.5) * r.h }))}
          </div>
        ))
      )}
      {!ids.length && <div className="empty-state"><p className="dim">絞り込みに一致する写真がありません</p></div>}
    </div>
  );
}
