// ツール列（修復・マスクは置かない）
import { Crop, History, Info, Layers, SlidersHorizontal } from 'lucide-react';
import { openPanel, toggleCrop } from '../state/commands';
import { useStore } from '../state/store';

export function ToolStrip() {
  const view = useStore((s) => s.view);
  const panel = useStore((s) => s.rightPanel);
  const has = useStore((s) => s.order.length > 0);
  const photoView = view === 'edit';
  const on = (p: string) => (photoView && panel === p ? ' is-on' : '');

  return (
    <nav className="toolstrip">
      <div className="tool-group">
        <button className={`tool-btn${on('edit')}`} title="編集（E）" disabled={!has} onClick={() => openPanel('edit')}>
          <SlidersHorizontal size={20} />
        </button>
        <button className={`tool-btn${view === 'crop' ? ' is-on' : ''}`} title="切り抜き（C）" disabled={!has} onClick={toggleCrop}>
          <Crop size={20} />
        </button>
        <button className={`tool-btn${on('presets')}`} title="プリセット（Shift+P）" disabled={!has} onClick={() => openPanel('presets')}>
          <Layers size={20} />
        </button>
      </div>
      <div className="tool-group">
        <button className={`tool-btn${on('versions')}`} title="バージョン（V）" disabled={!has} onClick={() => openPanel('versions')}>
          <History size={20} />
        </button>
        <button className={`tool-btn${panel === 'info' && view !== 'crop' ? ' is-on' : ''}`} title="情報（I）" disabled={!has} onClick={() => openPanel('info')}>
          <Info size={20} />
        </button>
      </div>
    </nav>
  );
}
