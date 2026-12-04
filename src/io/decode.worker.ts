// ブラウザが直接読めない形式（TIFF）を RGBA に展開する Worker。
// 埋め込みのカラープロファイル（Adobe RGB など）は sRGB に変換する。
import UTIF from 'utif';
import { convertToSrgbInPlace, isSrgbLike, parseIcc } from './icc';
import { applyOrientation } from './orient';

function decodeTiff(buffer: ArrayBuffer) {
  const ifds = UTIF.decode(buffer);
  // 縮小版などではない、幅を持つ最初のページ（width は decodeImage の後でしか入らないので、幅のタグ t256 で見る）
  const page = ifds.find((p) => (p.t256 as number[] | undefined)?.[0]) ?? ifds[0];
  if (!page) throw new Error('TIFF に画像が含まれていません');
  // 色の数が 1（グレー）・3（RGB）・4（RGB＋透明度、CMYK）以外は正しく展開できないので、真っ黒な画像を作らずに断る
  const spp = (page.t277 as number[] | undefined)?.[0] ?? 1;
  if (![1, 3, 4].includes(spp)) throw new Error(`対応していない TIFF です（チャンネル数 ${spp}）`);
  UTIF.decodeImage(buffer, page, ifds);
  let data = new Uint8ClampedArray(UTIF.toRGBA8(page));
  let profile = '';
  const iccRaw = page.t34675 as Uint8Array | number[] | undefined;
  if (iccRaw) {
    const p = parseIcc(iccRaw instanceof Uint8Array ? iccRaw : new Uint8Array(iccRaw));
    if (p && !isSrgbLike(p)) {
      convertToSrgbInPlace(data, p);
      profile = p.description;
    }
  }
  const orientation = (page.t274 as number[] | undefined)?.[0] ?? 1;
  const o = applyOrientation(data, page.width, page.height, orientation);
  data = o.data;
  return { width: o.width, height: o.height, data, profile };
}

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = (e: MessageEvent<{ id: number; buffer: ArrayBuffer }>) => {
  const { id, buffer } = e.data;
  try {
    const r = decodeTiff(buffer);
    post({ id, ...r }, [r.data.buffer]);
  } catch (err) {
    post({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
