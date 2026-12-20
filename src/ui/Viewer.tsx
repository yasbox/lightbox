// 写真表示。詳細・編集・切り抜き表示で使う
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { LoaderCircle, AlertTriangle } from 'lucide-react';
import { Renderer, type ClipMode } from '../engine/Renderer';
import type { ViewInfo, ViewSpec } from '../engine/view';
import { cloneEdit, DEFAULT_EDIT, toEngineParams, withoutTone, type EditSettings } from '../model/edit';
import { errMsg, getState, setState, useStore, visibleIds } from '../state/store';
import { CropOverlay, cropLayout, type CropFreeze } from './CropOverlay';
import { histogramDue, scheduleHistogram } from './viewer/histogram';
import { getCachedPreview, getFullRes, getPreview, type Preview } from './viewer/previewCache';
import { applyWbPick } from './viewer/whiteBalance';
import { editActive } from '../state/editing';
import type { RedactStroke } from '../model/redact';
import { openContextMenu } from './ContextMenu';
import { viewerMenu } from './contextMenus';
import { ZOOM_MAX, ZOOM_STEPS, zoomStepsAboveFit } from '../state/commands';

/** 拡大表示で、見える範囲の周りに余分に描く幅（元画像の px）。端でもノイズ軽減・シャープなどが書き出しと同じになるように */
const ZOOM_MARGIN = 48;
/** 長押しと見なすまでの時間（ms）。その後の左右のドラッグで拡大・縮小する */
const HOLD_MS = 350;
/** 長押し後のドラッグで、倍率が 2 倍になる横の移動量（CSS px） */
const SCRUB_PX_PER_DOUBLING = 250;
/** マウスホイール 1 目盛り（deltaY 100）で約 1.19 倍（4 目盛りで 2 倍） */
const WHEEL_K = Math.LN2 / 4 / 100;
/** タッチパッドのピンチ（Ctrl 付きのホイールとして届く）は値が小さいので強めに */
const PINCH_K = 0.01;

/**
 * 拡大・縮小表示の描き方。テクスチャ（元画像か縮小版）の画素のまま描いた見える範囲を CSS で拡大・縮小して見せる
 * （拡大では書き出しと同じ画素を拡大して見せ、200%以上は画素をぼかさずに四角のまま見せる）
 */
interface ZoomLayout {
  z: number;
  /** キャンバスの表示の大きさ（CSS px） */
  w: number;
  h: number;
  /** 余白の分だけ写真をずらす量（CSS px） */
  shiftX: number;
  shiftY: number;
}

function zoomStyle(l: ZoomLayout): React.CSSProperties {
  return {
    width: l.w,
    height: l.h,
    maxWidth: 'none',
    maxHeight: 'none',
    flex: 'none',
    transform: `translate(${l.shiftX}px, ${l.shiftY}px)`,
    imageRendering: l.z >= 2 ? 'pixelated' : 'auto',
  };
}

/** 描いた直後に大きさと位置を合わせる（React の再描画を待つと、ドラッグ中に 1 コマずれて揺れるため） */
function applyZoomStyle(c: HTMLCanvasElement | null, l: ZoomLayout) {
  if (!c) return;
  Object.assign(c.style, {
    width: `${l.w}px`,
    height: `${l.h}px`,
    maxWidth: 'none',
    maxHeight: 'none',
    flex: 'none',
    transform: `translate(${l.shiftX}px, ${l.shiftY}px)`,
    imageRendering: l.z >= 2 ? 'pixelated' : 'auto',
  });
}

const sameLayout = (a: ZoomLayout | null, b: ZoomLayout) => !!a && a.z === b.z && a.w === b.w && a.h === b.h && a.shiftX === b.shiftX && a.shiftY === b.shiftY;

/** 倍率メニューの値（50%・200% など）に近い倍率はちょうどの値にそろえる。全体表示の倍率以下は全体表示 */
function normalizeZoom(z: number, fit: number): 'fit' | number {
  if (z <= fit * 1.005) return 'fit';
  const near = ZOOM_STEPS.find((v) => v > fit * 1.01 && Math.abs(Math.log2(z / v)) < 0.03);
  return Math.min(ZOOM_MAX, near ?? z);
}

/** 拡大の基準にする点：写真の上の位置（切り抜き範囲に対する割合）と、枠の中心からのずれ（CSS px） */
interface Anchor {
  u: number;
  v: number;
  offX: number;
  offY: number;
  paneW: number;
  paneH: number;
}

interface Press {
  x: number;
  y: number;
  /** press：押しただけ、pan：拡大中のドラッグ、drag：全体表示でのドラッグ（何もしない）、scrub：長押し後のドラッグで拡大・縮小 */
  mode: 'press' | 'pan' | 'drag' | 'scrub';
  /** 押したときの表示の中心と倍率（0 は全体表示） */
  cx: number;
  cy: number;
  z: number;
  pane: HTMLElement;
  timer: number;
  s0: number;
  anchor: Anchor | null;
}

function effectiveEdit(s: ReturnType<typeof getState>, edit: EditSettings): EditSettings {
  let e = s.view === 'crop' ? edit : s.previewEdit ?? edit;
  if (s.before) return withoutTone(e);
  if (s.bypass.light || s.bypass.color || s.bypass.effects || s.bypass.detail) {
    e = cloneEdit(e);
    if (s.bypass.light) e.light = { ...DEFAULT_EDIT.light };
    if (s.bypass.color) e.color = { ...DEFAULT_EDIT.color };
    if (s.bypass.effects) e.effects = { ...DEFAULT_EDIT.effects };
    if (s.bypass.detail) e.detail = { ...DEFAULT_EDIT.detail };
  }
  return e;
}

export function Viewer() {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const sourceKey = useRef('');
  const previewRef = useRef<Preview | null>(null);
  const rafRef = useRef(0);
  const [info, setInfo] = useState<ViewInfo | null>(null);
  const [shownId, setShownId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [box, setBox] = useState({ w: 800, h: 600 });
  const [freeze, setFreeze] = useState<CropFreeze | null>(null);
  const [glEpoch, setGlEpoch] = useState(0);
  const pressRef = useRef<Press | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  // モザイク：塗っている途中の筆、Space を押しているか、ブラシの円の位置（画面）と直径
  const strokeRef = useRef<{ pid: string; stroke: RedactStroke; frame: number } | null>(null);
  const spaceRef = useRef(false);
  const [brushAt, setBrushAt] = useState<{ x: number; y: number; d: number } | null>(null);
  const redactErase = useStore((st) => st.redactBrush.erase);
  const [, setSpace] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === ' ' && !spaceRef.current) {
        spaceRef.current = true;
        setSpace(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        spaceRef.current = false;
        setSpace(false);
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);
  /** 直前に描いた結果（スポイトはこれで座標を戻す。info は大きさが変わったときだけ更新するため反転などに追いつかない） */
  const lastViewRef = useRef<ViewInfo | null>(null);
  /** 拡大表示の描き方（直前に描いたもの） */
  const [zoomLayout, setZoomLayout] = useState<ZoomLayout | null>(null);

  const activeId = useStore((s) => s.activeId);
  const view = useStore((s) => s.view);
  const zoom = useStore((s) => s.zoom);
  const compare = useStore((s) => s.compare && s.view !== 'crop');
  const before = useStore((s) => s.before);
  const wbPicker = useStore((s) => s.wbPicker);
  const missing = useStore((s) => (s.activeId ? !!s.missing[s.activeId] : false));
  const edit = useStore((s) => (s.activeId ? s.photos[s.activeId]?.edit : undefined));
  const renderDeps = useStore(useShallow((s) => [
    s.previewEdit,
    s.before,
    s.compare,
    s.bypass,
    s.clipWarn,
    s.clipPreview,
    s.view,
    s.zoom,
    s.zoomCenter,
    s.tuning,
  ]));

  useEffect(() => {
    const canvas = canvasRef.current!;
    const create = () => {
      try {
        rendererRef.current = new Renderer(canvas, { preserveDrawingBuffer: true });
        setFatal(null);
      } catch (e) {
        setFatal(errMsg(e));
      }
    };
    create();
    // スリープ復帰などで GPU の状態が失われたら、作り直して表示を戻す
    const onRestored = () => {
      create();
      sourceKey.current = '';
      setGlEpoch((n) => n + 1);
    };
    canvas.addEventListener('webglcontextrestored', onRestored);
    const el = containerRef.current!;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      canvas.removeEventListener('webglcontextrestored', onRestored);
      rendererRef.current?.dispose();
      rendererRef.current = null;
      sourceKey.current = '';
    };
  }, []);

  /** 今の状態で描く */
  const draw = useCallback(() => {
    const r = rendererRef.current;
    const s = getState();
    const id = s.activeId;
    if (!r || !id || !r.hasImage() || !sourceKey.current.startsWith(id + ':')) return;
    const photo = s.photos[id];
    if (!photo) return;
    r.tuning = s.tuning;
    const eff = effectiveEdit(s, photo.edit);
    const geom = eff.geometry;
    let spec: ViewSpec = { mode: s.view === 'crop' ? 'bbox' : 'crop' };
    const dpr = window.devicePixelRatio || 1;
    let plan: { z: number; k: number; fx: number; fy: number; x0: number; y0: number; cw: number; ch: number } | null = null;
    if (s.zoom !== 'fit' && s.view !== 'crop') {
      // 今のテクスチャ（縮小版か元画像）の 1px を画面の何 px で見せるか。縮小版で足りる倍率なら縮小版のまま描く
      const pvz = previewRef.current;
      const texScale = pvz ? Math.min(1, Math.max(r.srcW, r.srcH) / Math.max(pvz.originalWidth, pvz.originalHeight)) : 1;
      const z = s.zoom / texScale;
      const crop = r.view(geom, { mode: 'crop' }).cropPx;
      // 比較表示では片側の枠の大きさで決める
      const el = s.compare && canvasRef.current?.parentElement ? canvasRef.current.parentElement : containerRef.current!;
      const fx = Math.min(1, (el.clientWidth * dpr) / (crop.w * z));
      const fy = Math.min(1, (el.clientHeight * dpr) / (crop.h * z));
      const x0 = Math.min(1 - fx, Math.max(0, s.zoomCenter.x - fx / 2));
      const y0 = Math.min(1 - fy, Math.max(0, s.zoomCenter.y - fy / 2));
      // 周りに余白を付けて元画像の画素のまま描き（余白は枠の外に隠れる）、見える範囲が中央に来るようにずらす
      const ex0 = Math.max(0, x0 - ZOOM_MARGIN / crop.w);
      const ey0 = Math.max(0, y0 - ZOOM_MARGIN / crop.h);
      const ex1 = Math.min(1, x0 + fx + ZOOM_MARGIN / crop.w);
      const ey1 = Math.min(1, y0 + fy + ZOOM_MARGIN / crop.h);
      // テクスチャの画素のまま描いて CSS で拡大・縮小する（縮小は全体表示と同じくブラウザに任せる。描くときに縮小すると細かい模様がモアレになるため）。
      // 100%未満では縮小版で足りる倍率なら縮小版を使うので、描く大きさは全体表示と同じくらいまでに収まる
      const k = 1;
      spec = { mode: 'crop', win: { x0: ex0, y0: ey0, x1: ex1, y1: ey1 }, outScale: k };
      plan = { z, k, fx, fy, x0, y0, cw: crop.w, ch: crop.h };
    }
    const clipMode = (s.clipPreview || (s.clipWarn ? 1 : 0)) as ClipMode;
    const pv = previewRef.current;
    const srcScale = pv ? Math.min(1, Math.max(r.srcW, r.srcH) / Math.max(pv.originalWidth, pv.originalHeight)) : 1;
    if (s.compare && s.view !== 'crop' && beforeRef.current) {
      r.render(toEngineParams(withoutTone(eff)), geom, spec, { srcScale, redact: eff.redact });
      const bc = beforeRef.current;
      bc.width = r.canvas.width;
      bc.height = r.canvas.height;
      bc.getContext('2d')!.drawImage(r.canvas as HTMLCanvasElement, 0, 0);
    }
    // 白飛び・黒つぶれの表示中は、ヒストグラムを表示用の色で数えないよう、先に通常の描画から数える
    const histNow = clipMode !== 0 && histogramDue();
    if (histNow) {
      r.render(toEngineParams(eff), geom, spec, { srcScale, redact: eff.redact });
      scheduleHistogram(canvasRef.current!);
    }
    const v = r.render(toEngineParams(eff), geom, spec, { clipMode, srcScale, redact: eff.redact });
    if (v && plan) {
      // 描いた範囲は整数の画素に合わせてあるので、実際の範囲からずらす量を求める（高倍率ではずれが目立つため）
      const layout: ZoomLayout = {
        z: plan.z,
        w: (v.outW * (plan.z / plan.k)) / dpr,
        h: (v.outH * (plan.z / plan.k)) / dpr,
        shiftX: (((v.win.x0 + v.win.x1) / 2 - (plan.x0 + plan.fx / 2)) * plan.cw * plan.z) / dpr,
        shiftY: (((v.win.y0 + v.win.y1) / 2 - (plan.y0 + plan.fy / 2)) * plan.ch * plan.z) / dpr,
      };
      applyZoomStyle(canvasRef.current, layout);
      if (s.compare) applyZoomStyle(beforeRef.current, layout);
      setZoomLayout((old) => (sameLayout(old, layout) ? old : layout));
    } else if (v) {
      setZoomLayout((old) => (old ? null : old));
    }
    if (v) {
      lastViewRef.current = v;
      setInfo((old) => (old && old.outW === v.outW && old.outH === v.outH && sameWin(old, v) ? old : v));
      if (clipMode === 0) scheduleHistogram(canvasRef.current!);
      else if (!histNow) scheduleHistogram(canvasRef.current!, () => requestDrawRef.current());
    }
  }, []);
  const requestDrawRef = useRef<() => void>(() => {});

  const requestDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      draw();
    });
  }, [draw]);
  requestDrawRef.current = requestDraw;

  // 写真・表示倍率が変わったら元画像を用意する
  useEffect(() => {
    const r = rendererRef.current;
    if (!r || !activeId) return;
    let alive = true;
    // 元画像が要るのは、縮小版では画素が足りない倍率のときだけ
    const pvc = getCachedPreview(activeId);
    const ps = pvc ? Math.min(1, Math.max(pvc.w, pvc.h) / Math.max(pvc.originalWidth, pvc.originalHeight)) : 0.5;
    const wantFull = zoom !== 'fit' && view !== 'crop' && zoom > ps * 1.01;
    const key = `${activeId}:${wantFull ? 'full' : 'prev'}`;
    if (key === sourceKey.current) return;
    setError(null);
    const cached = getCachedPreview(activeId);
    if (!cached || wantFull) setLoading(true);
    (async () => {
      try {
        const p = await getPreview(activeId);
        if (!alive) return;
        previewRef.current = p;
        const src = wantFull ? await getFullRes(activeId) : { bitmap: p.bitmap, raw: p.raw };
        if (!alive) return;
        r.airlight = p.airlight;
        if (src.raw) r.setRawSource(src.raw);
        else r.setSource(src.bitmap, src.bitmap.width, src.bitmap.height);
        sourceKey.current = key;
        setShownId(activeId);
        setLoading(false);
        draw();
        // 前後1枚を先読みする
        const vis = visibleIds(getState());
        const i = vis.indexOf(activeId);
        for (const n of [vis[i + 1], vis[i - 1]]) if (n) void getPreview(n).catch(() => {});
      } catch (e) {
        if (!alive) return;
        setLoading(false);
        setError(errMsg(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [activeId, zoom, view, draw, glEpoch]);

  useEffect(() => {
    requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit, box, compare, requestDraw, ...renderDeps]);

  // 表示の大きさ（全体表示・拡大・切り抜き）
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  let canvasStyle: React.CSSProperties = {};
  let layout = null;
  const zoomShown = zoom !== 'fit' && !!info && !!zoomLayout;
  if (view === 'crop' && info && edit) {
    layout = cropLayout(box, info, freeze, edit.geometry);
    canvasStyle = { position: 'absolute', left: layout.canvas.left, top: layout.canvas.top, width: layout.canvas.width, height: layout.canvas.height, maxWidth: 'none', maxHeight: 'none' };
  } else if (zoomShown) {
    canvasStyle = zoomStyle(zoomLayout!);
  }

  // 全体表示の倍率（元画像の 1px を画面の何 px で見せているか）を求めて覚える。縮小・拡大はこれより小さくしない
  useEffect(() => {
    const r = rendererRef.current;
    const pv = previewRef.current;
    const pane = canvasRef.current?.parentElement;
    const s = getState();
    const photo = s.activeId ? s.photos[s.activeId] : null;
    if (!r || !pv || !pane || !photo || !r.hasImage()) return;
    const ps = Math.min(1, Math.max(pv.w, pv.h) / Math.max(pv.originalWidth, pv.originalHeight));
    const c = r.view(effectiveEdit(s, photo.edit).geometry, { mode: 'crop' }).cropPx;
    const k = Math.max(pv.originalWidth, pv.originalHeight) / Math.max(r.srcW, r.srcH);
    const cw = c.w * k;
    const ch = c.h * k;
    // 全体表示のキャンバスは縮小版の大きさ（CSS px）を上限に、枠（余白 16px）に収まるように縮めて見せている
    const dispW = Math.min(Math.max(1, pane.clientWidth - 32), Math.max(1, pane.clientHeight - 32) * (cw / ch), cw * ps);
    const fit = (dispW * (window.devicePixelRatio || 1)) / cw;
    if (Math.abs(fit - s.fitZoom) > s.fitZoom * 0.005) setState({ fitZoom: fit });
  }, [box, compare, info, shownId, edit]);

  /** 元画像での切り抜き範囲の大きさ（全体表示中は縮小版を描いているので、元の大きさに直す） */
  const fullCrop = (): { w: number; h: number } | null => {
    const r = rendererRef.current;
    const s = getState();
    const photo = s.activeId ? s.photos[s.activeId] : null;
    if (!r || !photo || !r.hasImage()) return null;
    const c = r.view(effectiveEdit(s, photo.edit).geometry, { mode: 'crop' }).cropPx;
    const pv = previewRef.current;
    const k = sourceKey.current.endsWith(':full') || !pv ? 1 : Math.max(pv.originalWidth, pv.originalHeight) / Math.max(r.srcW, r.srcH);
    return { w: c.w * k, h: c.h * k };
  };

  /** 画面の点が写真のどこにあたるか（拡大・縮小しても、この点がマウスの下に残るようにする） */
  const anchorAt = (clientX: number, clientY: number, pane: HTMLElement): Anchor | null => {
    const s = getState();
    const c = fullCrop();
    if (!c) return null;
    const pr = pane.getBoundingClientRect();
    const offX = clientX - (pr.left + pr.width / 2);
    const offY = clientY - (pr.top + pr.height / 2);
    let u: number;
    let v: number;
    // 全体表示のときだけ、表示中のキャンバスの位置から求める（拡大・縮小中は縮小版を描いていても、倍率と中心から求める）
    if (s.zoom === 'fit') {
      const rect = (pane.querySelector('canvas') ?? canvasRef.current!).getBoundingClientRect();
      u = clamp((clientX - rect.left) / rect.width, 0, 1);
      v = clamp((clientY - rect.top) / rect.height, 0, 1);
    } else {
      // 描き終わる前に続けて動かしても基準がずれないよう、描いた結果ではなく今の倍率と中心から求める
      const z = s.zoom;
      const fx = Math.min(1, (pr.width * dpr) / (c.w * z));
      const fy = Math.min(1, (pr.height * dpr) / (c.h * z));
      u = clamp(s.zoomCenter.x, fx / 2, 1 - fx / 2) + (offX * dpr) / (c.w * z);
      v = clamp(s.zoomCenter.y, fy / 2, 1 - fy / 2) + (offY * dpr) / (c.h * z);
    }
    return { u, v, offX, offY, paneW: pr.width, paneH: pr.height };
  };

  /** 倍率を変える。基準の点が同じ画面の位置に残るように中心を決める */
  const zoomTo = (next: 'fit' | number, a: Anchor) => {
    if (next === 'fit') return setState({ zoom: 'fit' });
    const c = fullCrop();
    if (!c) return;
    const fx = Math.min(1, (a.paneW * dpr) / (c.w * next));
    const fy = Math.min(1, (a.paneH * dpr) / (c.h * next));
    setState({
      zoom: next,
      zoomCenter: {
        x: clamp(a.u - (a.offX * dpr) / (c.w * next), fx / 2, 1 - fx / 2),
        y: clamp(a.v - (a.offY * dpr) / (c.h * next), fy / 2, 1 - fy / 2),
      },
    });
  };
  const zoomFnRef = useRef({ anchorAt, zoomTo });
  zoomFnRef.current = { anchorAt, zoomTo };

  // マウスホイール（タッチパッドのピンチも）：マウスの位置を中心に拡大・縮小する
  useEffect(() => {
    const el = containerRef.current!;
    const onWheel = (e: WheelEvent) => {
      const s = getState();
      if (s.view === 'crop' || !s.activeId || !lastViewRef.current) return;
      const pane = (e.target as Element).closest?.('.single-pane, .compare-pane') as HTMLElement | null;
      if (!pane) return;
      e.preventDefault(); // ページのスクロールや、Ctrl＋ホイールでの画面の拡大をさせない
      const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 300 : e.deltaY;
      if (d === 0 || pressRef.current) return;
      const cur = s.zoom === 'fit' ? s.fitZoom : s.zoom;
      const next = normalizeZoom(cur * Math.exp(-d * (e.ctrlKey ? PINCH_K : WHEEL_K)), s.fitZoom);
      if (next === s.zoom) return;
      const a = zoomFnRef.current.anchorAt(e.clientX, e.clientY, pane);
      if (a) zoomFnRef.current.zoomTo(next, a);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /** 拡大中の表示の範囲（切り抜き範囲に対する割合）。中心はこの範囲が収まる位置に限る */
  const visibleFraction = (pane: HTMLElement, z: number) => {
    const c = fullCrop();
    if (!c) return { fx: 1, fy: 1 };
    return { fx: Math.min(1, (pane.clientWidth * dpr) / (c.w * z)), fy: Math.min(1, (pane.clientHeight * dpr) / (c.h * z)) };
  };

  /** 画面の点 → 元画像に対する割合（0〜1）と、ブラシの直径（画面の px） */
  const redactPoint = (e: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current;
    const r = rendererRef.current;
    const lv = lastViewRef.current ?? info;
    if (!canvas || !r || !lv || !r.srcW) return null;
    const rect = canvas.getBoundingClientRect();
    const ox = ((e.clientX - rect.left) / rect.width) * lv.outW;
    const oy = ((e.clientY - rect.top) / rect.height) * lv.outH;
    const m = lv.m;
    const sx = m[0] * ox + m[3] * oy + m[6];
    const sy = m[1] * ox + m[4] * oy + m[7];
    // 画面の 1px が元画像テクスチャの何 px か
    const k = Math.hypot(m[0], m[1]) * (lv.outW / rect.width);
    const d = (getState().redactBrush.size * Math.max(r.srcW, r.srcH)) / k;
    const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    return { x: sx / r.srcW, y: sy / r.srcH, d, inside };
  };

  /** 塗っている途中の筆を、試し表示（確定前の補正内容）で描く */
  const showStroke = () => {
    const cur = strokeRef.current;
    if (!cur || cur.frame) return;
    cur.frame = requestAnimationFrame(() => {
      const c = strokeRef.current;
      if (!c) return;
      c.frame = 0;
      const p = getState().photos[c.pid];
      if (!p) return;
      setState({ previewEdit: { ...p.edit, redact: { ...p.edit.redact, strokes: [...p.edit.redact.strokes, { ...c.stroke, points: c.stroke.points.slice() }] } } });
    });
  };

  // クリック：スポイト、全体表示⇔100%。拡大中のドラッグで移動。長押ししてから左右にドラッグで拡大・縮小
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || view === 'crop' || !info) return;
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const inside = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
    if (!inside) return;
    // モザイク：ブラシで塗る（Alt を押しながらなら消しゴム。Space を押している間は表示を動かす）
    if (view === 'redact' && !spaceRef.current && activeId) {
      const pt = redactPoint(e);
      if (!pt) return;
      const b = getState().redactBrush;
      strokeRef.current = { pid: activeId, stroke: { kind: b.kind, erase: b.erase || e.altKey, size: b.size, points: [pt.x, pt.y] }, frame: 0 };
      showStroke();
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      return;
    }
    if (getState().wbPicker) {
      const lv = lastViewRef.current ?? info;
      const ox = ((e.clientX - rect.left) / rect.width) * lv.outW;
      const oy = ((e.clientY - rect.top) / rect.height) * lv.outH;
      const m = lv.m;
      let sx = m[0] * ox + m[3] * oy + m[6];
      let sy = m[1] * ox + m[4] * oy + m[7];
      const p = previewRef.current;
      const r = rendererRef.current;
      if (p && r && r.srcW !== p.w) {
        sx *= p.w / r.srcW;
        sy *= p.h / r.srcH;
      }
      void applyWbPick(sx, sy);
      return;
    }
    const s = getState();
    const pane = ((e.target as Element).closest('.single-pane, .compare-pane') as HTMLElement | null) ?? canvas.parentElement!;
    const z = s.zoom === 'fit' ? 0 : s.zoom;
    const { fx, fy } = z ? visibleFraction(pane, z) : { fx: 0, fy: 0 };
    const press: Press = {
      x: e.clientX,
      y: e.clientY,
      mode: 'press',
      // 端まで寄せた後に戻すとき動かない範囲ができないよう、中心は見える範囲が収まる位置に限る
      cx: z ? clamp(s.zoomCenter.x, fx / 2, 1 - fx / 2) : s.zoomCenter.x,
      cy: z ? clamp(s.zoomCenter.y, fy / 2, 1 - fy / 2) : s.zoomCenter.y,
      z,
      pane,
      timer: 0,
      s0: 0,
      anchor: null,
    };
    press.timer = window.setTimeout(() => {
      if (pressRef.current !== press || press.mode !== 'press') return;
      const a = zoomFnRef.current.anchorAt(press.x, press.y, pane);
      if (!a) return;
      const cur = getState().zoom;
      press.mode = 'scrub';
      press.anchor = a;
      press.s0 = Math.log2(cur === 'fit' ? getState().fitZoom : cur);
      setScrubbing(true);
    }, HOLD_MS);
    pressRef.current = press;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (view === 'redact') {
      const pt = redactPoint(e);
      setBrushAt(pt && pt.inside ? { x: e.clientX, y: e.clientY, d: pt.d } : null);
      const cur = strokeRef.current;
      if (cur && pt) {
        const pts = cur.stroke.points;
        // ブラシの直径の 1/8 以上動いたら点を足す（点を増やしすぎない）
        const r = rendererRef.current!;
        const long = Math.max(r.srcW, r.srcH);
        const dx = (pt.x - pts[pts.length - 2]) * (r.srcW / long);
        const dy = (pt.y - pts[pts.length - 1]) * (r.srcH / long);
        if (Math.hypot(dx, dy) >= cur.stroke.size / 8) {
          pts.push(pt.x, pt.y);
          showStroke();
        }
        return;
      }
    }
    const p = pressRef.current;
    if (!p || !info) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (p.mode === 'scrub') {
      if (p.anchor) zoomTo(normalizeZoom(2 ** (p.s0 + dx / SCRUB_PX_PER_DOUBLING), getState().fitZoom), p.anchor);
      return;
    }
    if (p.mode === 'press' && Math.abs(dx) + Math.abs(dy) > 3) {
      clearTimeout(p.timer);
      p.mode = p.z ? 'pan' : 'drag';
    }
    if (p.mode === 'pan' && getState().zoom === p.z) {
      const c = fullCrop();
      if (!c) return;
      const { fx, fy } = visibleFraction(p.pane, p.z);
      setState({
        zoomCenter: {
          x: clamp(p.cx - (dx * dpr) / (c.w * p.z), fx / 2, 1 - fx / 2),
          y: clamp(p.cy - (dy * dpr) / (c.h * p.z), fy / 2, 1 - fy / 2),
        },
      });
    }
  };

  const endPress = () => {
    const p = pressRef.current;
    pressRef.current = null;
    if (p) clearTimeout(p.timer);
    if (p?.mode === 'scrub') setScrubbing(false);
    return p;
  };

  /** 塗り終わった筆を確定する（1 筆を 1 回の操作として取り消せる） */
  const endStroke = () => {
    const cur = strokeRef.current;
    if (!cur) return false;
    strokeRef.current = null;
    if (cur.frame) cancelAnimationFrame(cur.frame);
    const st = cur.stroke;
    if (getState().activeId === cur.pid) {
      editActive((e) => void e.redact.strokes.push({ ...st, points: st.points.map((v) => Math.round(v * 1e5) / 1e5) }), st.erase ? 'モザイク：消す' : 'モザイク：塗る', null);
    }
    setState({ previewEdit: null });
    return true;
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (endStroke()) return;
    const p = endPress();
    if (!p || p.mode !== 'press' || !info) return;
    const st = getState();
    if (st.zoom === 'fit') {
      // 100%へ（全体表示が 100% 以上の小さな写真なら、その次の倍率へ）
      const a = anchorAt(e.clientX, e.clientY, p.pane);
      if (a) zoomTo(st.fitZoom < 0.99 ? 1 : (zoomStepsAboveFit(st.fitZoom)[0] ?? ZOOM_MAX), a);
    } else {
      setState({ zoom: 'fit' });
    }
  };

  const cursor = wbPicker ? 'crosshair' : view === 'crop' ? 'default' : view === 'redact' ? (spaceRef.current ? 'grab' : 'crosshair') : scrubbing ? 'ew-resize' : zoom !== 'fit' ? 'grab' : 'zoom-in';

  return (
    <div
      className={`viewer${compare ? ' is-compare' : ''}${view === 'crop' ? ' is-crop' : ''}`}
      ref={containerRef}
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        endStroke();
        endPress();
      }}
      onPointerLeave={() => setBrushAt(null)}
      onContextMenu={(e) => {
        e.preventDefault();
        if (view === 'crop' || !activeId) return;
        if (getState().wbPicker) return setState({ wbPicker: false });
        openContextMenu(e, viewerMenu());
      }}
    >
      {view === 'redact' && brushAt && !spaceRef.current && (
        <div className={`redact-brush${redactErase ? ' erase' : ''}`} style={{ left: brushAt.x, top: brushAt.y, width: brushAt.d, height: brushAt.d }} />
      )}
      {compare && (
        <div className="compare-pane">
          <canvas ref={beforeRef} className="photo" style={zoomShown ? canvasStyle : undefined} />
          <span className="compare-label">補正前</span>
        </div>
      )}
      <div className={compare ? 'compare-pane' : 'single-pane'}>
        <canvas
          ref={canvasRef}
          className="photo"
          data-photo-id={shownId ?? ''}
          style={{ ...canvasStyle, visibility: shownId && shownId === activeId ? 'visible' : 'hidden' }}
        />
        {compare && <span className="compare-label">補正後</span>}
      </div>
      {view === 'crop' && layout && edit && activeId && (
        <CropOverlay layout={layout} info={info!} setFreeze={setFreeze} photoId={activeId} />
      )}
      {before && !compare && <div className="viewer-badge">補正前</div>}
      {wbPicker && <div className="viewer-badge">ホワイトバランス選択ツール：白や灰色のはずの場所をクリック（Esc で終了）</div>}
      {loading && (
        <div className="viewer-center">
          <LoaderCircle className="spin" size={28} />
        </div>
      )}
      {(error || missing) && !loading && (
        <div className="viewer-center error">
          <AlertTriangle size={22} />
          <p>{missing ? '元画像が見つかりません（移動・削除された可能性があります）' : error}</p>
        </div>
      )}
      {fatal && <div className="viewer-center error">表示できません: {fatal}</div>}
    </div>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function sameWin(a: ViewInfo, b: ViewInfo) {
  return a.win.x0 === b.win.x0 && a.win.y0 === b.win.y0 && a.win.x1 === b.win.x1 && a.win.y1 === b.win.y1 && a.cropPx.w === b.cropPx.w && a.cropPx.h === b.cropPx.h && a.cropPx.x0 === b.cropPx.x0 && a.cropPx.y0 === b.cropPx.y0;
}
