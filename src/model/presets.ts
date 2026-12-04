// 補正プリセット
import { defaultEdit, type EditSettings, type ItemId } from './edit';

export interface EditPreset {
  id: string;
  name: string;
  group: string;
  /** プリセットに含める項目（含めない項目は適用先の値のまま） */
  items: ItemId[];
  edit: EditSettings;
  createdAt: number;
  updatedAt: number;
}

function preset(name: string, items: ItemId[], patch: (e: EditSettings) => void): EditPreset {
  const edit = defaultEdit();
  patch(edit);
  return { id: crypto.randomUUID(), name, group: '基本', items, edit, createdAt: Date.now(), updatedAt: Date.now() };
}

/** 初回起動時に用意する見本のプリセット（削除・変更できる） */
export function samplePresets(): EditPreset[] {
  return [
    preset('明るく', ['exposure', 'shadows'], (e) => {
      e.light.exposure = 0.4;
      e.light.shadows = 20;
    }),
    preset('メリハリ', ['contrast', 'whites', 'blacks', 'clarity'], (e) => {
      e.light.contrast = 25;
      e.light.whites = 10;
      e.light.blacks = -10;
      e.effects.clarity = 15;
    }),
    preset('鮮やか', ['vibrance', 'saturation'], (e) => {
      e.color.vibrance = 35;
      e.color.saturation = 5;
    }),
    preset('空を引き締める', ['highlights', 'dehaze'], (e) => {
      e.light.highlights = -45;
      e.effects.dehaze = 15;
    }),
    preset('白黒', ['monochrome', 'contrast'], (e) => {
      e.color.monochrome = true;
      e.light.contrast = 15;
    }),
  ];
}
