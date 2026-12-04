// 自動テスト用の窓口。URL に ?debug を付けたときだけ window.__app に公開する。
import * as editing from './state/editing';
import * as commands from './state/commands';
import * as library from './state/library';
import { getState, setState, visibleIds } from './state/store';

export function installDebugHook() {
  if (!location.search.includes('debug')) return;
  (window as unknown as { __app: object }).__app = {
    getState,
    setState,
    visibleIds: () => visibleIds(getState()),
    editing,
    commands,
    library,
    /** 表示中の写真（キャンバス）の画素の統計 */
    canvasStats: () => {
      const c = document.querySelector<HTMLCanvasElement>('.single-pane canvas.photo, .compare-pane canvas.photo');
      if (!c || !c.width) return null;
      const w = c.width;
      const h = c.height;
      const o = new OffscreenCanvas(w, h);
      const g = o.getContext('2d')!;
      g.drawImage(c, 0, 0);
      const d = g.getImageData(0, 0, w, h).data;
      let r = 0;
      let gg = 0;
      let b = 0;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (!d[i + 3]) continue;
        r += d[i];
        gg += d[i + 1];
        b += d[i + 2];
        n++;
      }
      return { width: w, height: h, mean: [r / n, gg / n, b / n] };
    },
  };
}
