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
import { DEFAULT_PARAMS, DEFAULT_TUNING } from '../engine/params';
import { neutralizeWb, wbApply, wbLog, type Vec3 } from '../engine/Renderer';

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

  it('暗い写真は明るく、明るい写真は暗くする', () => {
    expect(computeAutoTone(img((i) => 20 + (i % 40))).exposure).toBeGreaterThan(0.5);
    expect(computeAutoTone(img((i) => 200 + (i % 50))).exposure).toBeLessThan(0);
  });

  it('明るさのばらつきが小さい写真はコントラストを上げ、白・黒の端を広げる', () => {
    const r = computeAutoTone(img((i) => 100 + (i % 30)));
    expect(r.contrast).toBeGreaterThan(10);
    expect(r.whites).toBeGreaterThan(0);
    expect(r.blacks).toBeLessThan(0);
  });

  it('値は各スライダーの範囲に収まる', () => {
    const r = computeAutoTone(img((i) => (i % 2 ? 0 : 255)));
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

describe('ソフトフォーカス（後から追加）', () => {
  it('ソフトフォーカスを足す前に保存した補正内容は既定値で補い、要更新にならない', () => {
    const e = defaultEdit();
    e.effects.clarity = 20;
    const old = JSON.parse(JSON.stringify(e));
    delete old.effects.softFocus;
    delete old.effects.softFocusSpread;
    delete old.effects.softFocusType;
    const loaded = normalizeEdit(old);
    expect(loaded.effects).toMatchObject({ softFocus: 0, softFocusSpread: 50, softFocusType: 0 });
    expect(editHash(loaded)).toBe(editHash(e));
    loaded.effects.softFocus = 30;
    expect(editHash(loaded)).not.toBe(editHash(e));
  });

  it('コピー・同期の項目になり、範囲外の値・知らない種類は直す', () => {
    const src = defaultEdit();
    src.effects.softFocus = 40;
    src.effects.softFocusSpread = 70;
    src.effects.softFocusType = 2;
    expect(changedItems(src)).toEqual(['softFocus']);
    expect(applyItems(src, defaultEdit(), ['softFocus'], { w: 3000, h: 2000 }).effects).toMatchObject({ softFocus: 40, softFocusSpread: 70, softFocusType: 2 });
    expect(applyItems(src, defaultEdit(), ['clarity'], { w: 3000, h: 2000 }).effects.softFocus).toBe(0);
    expect(toEngineParams(src)).toMatchObject({ softFocus: 40, softFocusSpread: 70, softFocusType: 2 });
    expect(normalizeEdit({ effects: { softFocus: 150, softFocusSpread: -3 } }).effects).toMatchObject({ softFocus: 100, softFocusSpread: 0 });
    expect(normalizeEdit({ effects: { softFocusType: 5 } }).effects.softFocusType).toBe(0);
    expect(normalizeEdit({ effects: { softFocusType: 1.5 } }).effects.softFocusType).toBe(0);
  });

  it('ソフトフォーカスが増える前に保存したコピーの選択には、ソフトフォーカスを加える', () => {
    const items = DEFAULT_COPY_ITEMS.filter((i) => i !== 'softFocus');
    expect(restoreItemSelection({ items, known: items }, [])).toEqual(DEFAULT_COPY_ITEMS);
  });
});

describe('モザイク（後から追加）', () => {
  it('モザイクを足す前に保存した補正内容は空のモザイクで補い、要更新にならない。塗ると補正済み・要更新になる', async () => {
    const { withoutTone } = await import('./edit');
    const e = defaultEdit();
    e.light.exposure = 0.3;
    const old = JSON.parse(JSON.stringify(e));
    delete old.redact;
    const loaded = normalizeEdit(old);
    expect(loaded.redact.strokes).toEqual([]);
    expect(editHash(loaded)).toBe(editHash(e));
    const blank = defaultEdit();
    expect(isEdited(blank)).toBe(false);
    blank.redact.strokes.push({ kind: 'mosaic', erase: false, size: 0.05, points: [0.5, 0.5] });
    expect(isEdited(blank)).toBe(true);
    expect(editHash(blank)).not.toBe(editHash(defaultEdit()));
    // 「補正前」の表示でもモザイクは残す（隠したものが比較で見えないように）
    expect(withoutTone(blank).redact.strokes.length).toBe(1);
  });

  it('範囲外の値・形の合わない筆は直し、コピー・同期では写らない', () => {
    const n = normalizeEdit({ redact: { mosaicSize: 99, blurAmount: -3, fillColor: 'red', strokes: [{ kind: 'fill', points: [0.1, 0.2, 0.3] }, { kind: 'x', points: [0, 0] }, { kind: 'blur', size: 9, points: [0.2, 0.3] }] } });
    expect(n.redact.mosaicSize).toBe(10);
    expect(n.redact.blurAmount).toBe(0);
    expect(n.redact.fillColor).toBe('#000000');
    expect(n.redact.strokes).toEqual([{ kind: 'blur', erase: false, size: 1, points: [0.2, 0.3] }]);
    const src = defaultEdit();
    src.redact.strokes.push({ kind: 'mosaic', erase: false, size: 0.05, points: [0.5, 0.5] });
    src.light.exposure = 1;
    const dst = applyItems(src, defaultEdit(), DEFAULT_COPY_ITEMS, { w: 3000, h: 2000 });
    expect(dst.light.exposure).toBe(1);
    expect(dst.redact.strokes).toEqual([]);
  });
});

describe('RAW の初めの見た目', () => {
  it('トーンカーブ：黒は黒、白は白、なめらかに単調に明るくなり、中間はカメラの仕上げに近い。逆もそろう', async () => {
    const { rawTone, rawToneInv } = await import('../engine/rawLook');
    expect(rawTone(0)).toBe(0);
    expect(rawTone(1)).toBe(1);
    expect(rawTone(3)).toBe(1);
    let prev = 0;
    for (let x = 0.001; x <= 1; x *= 1.5) {
      expect(rawTone(x)).toBeGreaterThanOrEqual(prev);
      prev = rawTone(x);
      expect(rawToneInv(rawTone(x))).toBeCloseTo(x, 3);
    }
    // リニア 0.25 → 知覚的に約 0.44
    expect(Math.pow(rawTone(0.25), 1 / 2.2)).toBeCloseTo(0.44, 1);
  });

  it('色温度・色かぶり補正 ⇔ 色度は往復でそろい、カメラの昼光の倍率は約 6500 K', async () => {
    const { tempTintToXy, xyToTempTint, mulForTempTint, tempTintForMul, asShotTempTint, rawWbRel } = await import('../engine/rawColor');
    for (const [t, m] of [[2500, 0], [3200, 20], [5000, -30], [6500, 0], [9000, 50], [20000, -10]]) {
      const [x, y] = tempTintToXy(t, m);
      const r = xyToTempTint(x, y);
      expect(r.temp / t).toBeCloseTo(1, 2);
      expect(r.tint).toBeCloseTo(m, 0);
    }
    // 6500 K（色かぶり補正 0）は黒体の白（x 0.3135, y 0.3236。D65 の昼光はそれより少し緑寄り）
    const [x65, y65] = tempTintToXy(6500, 0);
    expect(x65).toBeCloseTo(0.3135, 3);
    expect(y65).toBeCloseTo(0.3236, 3);
    // EOS 6D の LibRaw の行列：昼光の倍率（pre_mul）は赤 2.22・青 1.42（緑を 1）
    const rc = {
      asShot: [1759 / 1024, 1, 2231 / 1024] as [number, number, number],
      camXyz: [[0.7034, -0.0804, -0.1014], [-0.442, 1.2564, 0.2058], [-0.0851, 0.1994, 0.5758]] as [[number, number, number], [number, number, number], [number, number, number]],
      rgbCam: [[1.9125, -1.0587, 0.1461], [-0.2249, 1.6466, -0.4217], [0.0099, -0.5093, 1.4994]] as [[number, number, number], [number, number, number], [number, number, number]],
    };
    const d = tempTintForMul(rc, [2.0931 / 0.9431, 1, 1.3414 / 0.9431]);
    expect(d.temp).toBeGreaterThan(6000);
    expect(d.temp).toBeLessThan(7000);
    const m = mulForTempTint(rc, d.temp, d.tint);
    expect(m[0]).toBeCloseTo(2.0931 / 0.9431, 2);
    expect(m[2]).toBeCloseTo(1.3414 / 0.9431, 2);
    // 撮影時の値（室内の照明）は昼光より低い色温度。撮影時のままなら倍率は 1
    const a = asShotTempTint(rc);
    expect(a.temp).toBeLessThan(5000);
    expect(rawWbRel(rc, 0, 0)).toEqual([1, 1, 1]);
    const rel = rawWbRel(rc, a.temp, a.tint);
    expect(rel[0]).toBeCloseTo(1, 1);
    expect(rel[2]).toBeCloseTo(1, 1);
  });
});

describe('露光量のカーブ', () => {
  it('黒は黒のまま、なめらかに単調に増え、0 段では何もしない', async () => {
    const { exposureFn } = await import('../engine/exposure');
    for (const ev of [-3, -1, -0.25, 0.7, 1, 3]) {
      const f = exposureFn(ev);
      expect(f(0)).toBe(0);
      let prev = -1;
      for (let x = 0.01; x < 1; x += 0.01) {
        const y = f(x);
        expect(y).toBeGreaterThan(prev);
        prev = y;
      }
    }
    expect(exposureFn(0)(0.37)).toBe(0.37);
  });

  it('測った値（JPEG の露光量）に近い：中間は 1 段で約 2.2 倍、明るくしても明るい所は飛びにくく、−2 段では白も下がる', async () => {
    const { exposureFn } = await import('../engine/exposure');
    const r1 = exposureFn(1)(0.2) / 0.2;
    expect(r1).toBeGreaterThan(2);
    expect(r1).toBeLessThan(2.4);
    expect(exposureFn(-1)(0.2) / 0.2).toBeCloseTo(0.4, 1);
    expect(exposureFn(2)(0.9)).toBeLessThan(0.997);
    expect(exposureFn(-1)(1)).toBeGreaterThan(0.98);
    expect(exposureFn(-2)(1)).toBeLessThan(0.6);
    // +1 段を 2 回 ≒ +2 段
    expect(Math.abs(exposureFn(1)(exposureFn(1)(0.1)) - exposureFn(2)(0.1))).toBeLessThan(0.02);
  });
});

describe('コントラストのカーブ', () => {
  it('曲線の中心が画像の明るさで動く：暗い画像ほど中心が低い（同じ中間の明るさが、暗い画像では明るく、明るい画像では暗くなる）', async () => {
    const { toneFn } = await import('../engine/exposure');
    const x = Math.pow(0.5, 2.2);
    const dark = toneFn(0, 100, 0.12)(x);
    const bright = toneFn(0, 100, 0.8)(x);
    expect(dark).toBeGreaterThan(x);
    expect(bright).toBeLessThan(x);
    // 黒と白は動かない、0 では何もしない
    expect(toneFn(0, 100, 0.5)(0)).toBe(0);
    expect(toneFn(0, 100, 0.5)(1)).toBeGreaterThan(0.999);
    expect(toneFn(0, 0, 0.5)(0.3)).toBe(0.3);
  });
});

describe('色温度・色かぶり補正', () => {
  const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : Math.pow((v / 255 + 0.055) / 1.055, 2.4));
  const enc = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  const apply = (rgb: Vec3, temp: number, tint = 0) => wbApply(rgb.map(lin) as Vec3, wbLog({ temp, tint }, DEFAULT_TUNING), DEFAULT_TUNING).map(enc);

  it('白は白のまま（どの色温度・色かぶりでも）', () => {
    for (const [t, m] of [[-100, 0], [-30, 0], [30, 0], [100, 0], [0, 60], [-50, -50]]) {
      expect(apply([255, 255, 255], t, m).every((v) => v > 254.5)).toBe(true);
    }
  });

  it('灰色の動きが測った値（JPEG の色温度 −30・+30）とほぼ同じで、明るいほど色づきが弱い', () => {
    const near = (a: number[], b: number[], tol: number) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
    expect(near(apply([128, 128, 128], -30), [110, 138, 177], 3)).toBe(true);
    expect(near(apply([128, 128, 128], 30), [177, 156, 123], 3)).toBe(true);
    expect(near(apply([230, 230, 230], -30), [225, 234, 249], 3)).toBe(true);
    const spread = (c: number[]) => Math.max(...c) - Math.min(...c);
    expect(spread(apply([242, 242, 242], -30))).toBeLessThan(spread(apply([128, 128, 128], -30)) / 3);
  });

  it('無補正なら値を変えない', () => {
    const c: Vec3 = [0.2, 0.5, 0.7];
    expect(wbApply(c, wbLog({ temp: 0, tint: 0 }, DEFAULT_TUNING), DEFAULT_TUNING)).toBe(c);
  });

  it('ホワイトバランスのスポイト：色かぶりした灰色が無彩色になる値を求める', () => {
    for (const rgb of [[177, 156, 123], [110, 138, 177], [140, 128, 150]] as Vec3[]) {
      const c = rgb.map(lin) as Vec3;
      const { temp, tint } = neutralizeWb(c, DEFAULT_TUNING, 0.5);
      const o = wbApply(c, wbLog({ temp, tint }, DEFAULT_TUNING), DEFAULT_TUNING).map(enc);
      expect(Math.max(...o) - Math.min(...o)).toBeLessThan(6);
    }
  });

  it('ホワイトバランスの自動：明るい写真でも、全部を白に張り付かせて無彩色とみなさない', () => {
    // 以前は明るい色で −100・−100（全部が白に張り付く）を選んでいた
    for (const rgb of [[216, 210, 206], [205, 204, 200], [177, 181, 185]] as Vec3[]) {
      const { temp, tint } = neutralizeWb(rgb.map(lin) as Vec3, DEFAULT_TUNING);
      expect(Math.abs(temp)).toBeLessThan(15);
      expect(Math.abs(tint)).toBeLessThan(15);
    }
  });

  it('ホワイトバランスの自動：灰色に近い所を重く見て、空のような色の多い所に引っぱられない', async () => {
    const { estimateLight } = await import('../engine/autoWb');
    // 8 割が青空、2 割が灰色の画像
    const w = 100, h = 50;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set(i < w * 40 ? [70, 120, 210, 255] : [140, 140, 140, 255], i * 4);
    const sky = neutralizeWb(estimateLight({ data, width: w, height: h } as ImageData), DEFAULT_TUNING);
    expect(Math.abs(sky.temp) + Math.abs(sky.tint)).toBeLessThan(10);
    // 少し黄色っぽく色かぶりした灰色の画像は、青へ打ち消す向きに直す（強い色かぶりは、空や夕焼けと見分けられないので控えめにしか直さない）
    for (let i = 0; i < w * h; i++) data.set(i % 2 ? [150, 135, 115, 255] : [110, 99, 84, 255], i * 4);
    const warm = neutralizeWb(estimateLight({ data, width: w, height: h } as ImageData), DEFAULT_TUNING);
    expect(warm.temp).toBeLessThan(-8);
  });
});
