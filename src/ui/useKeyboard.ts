// キーボードショートカット
import { useEffect } from 'react';
import {
  copySettings,
  goRelative,
  pastePrevious,
  pasteSettings,
  redo,
  resetEdits,
  rotate,
  selectAll,
  selectNone,
  setFlag,
  setRating,
  undo,
} from '../state/editing';
import {
  cancelCrop,
  cmdOpenFolder,
  commitCrop,
  confirmRemove,
  removalTargets,
  cycleCropGuide,
  openPanel,
  setView,
  swapCropAspect,
  toggleCrop,
  toggleRedact,
  stepRedactBrush,
  toggleFullscreen,
  toggleZoom,
  zoomStep,
} from '../state/commands';
import { applyAutoTone } from './viewer/autoTone';
import { getState, setState } from '../state/store';

function keyName(e: KeyboardEvent): string {
  if (e.code.startsWith('Key')) return e.code.slice(3);
  if (e.code.startsWith('Digit')) return e.code.slice(5);
  if (e.code.startsWith('Numpad') && /\d$/.test(e.code)) return e.code.slice(-1);
  if (e.key === ' ') return 'Space';
  if (e.key === '¥') return '\\';
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

export function comboOf(e: KeyboardEvent): string {
  return `${e.ctrlKey || e.metaKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${keyName(e)}`;
}

export function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = getState();
      if (s.dialog) return; // ダイアログは自分でキーを扱う
      const t = e.target as HTMLElement;
      const typing =
        (t.tagName === 'INPUT' && !['range', 'checkbox', 'radio'].includes((t as HTMLInputElement).type)) ||
        t.tagName === 'SELECT' ||
        t.tagName === 'TEXTAREA' ||
        t.isContentEditable;
      if (typing) return;
      const c = comboOf(e);
      const inPhotoView = s.view === 'detail' || s.view === 'edit' || s.view === 'crop' || s.view === 'redact';
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };

      // 切り抜き表示のときだけのキー
      if (s.view === 'crop') {
        if (c === 'Enter') return run(commitCrop);
        if (c === 'Escape') return run(cancelCrop);
        if (c === 'X') return run(swapCropAspect);
        if (c === 'O') return run(cycleCropGuide);
      }
      // モザイク表示のときだけのキー
      if (s.view === 'redact') {
        if (c === 'Escape' && s.zoom === 'fit') return run(() => setView('edit'));
        if (e.key === '[') return run(() => stepRedactBrush(-1));
        if (e.key === ']') return run(() => stepRedactBrush(1));
        // Space は押している間だけ表示を動かすのに使う（写真の表示側で扱う）
        if (c === 'Space') return run(() => {});
      }
      if (c === 'Escape') {
        if (s.fullscreen) return run(toggleFullscreen);
        if (s.wbPicker || s.straighten) return run(() => setState({ wbPicker: false, straighten: false }));
        if (s.zoom !== 'fit') return run(() => setState({ zoom: 'fit' }));
        return;
      }
      // 拡大・縮小（Ctrl+＋／－）。写真の表示中だけ、ブラウザの画面の拡大の代わりに使う。日本語キーボードの＋は ; のキー
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (s.view === 'edit' || s.view === 'detail')) {
        if (['+', '=', ';'].includes(e.key)) return run(() => zoomStep(1));
        if (['-', '_'].includes(e.key)) return run(() => zoomStep(-1));
      }
      // スライダーにフォーカスがあるときの矢印は値の変更に使う
      if ((c === 'ArrowLeft' || c === 'ArrowRight') && t.tagName === 'INPUT') return;

      switch (c) {
        case 'G':
          return run(() => setView('grid'));
        case 'Shift+G':
          return run(() => setView('squareGrid'));
        case 'D':
          return run(() => setView('detail'));
        case 'E':
          return run(() => openPanel('edit'));
        case 'C':
          return run(toggleCrop);
        case 'M':
          return run(toggleRedact);
        case 'Shift+P':
          return run(() => openPanel('presets'));
        case 'V':
          return run(() => openPanel('versions'));
        case 'I':
          return run(() => openPanel('info'));
        case 'Tab':
          return run(() => setState({ panelsHidden: !s.panelsHidden }));
        case 'F':
          return run(toggleFullscreen);
        case 'Z':
        case 'Space':
          return inPhotoView ? run(toggleZoom) : undefined;
        case '\\':
          return run(() => setState({ before: !s.before }));
        case 'Y':
          return inPhotoView ? run(() => setState({ compare: !s.compare })) : undefined;
        case 'J':
          return run(() => setState({ clipWarn: !s.clipWarn }));
        case 'Shift+A':
          return inPhotoView ? run(() => void applyAutoTone()) : undefined;
        case 'W':
          return s.view === 'edit' ? run(() => setState({ wbPicker: !s.wbPicker })) : undefined;
        case 'ArrowLeft':
          return run(() => goRelative(-1));
        case 'ArrowRight':
          return run(() => goRelative(1));
        case 'Ctrl+A':
          return run(selectAll);
        case 'Ctrl+D':
          return run(selectNone);
        case 'P':
          return run(() => setFlag('pick'));
        case 'X':
          return run(() => setFlag('reject'));
        case 'U':
          return run(() => setFlag('none'));
        case '0':
        case '1':
        case '2':
        case '3':
        case '4':
        case '5':
          return run(() => setRating(Number(c)));
        case 'Ctrl+C':
          return run(() => copySettings());
        case 'Ctrl+Shift+C':
        case 'Ctrl+Alt+C':
          return run(() => setState({ dialog: { kind: 'items', purpose: 'copy' } }));
        case 'Ctrl+V':
          return run(() => pasteSettings());
        case 'Ctrl+Alt+V':
          return run(pastePrevious);
        case 'Ctrl+Z':
          return run(undo);
        case 'Ctrl+Shift+Z':
        case 'Ctrl+Y':
          return run(redo);
        case 'Ctrl+Shift+R':
        case 'Ctrl+Alt+R':
          return run(() => resetEdits());
        case 'Ctrl+[':
          return run(() => rotate(-1));
        case 'Ctrl+]':
          return run(() => rotate(1));
        case 'Ctrl+O':
          return run(() => void cmdOpenFolder());
        case 'Ctrl+Shift+E':
          return s.order.length ? run(() => setState({ dialog: { kind: 'export' } })) : undefined;
        case 'Ctrl+/':
          return run(() => setState({ dialog: { kind: 'shortcuts' } }));
        case 'Delete':
        case 'Backspace':
          return removalTargets().length ? run(() => void confirmRemove(removalTargets())) : undefined;
      }
    };
    const onSelectChange = (e: Event) => {
      if (e.target instanceof HTMLSelectElement) e.target.blur();
    };
    const onFs = () => {
      if (!document.fullscreenElement && getState().fullscreen) setState({ fullscreen: false });
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('change', onSelectChange, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('change', onSelectChange, true);
    };
  }, []);
}

/** ショートカット一覧。Ctrl+/ で表示する */
export const SHORTCUTS: { group: string; keys: string; action: string }[] = [
  { group: '表示', keys: 'G ／ Shift+G ／ D ／ E', action: '写真グリッド ／ 正方形グリッド ／ 詳細 ／ 編集' },
  { group: '表示', keys: 'C', action: '切り抜き表示に入る ／ 確定して戻る' },
  { group: '表示', keys: 'M', action: 'モザイク（画像の一部をブラシで塗って隠す）に入る ／ 戻る' },
  { group: 'モザイク', keys: '[ ／ ]', action: 'ブラシを小さく ／ 大きく' },
  { group: 'モザイク', keys: 'Alt を押しながら塗る', action: '消しゴム' },
  { group: 'モザイク', keys: 'Space を押しながらドラッグ', action: '拡大中に表示を動かす' },
  { group: '表示', keys: 'Shift+P ／ V ／ I', action: 'プリセット ／ バージョン ／ 情報パネル' },
  { group: '表示', keys: 'Tab', action: 'パネルを隠す ／ 出す' },
  { group: '表示', keys: 'F', action: '写真だけを全画面表示' },
  { group: '表示', keys: 'Z ／ Space ／ 写真をクリック', action: '全体表示 ⇔ 100%表示' },
  { group: '表示', keys: 'Ctrl+＋ ／ Ctrl+－ ／ マウスホイール', action: '拡大 ／ 縮小（全体表示〜1600%。ホイールはマウスの位置を中心に、1目盛り約1.2倍）' },
  { group: '表示', keys: '写真を長押ししてから左右にドラッグ', action: '拡大 ／ 縮小（右で拡大、左で縮小）' },
  { group: '表示', keys: '拡大中にドラッグ', action: '表示する場所を動かす' },
  { group: '表示', keys: '\\', action: '補正前を表示（もう一度押すと戻る）' },
  { group: '表示', keys: 'Y', action: '補正前と補正後を左右に並べる' },
  { group: '表示', keys: 'J', action: '白飛び・黒つぶれの警告表示' },
  { group: '移動・選択', keys: '← ／ →', action: '前 ／ 次の写真' },
  { group: '移動・選択', keys: 'Ctrl+A ／ Ctrl+D', action: 'すべて選択 ／ 選択解除' },
  { group: '移動・選択', keys: 'P ／ X ／ U', action: '採用 ／ 除外 ／ フラグなし' },
  { group: '移動・選択', keys: '0〜5', action: '星評価' },
  { group: '移動・選択', keys: 'Delete', action: '写真を一覧から外す（元画像は消えません）' },
  { group: '補正', keys: 'Shift+A', action: '自動補正' },
  { group: '補正', keys: 'W', action: 'ホワイトバランス選択ツール' },
  { group: '補正', keys: 'Ctrl+C ／ Ctrl+Shift+C（Ctrl+Alt+C）', action: '設定をコピー ／ 設定を選んでコピー' },
  { group: '補正', keys: 'Ctrl+V ／ Ctrl+Alt+V', action: '設定をペースト ／ 前の写真の設定をペースト' },
  { group: '補正', keys: 'Ctrl+Z ／ Ctrl+Shift+Z（Ctrl+Y）', action: '取り消し ／ やり直し' },
  { group: '補正', keys: 'Ctrl+Shift+R（Ctrl+Alt+R）', action: '編集をリセット' },
  { group: '補正', keys: 'Alt＋スライダーをドラッグ', action: '白飛び・黒つぶれした部分だけを表示（露光量・白レベル・黒レベル）' },
  { group: '切り抜き', keys: 'Enter ／ Esc', action: '確定 ／ 取り消し' },
  { group: '切り抜き', keys: 'X ／ O', action: '縦横の入替 ／ ガイドの切替' },
  { group: '切り抜き', keys: 'Ctrl+[ ／ Ctrl+]', action: '左へ ／ 右へ 90度回転' },
  { group: 'ファイル', keys: 'Ctrl+O', action: 'フォルダを開く' },
  { group: 'ファイル', keys: 'Ctrl+Shift+E', action: '書き出し' },
  { group: 'その他', keys: 'Ctrl+/', action: 'ショートカット一覧' },
];
