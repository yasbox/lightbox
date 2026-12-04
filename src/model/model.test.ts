import { describe, expect, it } from 'vitest';
import {
  applyItems,
  changedItems,
  defaultEdit,
  DEFAULT_COPY_ITEMS,
  editHash,
  isEdited,
  normalizeEdit,
  reconcileCrop,
  restoreItemSelection,
  sanitizeItems,
  saveItemSelection,
  toEngineParams,
} from './edit';
import { DEFAULT_EXPORT_OPTIONS, targetSize } from './exportOptions';
import { applyTemplate, outputFileName } from './fileName';
import { aspectRatioOf, constrainCrop, cropInside, fitCrop, maxCenteredCrop, rotatedBBox } from './geometry';
import { computeView } from '../engine/view';
import { computeAutoTone } from '../engine/autoTone';
import { DEFAULT_PARAMS } from '../engine/params';

describe('切り抜きの計算', () => {
  it('角度 0 なら元画像の比率で全体', () => {
    expect(maxCenteredCrop(3000, 2000, 0, null)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('1:1 は短辺いっぱいの正方形', () => {
    const c = maxCenteredCrop(3000, 2000, 0, 1);
    expect(c.w * 3000).toBeCloseTo(2000);
    expect(c.h).toBeCloseTo(1);
  });

  it('角度を付けると四隅が画像の内側に収まる最大の範囲になる', () => {
    const c = maxCenteredCrop(3000, 2000, 10, 1);
    expect(cropInside(c, 3000, 2000, 10)).toBe(true);
    expect(c.w * 3000).toBeCloseTo(1726, -1);
    // 少しでも大きくすると外に出る
    const bigger = { x: c.x - 0.01, y: c.y - 0.01, w: c.w + 0.02, h: c.h + 0.02 };
    expect(cropInside(bigger, 3000, 2000, 10)).toBe(false);
  });

  it('fitCrop は中心と比率を保って縮める', () => {
    const c = fitCrop({ x: 0, y: 0, w: 1, h: 1 }, 3000, 2000, 5);
    expect(cropInside(c, 3000, 2000, 5)).toBe(true);
    expect(c.x + c.w / 2).toBeCloseTo(0.5);
    expect((c.w * 3000) / (c.h * 2000)).toBeCloseTo(1.5);
  });

  it('constrainCrop ははみ出す変更を内側で止める', () => {
    const prev = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
    const next = { x: -0.3, y: 0.2, w: 0.5, h: 0.5 };
    const c = constrainCrop(prev, next, 3000, 2000, 0);
    expect(c.x).toBeCloseTo(0, 3);
  });

  it('比率の文字列を読む', () => {
    expect(aspectRatioOf('16:9', 1, 1)).toBeCloseTo(16 / 9);
    expect(aspectRatioOf('1200:630', 1, 1)).toBeCloseTo(1200 / 630);
    expect(aspectRatioOf('original', 3000, 2000)).toBeCloseTo(1.5);
    expect(aspectRatioOf('custom', 3000, 2000)).toBeNull();
  });

  it('回転した画像を囲む大きさ', () => {
    const b = rotatedBBox(100, 50, 90);
    expect(b.w).toBeCloseTo(50);
    expect(b.h).toBeCloseTo(100);
  });
});

describe('出力の画素と元画像の対応', () => {
  const g = defaultEdit().geometry;
  it('回転なし・等倍は補間なしで読める', () => {
    const v = computeView(g, 400, 300, { mode: 'crop' }, 512);
    expect(v.aligned).toBe(true);
    expect([v.outW, v.outH]).toEqual([400, 300]);
  });

  it('90度回転で縦横が入れ替わり、左上の画素は元画像の左下になる', () => {
    const v = computeView({ ...g, rotate90: 1 }, 400, 300, { mode: 'crop' }, 512);
    expect([v.outW, v.outH]).toEqual([300, 400]);
    const m = v.m;
    const sx = m[0] * 0.5 + m[3] * 0.5 + m[6];
    const sy = m[1] * 0.5 + m[4] * 0.5 + m[7];
    expect(sx).toBeCloseTo(0.5);
    expect(sy).toBeCloseTo(299.5);
  });

  it('左右反転で左端の画素は元画像の右端になる', () => {
    const v = computeView({ ...g, flipH: true }, 400, 300, { mode: 'crop' }, 512);
    const sx = v.m[0] * 0.5 + v.m[3] * 0.5 + v.m[6];
    expect(sx).toBeCloseTo(399.5);
  });

  it('出力サイズを指定でき、タイルではその割合になる', () => {
    const v = computeView(g, 4000, 3000, { mode: 'crop', outSize: { w: 1024, h: 768 } }, 512);
    expect([v.outW, v.outH]).toEqual([1024, 768]);
    const t = computeView(g, 4000, 3000, { mode: 'crop', outSize: { w: 1024, h: 768 }, win: { x0: 0, y0: 0, x1: 0.5, y1: 0.5 } }, 512);
    expect([t.outW, t.outH]).toEqual([512, 384]);
  });
});

describe('コピー・同期の項目', () => {
  it('選んだ項目だけが写り、切り抜きは比率に合わせて作り直す', () => {
    const src = defaultEdit();
    src.light.exposure = 1;
    src.light.contrast = 20;
    src.geometry.aspect = '1:1';
    const dst = applyItems(src, defaultEdit(), ['exposure', 'aspect'], { w: 3000, h: 2000 });
    expect(dst.light.exposure).toBe(1);
    expect(dst.light.contrast).toBe(0);
    expect(dst.geometry.crop.w * 3000).toBeCloseTo(dst.geometry.crop.h * 2000);
  });

  it('変更した項目の一覧とハッシュ', () => {
    const e = defaultEdit();
    expect(isEdited(e)).toBe(false);
    e.color.temp = 10;
    expect(changedItems(e)).toEqual(['wb']);
    expect(editHash(e)).not.toBe(editHash(defaultEdit()));
  });

  it('後から増えた項目（白黒・周辺光量補正・粒子・シャープ・ノイズ軽減）', () => {
    const src = defaultEdit();
    src.color.monochrome = true;
    src.effects.vignetteAmount = -30;
    src.effects.vignetteFeather = 80;
    src.effects.grainAmount = 20;
    src.detail.sharpenAmount = 60;
    src.detail.sharpenRadius = 1.4;
    src.detail.noiseColor = 25;
    expect(changedItems(src)).toEqual(['monochrome', 'vignette', 'grain', 'sharpen', 'noise']);
    const dst = applyItems(src, defaultEdit(), ['vignette', 'sharpen'], { w: 3000, h: 2000 });
    expect(dst.effects.vignetteFeather).toBe(80);
    expect(dst.detail.sharpenRadius).toBe(1.4);
    expect(dst.color.monochrome).toBe(false);
    expect(dst.effects.grainAmount).toBe(0);
    expect(dst.detail.noiseColor).toBe(0);
    expect(toEngineParams(src).monochrome).toBe(1);
  });

  it('初期の版で保存した補正内容を読むと、新しい項目は既定値になる', () => {
    const old = JSON.parse(JSON.stringify(defaultEdit()));
    delete old.detail;
    delete old.color.monochrome;
    for (const k of Object.keys(old.effects)) if (!['texture', 'clarity', 'dehaze'].includes(k)) delete old.effects[k];
    old.effects.clarity = 15;
    const e = normalizeEdit(old);
    expect(e.effects.clarity).toBe(15);
    expect(e.effects.vignetteMidpoint).toBe(50);
    expect(e.detail.sharpenRadius).toBe(1);
    expect(e.color.monochrome).toBe(false);
    expect(isEdited(normalizeEdit({ ...old, effects: { ...old.effects, clarity: 0 } }))).toBe(false);
    expect(Object.keys(toEngineParams(e)).sort()).toEqual(Object.keys(DEFAULT_PARAMS).sort());
  });
});

describe('自動補正', () => {
  const img = (f: (i: number) => number) => {
    const n = 64 * 64;
    const data = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const v = f(i);
      data.set([v, v, v, 255], i * 4);
    }
    return { data };
  };
  const ONE: [number, number, number] = [1, 1, 1];

  it('暗い写真は明るく、明るい写真は暗くする', () => {
    expect(computeAutoTone(img((i) => 20 + (i % 40)), ONE).exposure).toBeGreaterThan(0.5);
    expect(computeAutoTone(img((i) => 200 + (i % 50)), ONE).exposure).toBeLessThan(0);
  });

  it('明るさのばらつきが小さい写真はコントラストを上げ、白・黒の端を広げる', () => {
    const r = computeAutoTone(img((i) => 100 + (i % 30)), ONE);
    expect(r.contrast).toBeGreaterThan(10);
    expect(r.whites).toBeGreaterThan(0);
    expect(r.blacks).toBeLessThan(0);
  });

  it('値は各スライダーの範囲に収まる', () => {
    const r = computeAutoTone(img((i) => (i % 2 ? 0 : 255)), ONE);
    for (const k of ['contrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance'] as const) {
      expect(Math.abs(r[k])).toBeLessThanOrEqual(100);
    }
    expect(Math.abs(r.exposure)).toBeLessThanOrEqual(5);
  });
});

describe('書き出しのサイズとファイル名', () => {
  it('長辺指定と「拡大しない」', () => {
    expect(targetSize(4000, 3000, { ...DEFAULT_EXPORT_OPTIONS, sizeMode: 'long', sizeValue: 2048 })).toEqual({ w: 2048, h: 1536 });
    expect(targetSize(800, 600, { ...DEFAULT_EXPORT_OPTIONS, sizeMode: 'long', sizeValue: 2048 })).toEqual({ w: 800, h: 600 });
    expect(targetSize(800, 600, { ...DEFAULT_EXPORT_OPTIONS, sizeMode: 'long', sizeValue: 1600, noEnlarge: false })).toEqual({ w: 1600, h: 1200 });
  });

  it('テンプレート', () => {
    const c = { name: 'IMG_0001.HEIC', takenAt: '2025-05-03T14:22:10', seq: 7, total: 50, w: 2048, h: 1365 };
    expect(applyTemplate('{name}_{seq:3}_{date:YYYYMMDD}_{w}x{h}', c)).toBe('IMG_0001_007_20250503_2048x1365');
    expect(outputFileName({ ...DEFAULT_EXPORT_OPTIONS, format: 'webp' }, c)).toBe('IMG_0001.webp');
    expect(outputFileName({ ...DEFAULT_EXPORT_OPTIONS, nameMode: 'custom', customName: '旅行' }, c)).toBe('旅行-007.jpg');
    expect(outputFileName({ ...DEFAULT_EXPORT_OPTIONS, nameMode: 'date' }, c)).toBe('20250503_IMG_0001.jpg');
    expect(outputFileName({ ...DEFAULT_EXPORT_OPTIONS, nameMode: 'template', template: 'a/b:c' }, c)).toBe('a_b_c.jpg');
  });
});

describe('レビューで見つけた不具合の再発防止', () => {
  // 初期の版の editHash と同じ計算（項目が増える前の形）
  const legacyHash = (e: ReturnType<typeof defaultEdit>) => {
    const color = { wbMode: e.color.wbMode, temp: e.color.temp, tint: e.color.tint, vibrance: e.color.vibrance, saturation: e.color.saturation };
    const effects = { texture: e.effects.texture, clarity: e.effects.clarity, dehaze: e.effects.dehaze };
    const s = JSON.stringify([e.light, color, effects, e.geometry]);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  };

  it('初期の版で書き出した写真は、項目が増えただけでは「要更新」にならない', () => {
    const e = defaultEdit();
    e.light.exposure = 0.5;
    e.effects.clarity = 20;
    e.geometry.angle = 3;
    expect(editHash(normalizeEdit(JSON.parse(JSON.stringify(e))))).toBe(legacyHash(e));
    e.detail.sharpenAmount = 40;
    expect(editHash(e)).not.toBe(legacyHash(e));
  });

  it('読み込んだ値の型と範囲を確かめる', () => {
    const e = normalizeEdit({
      light: { exposure: 'x', contrast: 500, highlights: Number.NaN },
      color: { wbMode: 'weird', monochrome: 'yes', temp: -30 },
      detail: { sharpenRadius: 10 },
      geometry: { rotate90: 7, angle: 90, flipH: 1, crop: { x: 0.5, y: -1, w: 0.9, h: 0 }, extra: 1 },
      junk: true,
    });
    expect(e.light.exposure).toBe(0);
    expect(e.light.contrast).toBe(100);
    expect(e.light.highlights).toBe(0);
    expect(e.color.wbMode).toBe('asShot');
    expect(e.color.monochrome).toBe(false);
    expect(e.color.temp).toBe(-30);
    expect(e.detail.sharpenRadius).toBe(3);
    expect(e.geometry).toEqual({ crop: { x: 0.5, y: 0, w: 0.5, h: 1 }, aspect: 'original', angle: 45, rotate90: 0, flipH: false, flipV: false });
    expect(normalizeEdit(null)).toEqual(defaultEdit());
  });

  it('反転を写すと、写し先の角度の符号も反転する（同じ見た目の傾きを保つ）', () => {
    const src = defaultEdit();
    src.geometry.flipH = true;
    const dst = defaultEdit();
    dst.geometry.angle = 5;
    const out = applyItems(src, dst, ['rotateFlip'], { w: 3000, h: 2000 });
    expect(out.geometry.flipH).toBe(true);
    expect(out.geometry.angle).toBe(-5);
    expect(cropInside(out.geometry.crop, 3000, 2000, -5)).toBe(true);
  });

  it('90度回転を写すと、切り抜きは新しい向きで比率に合わせて作り直す', () => {
    const src = defaultEdit();
    src.geometry.rotate90 = 1;
    const dst = defaultEdit();
    dst.geometry.aspect = '16:9';
    dst.geometry.crop = maxCenteredCrop(3000, 2000, 0, 16 / 9);
    const out = applyItems(src, dst, ['rotateFlip'], { w: 3000, h: 2000 });
    const c = out.geometry.crop;
    expect((c.w * 2000) / (c.h * 3000)).toBeCloseTo(16 / 9, 3);
  });

  it('大きさが分からない写真に縦横比を写したら、大きさが分かったときに合わせる', () => {
    const src = defaultEdit();
    src.geometry.aspect = '4:5';
    const out = applyItems(src, defaultEdit(), ['aspect'], { w: 0, h: 0 });
    expect(out.geometry.aspect).toBe('4:5');
    expect(out.geometry.crop).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    const fixed = reconcileCrop(out, 4000, 2667)!;
    const c = fixed.geometry.crop;
    expect((c.w * 4000) / (c.h * 2667)).toBeCloseTo(0.8, 3);
    expect(reconcileCrop(fixed, 4000, 2667)).toBeNull();
    expect(reconcileCrop(defaultEdit(), 4000, 2667)).toBeNull();
  });

  it('初期の版で保存したコピーの項目には、後から増えた項目を加える', () => {
    const initial = DEFAULT_COPY_ITEMS.filter((i) => !['monochrome', 'vignette', 'grain', 'sharpen', 'noise', 'blur'].includes(i));
    expect(restoreItemSelection(initial, [])).toEqual(DEFAULT_COPY_ITEMS);
    // 新しい形で保存した選択は、外した項目を外したまま
    const saved = saveItemSelection(initial);
    expect(restoreItemSelection(saved, [])).toEqual(initial);
    expect(restoreItemSelection(null, ['exposure'])).toEqual(['exposure']);
    expect(sanitizeItems(['exposure', 'bogus', 3])).toEqual(['exposure']);
    expect(sanitizeItems('exposure')).toEqual([]);
  });
});

describe('ぼかし（後から追加）', () => {
  it('ぼかしを足す前の版で書き出した写真は、ぼかしが増えただけでは「要更新」にならない', () => {
    const e = defaultEdit();
    e.light.exposure = 0.5;
    e.detail.sharpenAmount = 40;
    // ぼかしを足す前の形（detail に blur が無い）で保存されていた補正内容
    const old = JSON.parse(JSON.stringify(e));
    delete old.detail.blur;
    delete old.detail.blurRadius;
    const before = editHash(e);
    const loaded = normalizeEdit(old);
    expect(loaded.detail.blur).toBe(0);
    expect(editHash(loaded)).toBe(before);
    // ぼかしを足す前の editHash と同じ計算
    const { blur: _blur, blurRadius: _radius, ...detail2 } = e.detail;
    const s = JSON.stringify([e.light, { wbMode: 'asShot', temp: 0, tint: 0, vibrance: 0, saturation: 0 }, { texture: 0, clarity: 0, dehaze: 0 }, detail2, e.geometry]);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    expect(before).toBe((h >>> 0).toString(36));
    loaded.detail.blur = 30;
    expect(editHash(loaded)).not.toBe(before);
  });

  it('コピー・同期の項目になり、範囲外の値は収める', () => {
    const src = defaultEdit();
    src.detail.blur = 40;
    src.detail.blurRadius = 2.5;
    src.detail.sharpenAmount = 60;
    expect(changedItems(src)).toEqual(['sharpen', 'blur']);
    expect(isEdited(src)).toBe(true);
    expect(applyItems(src, defaultEdit(), ['blur'], { w: 3000, h: 2000 }).detail).toMatchObject({ blur: 40, blurRadius: 2.5, sharpenAmount: 0 });
    expect(applyItems(src, defaultEdit(), ['sharpen'], { w: 3000, h: 2000 }).detail.blur).toBe(0);
    expect(toEngineParams(src).blur).toBe(40);
    expect(normalizeEdit({ detail: { blur: 150 } }).detail.blur).toBe(100);
    expect(normalizeEdit({ detail: { blur: -5 } }).detail.blur).toBe(0);
    expect(normalizeEdit({ detail: { blurRadius: 9 } }).detail.blurRadius).toBe(5);
  });

  it('ぼかしが増える前に保存したコピーの選択には、ぼかしを加える', () => {
    const items = DEFAULT_COPY_ITEMS.filter((i) => i !== 'blur');
    const saved = { items, known: items };
    expect(restoreItemSelection(saved, [])).toEqual(DEFAULT_COPY_ITEMS);
  });
});

describe('露光量のカーブ', () => {
  it('白と黒の端は動かさず、中間はほぼ露光量の段数だけ変わる', async () => {
    const { exposureCurve, exposureK } = await import('../engine/exposure');
    for (const ev of [-3, -1, 1, 3]) {
      const k = exposureK(ev);
      expect(exposureCurve(0, k)).toBe(0);
      expect(exposureCurve(1, k)).toBe(1);
      // なめらかに単調に増える
      let prev = 0;
      for (let x = 0.01; x < 1; x += 0.01) {
        const y = exposureCurve(x, k);
        expect(y).toBeGreaterThan(prev);
        prev = y;
      }
    }
    expect(Math.log2(exposureCurve(0.18, exposureK(1)) / 0.18)).toBeCloseTo(1, 0);
    expect(Math.log2(exposureCurve(0.18, exposureK(-1)) / 0.18)).toBeCloseTo(-1, 0);
    // 上げても明るい部分はほとんど飛ばない（+2 段でも 0.9 は 1 にならない）
    expect(exposureCurve(0.9, exposureK(2))).toBeLessThan(0.995);
    // 0 段では何もしない
    expect(exposureCurve(0.37, exposureK(0))).toBe(0.37);
  });
});
