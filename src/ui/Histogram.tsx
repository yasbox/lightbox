// ヒストグラム（編集パネルの一番上）。左右上の三角で黒つぶれ・白飛びの警告（J）を切り替える
import { useEffect, useRef } from 'react';
import { setState, useStore } from '../state/store';
import { useHistogram } from './viewer/histogram';

function exposureText(t?: number) {
  if (!t) return '';
  return t >= 1 ? `${t}秒` : `1/${Math.round(1 / t)}秒`;
}

export function Histogram() {
  const data = useHistogram((s) => s.data);
  const clipWarn = useStore((s) => s.clipWarn);
  const exif = useStore((s) => (s.activeId ? s.photos[s.activeId]?.exif : undefined));
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth * dpr;
    const H = c.clientHeight * dpr;
    c.width = W;
    c.height = H;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, W, H);
    if (!data) return;
    // 両端は白飛び・黒つぶれで突出しやすいので除いて最大値を決める
    let max = 1;
    for (const ch of [data.r, data.g, data.b]) for (let i = 2; i < 254; i++) max = Math.max(max, ch[i]);
    g.globalCompositeOperation = 'lighter';
    const draw = (ch: Uint32Array, color: string) => {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(0, H);
      for (let i = 0; i < 256; i++) {
        const v = Math.min(1, Math.sqrt(ch[i] / max));
        g.lineTo((i / 255) * W, H - v * (H - 2));
      }
      g.lineTo(W, H);
      g.closePath();
      g.fill();
    };
    draw(data.r, 'rgba(200,60,60,0.75)');
    draw(data.g, 'rgba(60,180,70,0.75)');
    draw(data.b, 'rgba(60,90,220,0.75)');
    g.globalCompositeOperation = 'source-over';
  }, [data]);

  const lo = (data?.loClip ?? 0) > 0.0005;
  const hi = (data?.hiClip ?? 0) > 0.0005;
  const meta = exif
    ? [exif.iso ? `ISO ${exif.iso}` : '', exif.focalLength ? `${Math.round(exif.focalLength)}mm` : '', exif.fNumber ? `f/${exif.fNumber}` : '', exposureText(exif.exposureTime)]
        .filter(Boolean)
        .join('　')
    : '';

  return (
    <div className="histogram">
      <canvas ref={ref} />
      <button
        className={`clip-tri lo${lo ? ' is-clip' : ''}${clipWarn ? ' is-on' : ''}`}
        title="黒つぶれ・白飛びの警告（J）"
        onClick={() => setState({ clipWarn: !clipWarn })}
      />
      <button
        className={`clip-tri hi${hi ? ' is-clip' : ''}${clipWarn ? ' is-on' : ''}`}
        title="黒つぶれ・白飛びの警告（J）"
        onClick={() => setState({ clipWarn: !clipWarn })}
      />
      {meta && <div className="histogram-meta">{meta}</div>}
    </div>
  );
}
