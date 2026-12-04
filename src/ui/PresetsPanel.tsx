// プリセットパネル
import { useRef, useState } from 'react';
import { ChevronRight, Ellipsis, FileDown, FileUp, Plus } from 'lucide-react';
import { applyItems } from '../model/edit';
import type { EditPreset } from '../model/presets';
import { downloadBlob } from '../io/fs';
import {
  applyPreset,
  deletePreset,
  exportPresetsJson,
  importPresetsJson,
  savePreset,
  updatePresetFromActive,
} from '../state/editing';
import { errMsg, getState, setState, toast, useStore } from '../state/store';

export function PresetsPanel() {
  const presets = useStore((s) => s.presets);
  const hasActive = useStore((s) => !!s.activeId);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [menu, setMenu] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const groups = new Map<string, EditPreset[]>();
  for (const p of [...presets].sort((a, b) => a.name.localeCompare(b.name, 'ja'))) {
    if (!groups.has(p.group)) groups.set(p.group, []);
    groups.get(p.group)!.push(p);
  }

  const preview = (p: EditPreset | null) => {
    const s = getState();
    const a = s.activeId ? s.photos[s.activeId] : null;
    setState({ previewEdit: p && a ? applyItems(p.edit, a.edit, p.items, { w: a.width, h: a.height }) : null });
  };

  return (
    <aside className="right-panel">
      <div className="panel-title">
        <span>プリセット</span>
        <span>
          <button
            className="icon-btn small"
            title="今の設定からプリセットを作成"
            disabled={!hasActive}
            onClick={() => setState({ dialog: { kind: 'items', purpose: 'presetCreate' } })}
          >
            <Plus size={16} />
          </button>
          <button className="icon-btn small" title="プリセットを読み込み（JSON）" onClick={() => fileRef.current?.click()}>
            <FileUp size={15} />
          </button>
          <button
            className="icon-btn small"
            title="プリセットを書き出し（JSON）"
            onClick={() => downloadBlob(new Blob([exportPresetsJson()], { type: 'application/json' }), 'presets.json')}
          >
            <FileDown size={15} />
          </button>
        </span>
      </div>
      <div className="panel-scroll" onMouseLeave={() => preview(null)}>
        <p className="hint">マウスを載せると写真で確認でき、クリックで選択中の写真に適用します。</p>
        {[...groups.entries()]
          .sort((a, b) => a[0].localeCompare(b[0], 'ja'))
          .map(([group, list]) => (
            <section key={group} className="panel-section">
              <header className="section-head" onClick={() => setClosed((c) => ({ ...c, [group]: !c[group] }))}>
                <ChevronRight size={14} className={`chev${!closed[group] ? ' is-open' : ''}`} />
                <span className="section-title">{group}</span>
                <span className="dim">{list.length}</span>
              </header>
              {!closed[group] && (
                <div className="preset-list">
                  {list.map((p) => (
                    <div
                      key={p.id}
                      className="preset-item"
                      onMouseEnter={() => preview(p)}
                      onClick={() => {
                        preview(null);
                        applyPreset(p);
                      }}
                    >
                      <span className="preset-name">{p.name}</span>
                      <span className="menu-anchor" onClick={(e) => e.stopPropagation()}>
                        <button className="icon-btn tiny" title="メニュー" onClick={() => setMenu(menu === p.id ? null : p.id)}>
                          <Ellipsis size={14} />
                        </button>
                        {menu === p.id && (
                          <div className="menu-pop right" onMouseLeave={() => setMenu(null)}>
                            <button
                              className="menu-item"
                              onClick={() => {
                                setMenu(null);
                                const name = prompt('新しい名前', p.name);
                                if (name) void savePreset({ ...p, name, updatedAt: Date.now() });
                              }}
                            >
                              <span className="menu-label">名前を変更…</span>
                            </button>
                            <button
                              className="menu-item"
                              disabled={!hasActive}
                              onClick={() => {
                                setMenu(null);
                                void updatePresetFromActive(p.id);
                              }}
                            >
                              <span className="menu-label">今の設定で更新</span>
                            </button>
                            <button
                              className="menu-item"
                              disabled={!hasActive}
                              onClick={() => {
                                setMenu(null);
                                setState({ dialog: { kind: 'items', purpose: 'presetUpdate', presetId: p.id } });
                              }}
                            >
                              <span className="menu-label">項目を選んで更新…</span>
                            </button>
                            <button
                              className="menu-item"
                              onClick={() => {
                                setMenu(null);
                                const g = prompt('移動先のグループ名', p.group);
                                if (g) void savePreset({ ...p, group: g, updatedAt: Date.now() });
                              }}
                            >
                              <span className="menu-label">グループを変更…</span>
                            </button>
                            <div className="menu-sep" />
                            <button
                              className="menu-item"
                              onClick={() => {
                                setMenu(null);
                                if (confirm(`プリセット「${p.name}」を削除しますか？`)) void deletePreset(p.id);
                              }}
                            >
                              <span className="menu-label">削除</span>
                            </button>
                          </div>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
        {!presets.length && <p className="hint">プリセットはまだありません。「＋」で今の設定から作成できます。</p>}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            await importPresetsJson(await f.text());
          } catch (err) {
            toast(`読み込めませんでした: ${errMsg(err)}`, 'error');
          }
        }}
      />
    </aside>
  );
}
