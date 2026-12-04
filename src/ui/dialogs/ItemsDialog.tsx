// 項目を選ぶ画面（設定を選んでコピー・同期・プリセット作成で共通）
import { useEffect, useState } from 'react';
import { getSetting } from '../../db/db';
import { changedItems, DEFAULT_COPY_ITEMS, ITEM_GROUPS, restoreItemSelection, type ItemId } from '../../model/edit';
import { copySettings, createPreset, syncSettings, updatePresetFromActive } from '../../state/editing';
import { getState, setState, useStore, type Dialog } from '../../state/store';

type ItemsDialogSpec = Extract<Dialog, { kind: 'items' }>;

const TITLES: Record<ItemsDialogSpec['purpose'], string> = {
  copy: '設定を選んでコピー',
  sync: '設定を同期',
  presetCreate: 'プリセットを作成',
  presetUpdate: 'プリセットを更新',
};

export function ItemsDialog({ spec }: { spec: ItemsDialogSpec }) {
  const presets = useStore((s) => s.presets);
  const selCount = useStore((s) => s.selection.length);
  const [items, setItems] = useState<Set<ItemId>>(new Set());
  const [name, setName] = useState('');
  const [group, setGroup] = useState('ユーザー');
  const preset = spec.presetId ? presets.find((p) => p.id === spec.presetId) : undefined;

  useEffect(() => {
    (async () => {
      const s = getState();
      const active = s.activeId ? s.photos[s.activeId] : null;
      let init: ItemId[];
      if (spec.purpose === 'copy') init = restoreItemSelection(await getSetting<unknown>('lastCopyItems', null), DEFAULT_COPY_ITEMS);
      else if (spec.purpose === 'sync') init = restoreItemSelection(await getSetting<unknown>('lastSyncItems', null), DEFAULT_COPY_ITEMS);
      else if (spec.purpose === 'presetUpdate') init = preset?.items ?? DEFAULT_COPY_ITEMS;
      else init = active ? changedItems(active.edit).filter((i) => !ITEM_GROUPS.find((g) => g.id === 'crop')!.items.some((c) => c.id === i)) : DEFAULT_COPY_ITEMS;
      setItems(new Set(init));
    })();
  }, [spec.purpose, preset]);

  const close = () => setState({ dialog: null });
  const ok = () => {
    if (!items.size) return;
    const list = [...items];
    if (spec.purpose === 'copy') copySettings(list);
    else if (spec.purpose === 'sync') syncSettings(list);
    else if (spec.purpose === 'presetCreate') {
      if (!name.trim()) return;
      void createPreset(name.trim(), group.trim(), list);
    } else if (spec.purpose === 'presetUpdate' && spec.presetId) void updatePresetFromActive(spec.presetId, list);
    close();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggle = (id: ItemId) =>
    setItems((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal">
        <h2>{TITLES[spec.purpose]}</h2>
        {spec.purpose === 'sync' && <p className="hint">主写真の設定を、選択中の他の写真（{selCount - 1}枚）に反映します。</p>}
        {spec.purpose === 'presetCreate' && (
          <div className="form-grid compact">
            <span>名前</span>
            <input className="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok()} />
            <span>グループ</span>
            <input className="text" value={group} list="preset-groups" onChange={(e) => setGroup(e.target.value)} />
            <datalist id="preset-groups">
              {[...new Set(presets.map((p) => p.group))].map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </div>
        )}
        {preset && <p className="hint">「{preset.name}」を今の写真の設定で更新します。</p>}
        <div className="items-grid">
          {ITEM_GROUPS.map((g) => {
            const all = g.items.every((i) => items.has(i.id));
            const some = g.items.some((i) => items.has(i.id));
            return (
              <div key={g.id} className="items-group">
                <label className="items-group-head">
                  <input
                    type="checkbox"
                    checked={all}
                    ref={(el) => {
                      if (el) el.indeterminate = some && !all;
                    }}
                    onChange={() =>
                      setItems((s) => {
                        const n = new Set(s);
                        for (const i of g.items) {
                          if (all) n.delete(i.id);
                          else n.add(i.id);
                        }
                        return n;
                      })
                    }
                  />
                  {g.title}
                </label>
                {g.items.map((i) => (
                  <label key={i.id} className="items-item">
                    <input type="checkbox" checked={items.has(i.id)} onChange={() => toggle(i.id)} />
                    {i.label}
                  </label>
                ))}
              </div>
            );
          })}
        </div>
        <div className="modal-actions spread">
          <span>
            <button className="link-btn" onClick={() => setItems(new Set(ITEM_GROUPS.flatMap((g) => g.items.map((i) => i.id))))}>
              すべて選択
            </button>
            <button className="link-btn" onClick={() => setItems(new Set())}>
              すべて解除
            </button>
          </span>
          <span>
            <button className="btn" onClick={close}>
              キャンセル
            </button>
            <button className="btn primary" onClick={ok} disabled={!items.size || (spec.purpose === 'presetCreate' && !name.trim())}>
              {spec.purpose === 'copy' ? 'コピー' : spec.purpose === 'sync' ? '同期' : spec.purpose === 'presetCreate' ? '作成' : '更新'}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
