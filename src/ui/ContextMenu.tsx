// 右クリックメニュー（写真・写真の表示・フォルダの一覧・グリッドの空き部分で出す）
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { ChevronRight } from 'lucide-react';

export interface MenuItem {
  label: string;
  shortcut?: string;
  action?: () => void;
  disabled?: boolean;
  checked?: boolean;
  /** 元に戻せない操作（赤で表示） */
  danger?: boolean;
  /** 右に開く下位のメニュー */
  items?: MenuEntry[];
}
export type MenuEntry = MenuItem | 'sep';

const useMenu = create<{ menu: { x: number; y: number; entries: MenuEntry[] } | null }>(() => ({ menu: null }));

/** マウスの位置にメニューを出す（ブラウザ標準のメニューは出さない） */
export function openContextMenu(e: React.MouseEvent, entries: MenuEntry[]) {
  e.preventDefault();
  e.stopPropagation();
  useMenu.setState({ menu: { x: e.clientX, y: e.clientY, entries } });
}

export function closeContextMenu() {
  useMenu.setState({ menu: null });
}

export function ContextMenuHost() {
  const menu = useMenu((s) => s.menu);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.('.ctx-menu')) closeContextMenu();
    };
    // メニューを開いている間のキーはメニューを閉じるだけにする（Delete などで写真の操作が動かないように）
    const onKey = (e: KeyboardEvent) => {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      closeContextMenu();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', closeContextMenu);
    window.addEventListener('blur', closeContextMenu);
    window.addEventListener('wheel', closeContextMenu, { passive: true });
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', closeContextMenu);
      window.removeEventListener('blur', closeContextMenu);
      window.removeEventListener('wheel', closeContextMenu);
    };
  }, [menu]);

  if (!menu) return null;
  return <MenuList key={`${menu.x},${menu.y}`} entries={menu.entries} x={menu.x} y={menu.y} />;
}

/**
 * メニュー1段分。画面からはみ出す場合は内側へ寄せる。
 * altX は右にはみ出したときに置く位置（下位のメニューを親の左側に開くため）
 */
function MenuList({ entries, x, y, altX }: { entries: MenuEntry[]; x: number; y: number; altX?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, ready: false });
  const [sub, setSub] = useState<{ index: number; rect: DOMRect } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = x;
    let top = y;
    if (left + w > window.innerWidth - 4) left = altX !== undefined ? altX - w : window.innerWidth - w - 4;
    if (top + h > window.innerHeight - 4) top = window.innerHeight - h - 4;
    setPos({ left: Math.max(4, left), top: Math.max(4, top), ready: true });
  }, [x, y, altX]);

  const subItem = sub ? entries[sub.index] : null;
  return (
    <div
      className="ctx-menu menu-pop"
      ref={ref}
      role="menu"
      style={{ position: 'fixed', left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {entries.map((it, i) =>
        it === 'sep' ? (
          <div key={i} className="menu-sep" />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={`menu-item${it.danger ? ' is-danger' : ''}${sub?.index === i ? ' is-open' : ''}`}
            disabled={it.disabled}
            onMouseEnter={(e) => setSub(it.items && !it.disabled ? { index: i, rect: e.currentTarget.getBoundingClientRect() } : null)}
            onClick={(e) => {
              if (it.items) {
                setSub({ index: i, rect: e.currentTarget.getBoundingClientRect() });
                return;
              }
              closeContextMenu();
              it.action?.();
            }}
          >
            <span className="menu-check">{it.checked ? '✓' : ''}</span>
            <span className="menu-label">{it.label}</span>
            {it.items ? <ChevronRight size={13} className="menu-sub" /> : <span className="menu-key">{it.shortcut}</span>}
          </button>
        ),
      )}
      {sub && subItem && subItem !== 'sep' && subItem.items && (
        <MenuList key={sub.index} entries={subItem.items} x={sub.rect.right - 2} y={sub.rect.top - 5} altX={sub.rect.left + 2} />
      )}
    </div>
  );
}
