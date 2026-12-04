// 切り抜き表示の操作
// 枠は画面の中央に固定し、枠の内側をドラッグすると写真の方が動く。
// 枠の外側をドラッグすると回転、四隅と辺のハンドルで大きさを変える。
import { useRef, useState } from 'react';
import type { ViewInfo } from '../engine/view';
import type { CropRect, GeometrySettings } from '../model/edit';
import { aspectRatioOf, constrainCrop, fitCrop } from '../model/geometry';
import { newTxn, updateEdits } from '../state/editing';
import { getState, setState, useStore } from '../state/store';

export interface CropFreeze {
  k: number;
  left: number;
  top: number;
}

export interface CropLayout {
  /** 元画像テクスチャ 1px あたりの画面 px */
  k: number;
  canvas: { left: number; top: number; width: number; height: number };
  frame: { left: number; top: number; width: number; height: number };
}

const MARGIN = 48;

export function cropLayout(box: { w: number; h: number }, info: ViewInfo, freeze: CropFreeze | null, geom?: GeometrySettings): CropLayout {
  const g = geom ?? getState().photos[getState().activeId!].edit.geometry;
  const { w: W1, h: H1 } = info.oriented;
  const bb = info.cropPx;
  const c = g.crop;
  const cx = c.x * W1;
  const cy = c.y * H1;
  const cw = c.w * W1;
  const ch = c.h * H1;
  const k = freeze?.k ?? Math.max(0.01, Math.min((box.w - MARGIN * 2) / cw, (box.h - MARGIN * 2) / ch));
  const left = freeze?.left ?? box.w / 2 - (cx + cw / 2 - bb.x0) * k;
  const top = freeze?.top ?? box.h / 2 - (cy + ch / 2 - bb.y0) * k;
  return {
    k,
    canvas: { left, top, width: bb.w * k, height: bb.h * k },
    frame: { left: left + (cx - bb.x0) * k, top: top + (cy - bb.y0) * k, width: cw * k, height: ch * k },
  };
}

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

interface Drag {
  kind: 'move' | 'handle' | 'rotate' | 'line';
  handle?: Handle;
  x: number;
  y: number;
  start: CropRect;
  startAngle: number;
  startPointerAngle: number;
  cx: number;
  cy: number;
  k: number;
  txn: string;
}

export function CropOverlay({
  layout,
  info,
  setFreeze,
  photoId,
}: {
  layout: CropLayout;
  info: ViewInfo;
  setFreeze: (f: CropFreeze | null) => void;
  photoId: string;
}) {
  const geom = useStore((s) => s.photos[photoId]?.edit.geometry);
  const guide = useStore((s) => s.cropGuide);
  const guideAlways = useStore((s) => s.cropGuideAlways);
  const straighten = useStore((s) => s.straighten);
  const rootRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [mode, setMode] = useState<Drag['kind'] | null>(null);
  const [line, setLine] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  if (!geom) return null;
  const { w: W1, h: H1 } = info.oriented;
  const f = layout.frame;

  const setCrop = (crop: CropRect, angle: number | undefined, txn: string, label: string) =>
    updateEdits(
      [photoId],
      (e) => {
        e.geometry.crop = crop;
        if (angle !== undefined) e.geometry.angle = Math.round(angle * 100) / 100;
        return e;
      },
      label,
      { txn },
    );

  const local = (e: React.PointerEvent) => {
    const r = rootRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: React.PointerEvent, handle?: Handle) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = local(e);
    const fcx = f.left + f.width / 2;
    const fcy = f.top + f.height / 2;
    let kind: Drag['kind'];
    if (straighten) kind = 'line';
    else if (handle) kind = 'handle';
    else if (p.x >= f.left && p.x <= f.left + f.width && p.y >= f.top && p.y <= f.top + f.height) kind = 'move';
    else kind = 'rotate';
    drag.current = {
      kind,
      handle,
      x: p.x,
      y: p.y,
      start: { ...geom.crop },
      startAngle: geom.angle,
      startPointerAngle: Math.atan2(p.y - fcy, p.x - fcx),
      cx: fcx,
      cy: fcy,
      k: layout.k,
      txn: newTxn(),
    };
    if (kind === 'handle') setFreeze({ k: layout.k, left: layout.canvas.left, top: layout.canvas.top });
    if (kind === 'line') setLine({ x1: p.x, y1: p.y, x2: p.x, y2: p.y });
    setMode(kind);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = local(e);
    const cur = getState().photos[photoId].edit.geometry;
    if (d.kind === 'line') {
      setLine({ x1: d.x, y1: d.y, x2: p.x, y2: p.y });
      return;
    }
    if (d.kind === 'move') {
      // 写真を指の動きに合わせて動かす＝切り抜き範囲は逆向きに動く
      const next = { ...d.start, x: d.start.x - (p.x - d.x) / (d.k * W1), y: d.start.y - (p.y - d.y) / (d.k * H1) };
      setCrop(constrainCrop(cur.crop, next, W1, H1, cur.angle), undefined, d.txn, '切り抜き範囲');
      return;
    }
    if (d.kind === 'rotate') {
      const a = Math.atan2(p.y - d.cy, p.x - d.cx);
      let angle = d.startAngle + ((a - d.startPointerAngle) * 180) / Math.PI;
      angle = Math.max(-45, Math.min(45, angle));
      setCrop(fitCrop(d.start, W1, H1, angle), angle, d.txn, '角度');
      return;
    }
    // ハンドル：対辺を固定して大きさを変える
    const h = d.handle!;
    const dx = (p.x - d.x) / d.k;
    const dy = (p.y - d.y) / d.k;
    let x0 = d.start.x * W1;
    let y0 = d.start.y * H1;
    let x1 = (d.start.x + d.start.w) * W1;
    let y1 = (d.start.y + d.start.h) * H1;
    if (h.includes('w')) x0 += dx;
    if (h.includes('e')) x1 += dx;
    if (h.includes('n')) y0 += dy;
    if (h.includes('s')) y1 += dy;
    const min = 24 / d.k;
    if (x1 - x0 < min) h.includes('w') ? (x0 = x1 - min) : (x1 = x0 + min);
    if (y1 - y0 < min) h.includes('n') ? (y0 = y1 - min) : (y1 = y0 + min);
    let ratio = aspectRatioOf(cur.aspect, W1, H1);
    if (!ratio && e.shiftKey) ratio = (d.start.w * W1) / (d.start.h * H1);
    if (ratio) {
      let w = x1 - x0;
      let hh = y1 - y0;
      if (h === 'n' || h === 's') w = hh * ratio;
      else if (h === 'e' || h === 'w') hh = w / ratio;
      else if (w / hh > ratio) hh = w / ratio;
      else w = hh * ratio;
      if (h === 'n' || h === 's') {
        const c = (x0 + x1) / 2;
        x0 = c - w / 2;
        x1 = c + w / 2;
      } else if (h.includes('w')) x0 = x1 - w;
      else x1 = x0 + w;
      if (h === 'e' || h === 'w') {
        const c = (y0 + y1) / 2;
        y0 = c - hh / 2;
        y1 = c + hh / 2;
      } else if (h.includes('n')) y0 = y1 - hh;
      else y1 = y0 + hh;
    }
    const next = { x: x0 / W1, y: y0 / H1, w: (x1 - x0) / W1, h: (y1 - y0) / H1 };
    setCrop(constrainCrop(cur.crop, next, W1, H1, cur.angle), undefined, d.txn, '切り抜き範囲');
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setMode(null);
    if (!d) return;
    if (d.kind === 'handle') setFreeze(null);
    if (d.kind === 'line' && line) {
      // 引いた線が水平（または垂直）になるよう角度を変える
      let phi = (Math.atan2(line.y2 - line.y1, line.x2 - line.x1) * 180) / Math.PI;
      if (Math.hypot(line.x2 - line.x1, line.y2 - line.y1) > 8) {
        if (phi > 90) phi -= 180;
        if (phi < -90) phi += 180;
        if (Math.abs(phi) > 45) phi -= Math.sign(phi) * 90;
        const cur = getState().photos[photoId].edit.geometry;
        const angle = Math.max(-45, Math.min(45, cur.angle - phi));
        setCrop(fitCrop(cur.crop, W1, H1, angle), angle, newTxn(), '水平ツール');
      }
      setLine(null);
      setState({ straighten: false });
    }
  };

  const showGuide = guide !== 'none' && (guideAlways || mode === 'move' || mode === 'handle');
  const lines = mode === 'rotate' ? 9 : guide === 'grid' ? 6 : 3;

  return (
    <div
      ref={rootRef}
      className={`crop-overlay${straighten ? ' is-straighten' : ''}${mode === 'rotate' ? ' is-rotating' : ''}`}
      onPointerDown={(e) => onDown(e)}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <div className={`crop-frame${mode ? ' is-dragging' : ''}`} style={{ left: f.left, top: f.top, width: f.width, height: f.height }}>
        {(showGuide || mode === 'rotate') && (
          <svg className="crop-guides" width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100">
            {Array.from({ length: lines - 1 }, (_, i) => {
              const v = ((i + 1) * 100) / lines;
              return (
                <g key={i}>
                  <line x1={v} y1={0} x2={v} y2={100} vectorEffect="non-scaling-stroke" />
                  <line x1={0} y1={v} x2={100} y2={v} vectorEffect="non-scaling-stroke" />
                </g>
              );
            })}
          </svg>
        )}
        {!straighten &&
          HANDLES.map((h) => (
            <div key={h} className={`crop-handle h-${h}`} onPointerDown={(e) => onDown(e, h)} />
          ))}
      </div>
      {line && (
        <svg className="straighten-line">
          <line x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} />
        </svg>
      )}
    </div>
  );
}
