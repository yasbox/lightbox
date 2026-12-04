// サムネイルに重ねる印（補正済み・フラグ・星・書き出し済み）
import { AlertTriangle, Check, Flag, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { editHash, isEdited } from '../model/edit';
import { orientedSize } from '../model/geometry';
import type { Photo } from '../model/types';

/** 切り抜き後の縦横比（グリッドの並べ方に使う） */
export function displayAspect(p: Photo): number {
  if (!p.width || !p.height) return 1.5;
  const g = p.edit.geometry;
  const [w1, h1] = orientedSize(p.width, p.height, g.rotate90);
  return (g.crop.w * w1) / (g.crop.h * h1);
}

export function exportState(p: Photo): 'none' | 'done' | 'stale' {
  if (!p.exportedAt) return 'none';
  return p.exportedEditHash === editHash(p.edit) ? 'done' : 'stale';
}

/** problem：元画像が見つからない・読み込めない場合の理由 */
export function PhotoBadges({ photo, problem, compact }: { photo: Photo; problem?: string; compact?: boolean }) {
  const ex = exportState(photo);
  return (
    <>
      <div className="badges-tl">
        {photo.flag === 'pick' && (
          <span className="badge-icon pick" title="採用">
            <Flag size={12} fill="currentColor" />
          </span>
        )}
        {photo.flag === 'reject' && (
          <span className="badge-icon reject" title="除外">
            <X size={12} />
          </span>
        )}
      </div>
      <div className="badges-br">
        {problem && (
          <span className="badge-icon warn" title={problem}>
            <AlertTriangle size={12} />
          </span>
        )}
        {ex === 'done' && (
          <span className="badge-icon ok" title="書き出し済み">
            <Check size={12} />
          </span>
        )}
        {ex === 'stale' && (
          <span className="badge-icon stale" title="書き出し後に補正を変更（要更新）">
            <RefreshCw size={11} />
          </span>
        )}
        {isEdited(photo.edit) && (
          <span className="badge-icon edited" title="補正済み">
            <SlidersHorizontal size={11} />
          </span>
        )}
      </div>
      {!compact && photo.rating > 0 && <div className="badge-stars">{'★'.repeat(photo.rating)}</div>}
    </>
  );
}
