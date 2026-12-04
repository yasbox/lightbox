// フィルムストリップ
import { useEffect, useRef } from 'react';
import { setActive } from '../state/editing';
import { saveUiPrefs } from '../state/library';
import { getState, setState, useStore, useVisibleIds } from '../state/store';
import { displayAspect, PhotoBadges } from './PhotoBadges';
import { openContextMenu } from './ContextMenu';
import { photoMenu } from './contextMenus';

/** サムネイルの高さの範囲（px） */
export const FILMSTRIP_MIN = 48;
export const FILMSTRIP_MAX = 220;
export const FILMSTRIP_DEFAULT = 80;

export function Filmstrip() {
  const ids = useVisibleIds();
  const photos = useStore((s) => s.photos);
  const thumbs = useStore((s) => s.thumbs);
  const missing = useStore((s) => s.missing);
  const broken = useStore((s) => s.broken);
  const selection = useStore((s) => s.selection);
  const activeId = useStore((s) => s.activeId);
  const size = useStore((s) => s.filmstripSize);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; size: number } | null>(null);

  useEffect(() => {
    ref.current?.querySelector('.film-item.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  const sel = new Set(selection);
  return (
    <div className="filmstrip-wrap" style={{ height: size + 16 }}>
      <div
        className="film-resize"
        title="ドラッグで大きさを変える（ダブルクリックで元の大きさ）"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          drag.current = { y: e.clientY, size: getState().filmstripSize };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          // 上へドラッグすると大きくなる
          const next = Math.round(Math.min(FILMSTRIP_MAX, Math.max(FILMSTRIP_MIN, d.size + d.y - e.clientY)));
          if (next !== getState().filmstripSize) setState({ filmstripSize: next });
        }}
        onPointerUp={() => {
          if (!drag.current) return;
          drag.current = null;
          saveUiPrefs();
        }}
        onDoubleClick={() => {
          setState({ filmstripSize: FILMSTRIP_DEFAULT });
          saveUiPrefs();
        }}
      />
      <div
        className="filmstrip"
        ref={ref}
        onWheel={(e) => {
          if (ref.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) ref.current.scrollLeft += e.deltaY;
        }}
      >
        {ids.map((id) => {
          const p = photos[id];
          if (!p) return null;
          return (
            <div
              key={id}
              className={`film-item${sel.has(id) ? ' is-selected' : ''}${id === activeId ? ' is-active' : ''}${
                p.flag === 'reject' ? ' is-rejected' : ''
              }`}
              style={{ width: Math.min(size * 1.8, Math.max(size * 0.6, displayAspect(p) * size)) }}
              title={p.name}
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                setActive(id, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'single');
              }}
              onContextMenu={(e) => openContextMenu(e, photoMenu(id, 'filmstrip'))}
            >
              {thumbs[id] ? <img src={thumbs[id]} alt="" draggable={false} /> : <span className="film-name">{p.name}</span>}
              <PhotoBadges photo={p} problem={missing[id] ? '元画像が見つかりません' : broken[id]} compact />
            </div>
          );
        })}
      </div>
    </div>
  );
}
