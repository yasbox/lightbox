// 情報パネル（I）
import { isEdited } from '../model/edit';
import { cropPixelSize, orientedSize } from '../model/geometry';
import { useStore } from '../state/store';
import { exportState } from './PhotoBadges';

function exposure(t?: number) {
  if (!t) return undefined;
  return t >= 1 ? `${t} 秒` : `1/${Math.round(1 / t)} 秒`;
}

export function InfoPanel() {
  const photo = useStore((s) => (s.activeId ? s.photos[s.activeId] : null));
  const session = useStore((s) => s.sessions.find((x) => x.id === s.sessionId));
  const count = useStore((s) => s.selection.length);
  if (!photo) return <aside className="right-panel"><div className="panel-empty">写真を選んでください</div></aside>;
  const x = photo.exif;
  const g = photo.edit.geometry;
  const [w1, h1] = orientedSize(photo.width, photo.height, g.rotate90);
  const crop = photo.width ? cropPixelSize(g.crop, w1, h1) : null;
  const ex = exportState(photo);
  const rows: [string, string | undefined][] = [
    ['ファイル名', photo.name],
    ['場所', session?.dirHandle ? `${session.name}/${photo.relPath}` : photo.relPath],
    ['大きさ', photo.width ? `${photo.width} × ${photo.height} px` : '（読み込み中）'],
    ['切り抜き後', crop && (crop.w !== photo.width || crop.h !== photo.height) ? `${crop.w} × ${crop.h} px` : undefined],
    ['ファイルサイズ', photo.size ? `${(photo.size / 1024 / 1024).toFixed(1)} MB` : undefined],
    ['撮影日時', x?.takenAt?.replace('T', ' ')],
    ['カメラ', [x?.make, x?.model].filter(Boolean).join(' ') || undefined],
    ['レンズ', x?.lens],
    ['設定', [x?.focalLength ? `${Math.round(x.focalLength)}mm` : '', x?.fNumber ? `f/${x.fNumber}` : '', exposure(x?.exposureTime) ?? '', x?.iso ? `ISO ${x.iso}` : ''].filter(Boolean).join('　') || undefined],
    ['位置情報', x?.gps ? `あり（${x.gps.lat.toFixed(4)}, ${x.gps.lon.toFixed(4)}）` : 'なし'],
    ['著作権', x?.copyright],
    ['補正', isEdited(photo.edit) ? '補正済み' : '未補正'],
    ['書き出し', ex === 'done' ? '書き出し済み' : ex === 'stale' ? '書き出し後に補正を変更（要更新）' : '未書き出し'],
  ];
  return (
    <aside className="right-panel">
      <div className="panel-title">情報{count > 1 ? `（${count}枚選択中・主写真）` : ''}</div>
      <div className="panel-scroll">
        <dl className="info-list">
          {rows
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="info-row">
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
      </div>
    </aside>
  );
}
