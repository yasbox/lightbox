import { Program, createTarget, deleteTarget, type Target } from './gl';
import * as S from './shaders';
import { DEFAULT_TUNING, type EditParams, type Tuning } from './params';
import { HS_N, hsLut } from './highlightsShadows';
import { rawDisplay, rawWbRel, type RawColor, type RawImage } from './rawColor';
import { drawRedact, FULL_RECT, REDACT_ORDER, type RedactRect } from './redactMask';
import { blurRadiusOf, fillRgb, type RedactSettings } from '../model/redact';
import { computeView, type ViewInfo, type ViewSpec } from './view';
import { DEFAULT_TONE_POINTS, EXP_LUT_N, exposureFn, exposureLut, toneFn, tonePoints, type TonePoints } from './exposure';
import type { GeometrySettings } from '../model/edit';

export type Vec3 = [number, number, number];

/** 0: なし、1: 白飛び・黒つぶれの警告、2: 白飛びだけ表示、3: 黒つぶれだけ表示 */
export type ClipMode = 0 | 1 | 2 | 3;

export interface RenderOptions {
  /** true にすると上下を反転して描く（readPixels の結果が画像の上から順になる） */
  flipY?: boolean;
  clipMode?: ClipMode;
  /** 書き出し用の出力シャープの強さ（0 でなし） */
  sharpen?: number;
  /** 元画像テクスチャ 1px が元のファイルの何 px にあたるか（縮小したプレビューなら 1 未満）。既定は 1 */
  srcScale?: number;
  /** モザイク（画像の一部をブラシで塗って隠す） */
  redact?: RedactSettings;
  /** 元画像のうち、いまの元画像テクスチャが受け持つ範囲（書き出しで切り抜き範囲だけを取り出したとき）。既定は全体 */
  redactRect?: RedactRect;
}

type ProgName =
  | 'pre'
  | 'smallPrep'
  | 'box'
  | 'sgCoef'
  | 'dzPrep'
  | 'min'
  | 'gfPrep'
  | 'gfCoef'
  | 'luma'
  | 'gauss'
  | 'nr'
  | 'blur'
  | 'glow'
  | 'main'
  | 'sharpen';

/**
 * 補正処理の本体。プレビュー・100%表示・書き出しで同じものを使う。
 * 1. 解析：切り抜き範囲全体を縮小した画像から、局所処理（ハイライト・シャドウ・明瞭度・かすみの除去）の係数を求める
 * 2. 出力：指定した範囲・倍率で元画像を読み、解析結果を使って補正する
 * 解析は画像全体から求めるので、100%表示やタイル分割でも見え方が変わらない。
 */
export class Renderer {
  readonly gl: WebGL2RenderingContext;
  tuning: Tuning = { ...DEFAULT_TUNING };
  /** 元画像から推定した大気光（リニア RGB）。かすみの除去で使う。 */
  airlight: Vec3 = [1, 1, 1];
  /** 露光量の表（シェーダーへ渡す。横 EXP_LUT_N × 縦 1） */
  private expLut: WebGLTexture;
  private expLutKey = '';
  /** ハイライト・シャドウの表（横 HS_N × 縦 4） */
  private hsLut: WebGLTexture;
  /** 元画像を小さく縮めた画素（RGBA8、sRGB）。コントラストの曲線の中心を決める、画像の明るさの対数平均に使う */
  private statPx?: Uint8Array;
  /** RAW のときの色の情報（JPEG などは null） */
  private raw: RawColor | null = null;
  /** RAW を小さく縮めた画素（カメラの色、リニア、赤・緑・青の順）。statPx の代わりに使う */
  private rawStat?: Float32Array;
  /** いま描いている RAW のホワイトバランスの倍率と露光量（2^段） */
  private rawRel: [number, number, number] = [1, 1, 1];
  private rawGain = 1;
  /** モザイクの範囲の画像（モザイク・ぼかし・塗りつぶしの順に 1 枚ずつ）、描くキャンバス、作ったときの塗り、塗りがあるか */
  private maskTex: WebGLTexture[] = [];
  private maskCanvas: OffscreenCanvas[] = [];
  private maskKey = ['', '', ''];
  private maskOn: [number, number, number] = [0, 0, 0];
  private redactOn = false;
  private redact?: RedactSettings;
  /** 元画像の長辺（いまの元画像テクスチャの画素で。モザイクのブロック・ぼかしの大きさの基準） */
  private redactLong = 1;
  private midKey = '';
  private mid = 0.5;
  private ptsKey = '';
  private pts: TonePoints = DEFAULT_TONE_POINTS;
  /** ハイライトの範囲の基準にする「写真の白」（知覚的な明るさ）。解析のたびに求める */
  /** ハイライト・シャドウの基準：解析用の縮小画像の明るさの対数平均と、リニアの平均の明るさ（どちらも log2） */
  private hsRef: [number, number] = [-2, -2];
  /** 元画像テクスチャの大きさ（向き補正後） */
  srcW = 0;
  srcH = 0;
  contextLost = false;

  private readonly vao: WebGLVertexArrayObject;
  private readonly p: Record<ProgName, Program>;
  private src?: WebGLTexture;
  private srcVersion = 0;
  private lin?: Target;
  private lumA?: Target;
  private lumB?: Target;
  private nrA?: Target;
  private nrB?: Target;
  private bl?: Target;
  private shA?: Target;
  private shB?: Target;
  private post?: Target;
  private aLin?: Target;
  private sA?: Target;
  private sB?: Target;
  private sCoef?: Target;
  private hCoef?: Target;
  private mCoef?: Target;
  private gA?: Target;
  private gB?: Target;
  private dA?: Target;
  private dB?: Target;
  private dCoef?: Target;
  private analysisKey = '';
  private seed = 0;

  constructor(
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    opts: { preserveDrawingBuffer?: boolean } = {},
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: opts.preserveDrawingBuffer ?? false,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 が使えません');
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('EXT_color_buffer_float が使えません');
    if (!gl.getExtension('OES_texture_float_linear')) throw new Error('OES_texture_float_linear が使えません');
    this.gl = gl;

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
    });

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('VAO を作成できません');
    this.vao = vao;

    const lut = gl.createTexture();
    if (!lut) throw new Error('テクスチャを作成できません');
    this.expLut = lut;
    gl.bindTexture(gl.TEXTURE_2D, lut);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, EXP_LUT_N, 1);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    this.uploadExpLut(0, 0, 0.5, 0, 0, DEFAULT_TONE_POINTS);
    const hs = gl.createTexture();
    if (!hs) throw new Error('テクスチャを作成できません');
    this.hsLut = hs;
    gl.bindTexture(gl.TEXTURE_2D, hs);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, HS_N, 4);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HS_N, 4, gl.RED, gl.FLOAT, hsLut());

    for (let k = 0; k < 3; k++) {
      const mk = gl.createTexture();
      if (!mk) throw new Error('テクスチャを作成できません');
      this.maskTex.push(mk);
      this.maskCanvas.push(new OffscreenCanvas(1, 1));
      gl.bindTexture(gl.TEXTURE_2D, mk);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    }

    const P = (fs: string, samplers: string[] = ['uTex']) => new Program(gl, S.VS, fs, samplers);
    this.p = {
      pre: P(S.PRE_FS, ['uSrc', 'uExpLut', 'uMaskM', 'uMaskB']),
      smallPrep: P(S.SMALL_PREP_FS, ['uLin']),
      box: P(S.BOX_BLUR_FS),
      sgCoef: P(S.SELF_GUIDED_COEF_FS),
      dzPrep: P(S.DZ_PREP_FS, ['uLin']),
      min: P(S.MIN_FILTER_FS),
      gfPrep: P(S.GF_PREP_FS),
      gfCoef: P(S.GF_COEF_FS),
      luma: P(S.LUMA_FS, ['uLin', 'uExpLut']),
      gauss: P(S.GAUSS_FS),
      nr: P(S.NR_FS),
      blur: P(S.BLUR_FS, ['uTex', 'uOrig']),
      glow: P(S.GLOW_FS),
      main: P(S.MAIN_FS, ['uLin', 'uCoef', 'uTexBlur', 'uDzCoef', 'uSrc', 'uLinRef', 'uSharpBlur', 'uRegionCoef', 'uExpLut', 'uHsLut', 'uTexMCoef', 'uGlow', 'uMaskM', 'uMaskB', 'uMaskF']),
      sharpen: P(S.SHARPEN_FS),
    };
  }

  info() {
    const gl = this.gl;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    };
  }

  /** 露光量・コントラストの表を作り直して GPU へ送る */
  private uploadExpLut(ev: number, contrast: number, mid: number, whites: number, blacks: number, pts: TonePoints) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.expLut);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, EXP_LUT_N, 1, gl.RED, gl.FLOAT, exposureLut(ev, contrast, mid, whites, blacks, pts));
    this.expLutKey = lutKey(ev, contrast, mid, whites, blacks, pts);
  }

  /**
   * 縮めた元画像の各画素に、色温度・色かぶり補正と露光量（exp）を掛けた色を順に渡す（統計用）。
   * RAW は入口の変換（ホワイトバランス・露光量・初めの見た目）の後に exp を掛ける
   */
  private forEachStat(wbL: Vec3, exp: ((x: number) => number) | undefined, fn: (c: Vec3) => void) {
    const raw = this.raw;
    const rs = this.rawStat;
    if (raw && rs) {
      for (let i = 0; i < rs.length; i += 3) {
        const c = rawDisplay([rs[i], rs[i + 1], rs[i + 2]], raw, this.rawRel, this.rawGain);
        fn(exp ? wbApply(c, [0, 0, 0], this.tuning, exp) : c);
      }
      return;
    }
    const px = this.statPx;
    if (!px) return;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) continue;
      fn(wbApply([LIN8[px[i]], LIN8[px[i + 1]], LIN8[px[i + 2]]], wbL, this.tuning, exp));
    }
  }

  /** 色温度・色かぶり補正、露光量、コントラストを掛けた後の、画像の白・黒の位置（白レベル・黒レベルの効き方を決める） */
  private imagePoints(wbL: Vec3, ev: number, contrast: number, mid: number): TonePoints {
    const key = `${wbL.join(',')},${ev},${contrast},${mid},${this.rawRel.join(',')},${this.rawGain}`;
    if (key === this.ptsKey) return this.pts;
    const f = toneFn(ev, contrast, mid);
    const us: number[] = [];
    this.forEachStat(wbL, f, (c) => us.push(Math.pow(Math.max(0, 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]), 1 / 2.2)));
    if (!us.length) return DEFAULT_TONE_POINTS;
    us.sort((a, b) => a - b);
    const pc = (q: number) => us[Math.min(us.length - 1, Math.floor(q * us.length))];
    this.pts = tonePoints({ p001: pc(0.001), p99: pc(0.99) });
    this.ptsKey = key;
    return this.pts;
  }

  /** 色温度・色かぶり補正と露光量を掛けた後の、画像の明るさの対数平均（知覚的）。コントラストの曲線の中心を決める */
  private imageMid(wbL: Vec3, ev: number): number {
    const key = `${wbL.join(',')},${ev},${this.rawRel.join(',')},${this.rawGain}`;
    if (key === this.midKey) return this.mid;
    const fe = ev !== 0 ? exposureFn(ev) : undefined;
    let s = 0;
    let n = 0;
    this.forEachStat(wbL, fe, (c) => {
      s += Math.log(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] + 1e-4);
      n++;
    });
    this.mid = n ? +Math.pow(Math.exp(s / n), 1 / 2.2).toFixed(4) : 0.5;
    this.midKey = key;
    return this.mid;
  }

  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
  }

  /** 元画像（向き補正済み、任意の倍率）を GPU へ転送する */
  setSource(source: TexImageSource, width: number, height: number) {
    const gl = this.gl;
    const { src, levels } = this.newSourceTexture(width, height, gl.RGBA8);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.raw = null;
    this.rawStat = undefined;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // 小さく縮めた段（長辺 128px 前後）を読み取っておく（コントラストの曲線の中心・白レベルと黒レベルの白・黒の位置を求めるのに使う）
    const lv = Math.max(0, Math.min(levels - 1, Math.floor(Math.log2(Math.max(width, height) / 128))));
    const sw = Math.max(1, width >> lv);
    const sh = Math.max(1, height >> lv);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src, lv);
    const px = new Uint8Array(sw * sh * 4);
    gl.readPixels(0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    this.statPx = px;
    this.finishSource(src);
  }

  /** 新しい元画像のテクスチャを作る（大きさを確かめ、古いものは捨てる） */
  private newSourceTexture(width: number, height: number, format: number): { src: WebGLTexture; levels: number } {
    const gl = this.gl;
    const max = this.maxTextureSize;
    if (width > max || height > max) {
      throw new Error(`画像が大きすぎます（${width}×${height}、GPU の上限 ${max}px）`);
    }
    if (this.src) gl.deleteTexture(this.src);
    this.src = undefined;
    this.srcW = width;
    this.srcH = height;
    const src = gl.createTexture();
    if (!src) throw new Error('テクスチャを作成できません');
    gl.bindTexture(gl.TEXTURE_2D, src);
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, format, width, height);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    return { src, levels };
  }

  private finishSource(src: WebGLTexture) {
    this.midKey = '';
    this.ptsKey = '';
    this.src = src;
    this.srcVersion++;
    this.analysisKey = '';
  }

  /**
   * RAW を GPU へ転送する（カメラの色、撮影時のホワイトバランスで白を合わせた 16bit・リニアの RGBA、撮影時の向きを反映済み）。
   * 16bit の整数のまま載せられない GPU では、半精度の浮動小数にして載せる
   */
  setRawSource(img: RawImage) {
    const gl = this.gl;
    const { width, height, rgba16 } = img;
    const norm16 = !!gl.getExtension('EXT_texture_norm16');
    // EXT_texture_norm16 の RGBA16_EXT
    const { src } = this.newSourceTexture(width, height, norm16 ? 0x805b : gl.RGBA16F);
    if (norm16) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_SHORT, rgba16);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.HALF_FLOAT, toHalf(rgba16));
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.raw = img.color;
    this.rawStat = rawStatOf(rgba16, width, height, 128);
    this.statPx = undefined;
    this.finishSource(src);
  }

  /** RAW かどうか */
  get isRaw(): boolean {
    return !!this.raw;
  }

  /**
   * モザイクの範囲の画像を、効果ごとに塗りが変わったときだけ描き直して GPU へ送る（元画像の長辺 2048px まで。
   * キャンバスから読み出さずにそのまま送る）
   */
  private prepareRedact(redact: RedactSettings | undefined, rect: RedactRect = FULL_RECT) {
    this.redact = redact;
    this.redactLong = Math.max(this.srcW / (rect.x1 - rect.x0), this.srcH / (rect.y1 - rect.y0));
    const long = Math.min(2048, Math.max(this.srcW, this.srcH));
    const k = long / Math.max(this.srcW, this.srcH);
    const w = Math.max(1, Math.round(this.srcW * k));
    const h = Math.max(1, Math.round(this.srcH * k));
    const gl = this.gl;
    REDACT_ORDER.forEach((kind, i) => {
      const list = redact ? redact.strokes.filter((s) => s.kind === kind) : [];
      this.maskOn[i] = list.some((s) => !s.erase) ? 1 : 0;
      if (!this.maskOn[i]) return;
      const key = `${w}x${h}:${JSON.stringify(rect)}:${JSON.stringify(list)}`;
      if (key === this.maskKey[i]) return;
      drawRedact(this.maskCanvas[i], list, w, h, rect);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTex[i]);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.maskCanvas[i]);
      this.maskKey[i] = key;
    });
    this.redactOn = this.maskOn.some((v) => v);
  }

  /** モザイクの値をシェーダーへ渡す（入口） */
  private setRedactUniforms(pr: Program) {
    pr.i('uRedact', this.redactOn ? 1 : 0);
    if (!this.redactOn || !this.redact) return;
    pr.v3('uMaskOn', this.maskOn);
    pr.f('uMosaicPx', Math.max(1, (this.redact.mosaicSize / 100) * this.redactLong));
    pr.f('uBlurPx', Math.max(1, blurRadiusOf(this.redact.blurAmount) * this.redactLong));
  }

  /** RAW の入口の変換のための値をシェーダーへ渡す */
  private setRawUniforms(pr: Program) {
    const raw = this.raw;
    pr.i('uRaw', raw ? 1 : 0);
    if (!raw) return;
    pr.v3('uRawMul', this.rawRel);
    pr.v3('uRawM0', raw.rgbCam[0]);
    pr.v3('uRawM1', raw.rgbCam[1]);
    pr.v3('uRawM2', raw.rgbCam[2]);
    pr.f('uRawGain', this.rawGain);
  }

  hasImage() {
    return !!this.src;
  }

  /** 出力の大きさなどを事前に知る（描画はしない） */
  view(geom: GeometrySettings, spec: ViewSpec): ViewInfo {
    return computeView(geom, this.srcW, this.srcH, spec, this.tuning.gridSize);
  }

  render(params: EditParams, geom: GeometrySettings, spec: ViewSpec, opts: RenderOptions = {}): ViewInfo | null {
    const gl = this.gl;
    if (!this.src || this.contextLost) return null;
    const T = this.tuning;
    const v = this.view(geom, spec);
    // RAW：ホワイトバランス（ケルビン）と露光量は入口で掛けるので、後ろの補正には「ホワイトバランスなし・露光量 0」として渡す
    const raw = this.raw;
    this.rawRel = raw ? rawWbRel(raw, params.rawTemp, params.rawTint) : [1, 1, 1];
    this.rawGain = raw ? Math.pow(2, params.exposure) : 1;
    const wbL: Vec3 = raw ? [0, 0, 0] : wbLog(params, T);
    const ev = raw ? 0 : params.exposure;
    this.prepareRedact(opts.redact, opts.redactRect);
    const mid = params.contrast !== 0 ? this.imageMid(wbL, ev) : 0.5;
    const pts = params.whites !== 0 || params.blacks !== 0 ? this.imagePoints(wbL, ev, params.contrast, mid) : DEFAULT_TONE_POINTS;
    if (lutKey(ev, params.contrast, mid, params.whites, params.blacks, pts) !== this.expLutKey) this.uploadExpLut(ev, params.contrast, mid, params.whites, params.blacks, pts);
    const expOn = ev !== 0 || params.contrast !== 0 || params.whites !== 0 || params.blacks !== 0;
    const useDz = params.dehaze !== 0;
    // 白レベル・黒レベルも「写真の白・黒」を使うので解析する
    const useTex = params.texture !== 0;
    const useCoef = params.highlights !== 0 || params.shadows !== 0 || params.clarity !== 0 || useDz || useTex;
    const useSharp = params.sharpenAmount > 0;
    const useNr = params.noiseLuminance > 0 || params.noiseColor > 0;
    const useBlur = params.blur > 0;
    // ソフトフォーカスのにじみの広がり（ガウスの σ。切り抜き範囲の長辺に対する割合：0.4%〜6.4%）。0 なら使わない
    const glow = params.softFocus > 0 ? 0.004 * Math.pow(2, (params.softFocusSpread / 100) * 4) : 0;
    // 大気光（霞の色）も、写真と同じくホワイトバランスと露光量のカーブを通した値にする
    const A = wbApply(this.airlight, wbL, T, expOn ? toneFn(ev, params.contrast, mid, params.whites, params.blacks, pts) : undefined);
    // 出力 1px が元画像の何 px にあたるか（シャープ・ノイズ軽減・粒子の大きさを元画像の画素で決めるため）
    const origScale = (v.fullOutLong / Math.max(v.cropPx.w, v.cropPx.h)) * (opts.srcScale ?? 1);

    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    const an = this.ensureAnalysisTargets(v.analysis.w, v.analysis.h);
    if (useCoef || useDz || glow > 0) {
      const key = JSON.stringify([this.srcVersion, v.analysis, wbL, ev, this.rawRel, this.rawGain, this.redactOn ? [this.maskOn[0] && this.maskKey[0], this.maskOn[1] && this.maskKey[1], this.redact?.mosaicSize, this.redact?.blurAmount] : 0, params.contrast, mid, params.whites, params.blacks, pts, useCoef, useDz, glow, T, A, spec.mode]);
      if (key !== this.analysisKey) {
        this.analyze(v, wbL, expOn, A, useCoef, useDz, glow);
        this.analysisKey = key;
      }
    }

    const out = this.ensureOutTargets(v.outW, v.outH, { lum: useTex, nr: useNr, sharp: useSharp, blur: useBlur });
    this.draw(this.p.pre, out.lin, [this.src, this.expLut, this.maskTex[0], this.maskTex[1]], (pr) => {
      pr.m3('uM', v.m);
      pr.i('uMode', v.aligned ? 0 : 1);
      pr.f('uLod', 0);
      pr.i('uTransparent', spec.mode === 'bbox' ? 1 : 0);
      pr.v2('uOutSize', v.outW, v.outH);
      pr.v3('uWbL', wbL);
      pr.i('uExpOn', 0);
      pr.f('uWbU0', T.wbU0);
      pr.f('uWbQ', T.wbQ);
      this.setRawUniforms(pr);
      this.setRedactUniforms(pr);
    });

    // ノイズ軽減（以降の処理はノイズ軽減後の画像を使う）
    let input = out.lin;
    if (useNr && out.nrA && out.nrB) {
      const sl = params.noiseLuminance / 100;
      const sc = params.noiseColor / 100;
      const { sigL, sigC, rL, rC } = nrRadii(params, origScale);
      const set = (pr: Program, pass: number) => {
        pr.i('uPass', pass);
        gl.uniform2i(pr.loc('uDir'), pass === 0 ? 1 : 0, pass === 0 ? 0 : 1);
        pr.i('uRL', rL);
        pr.f('uSigL', sigL);
        pr.f('uRangeL', 0.01 + 0.07 * sl);
        pr.i('uRC', rC);
        pr.i('uStepC', Math.max(1, Math.floor(rC / 8)));
        pr.f('uSigC', sigC);
        pr.f('uRangeC', 0.02 + 0.1 * sc);
      };
      this.draw(this.p.nr, out.nrA, [out.lin.tex], (pr) => set(pr, 0));
      this.draw(this.p.nr, out.nrB, [out.nrA.tex], (pr) => set(pr, 1));
      input = out.nrB;
    }

    // ぼかし（ノイズ軽減の後、テクスチャ・シャープより前。元の写真の細かすぎる輪郭を柔らかくする）
    if (useBlur && out.nrA && out.nrB) {
      const sigma = blurSigma(params, origScale);
      // 横の結果は nrA に。縦の結果は、ノイズ軽減を使っていれば別の領域に（nrB がぼかす前の画像なので）
      const dst = input === out.nrB ? out.bl : out.nrB;
      if (dst) {
        const src = input;
        const set = (pr: Program, pass: number) => {
          pr.i('uPass', pass);
          gl.uniform2i(pr.loc('uDir'), pass === 0 ? 1 : 0, pass === 0 ? 0 : 1);
          pr.i('uR', Math.ceil(sigma * 3));
          pr.f('uSigma', sigma);
          pr.f('uMix', params.blur / 100);
        };
        this.draw(this.p.blur, out.nrA, [src.tex, src.tex], (pr) => set(pr, 0));
        this.draw(this.p.blur, dst, [out.nrA.tex, src.tex], (pr) => set(pr, 1));
        input = dst;
      }
    }

    if (useTex && out.lumA && out.lumB) {
      this.blurLuma(input, out.lumA, out.lumB, false, textureSigma(T, v), expOn, wbL);
    }
    if (useSharp && out.shA && out.shB) {
      this.blurLuma(input, out.shA, out.shB, true, sharpenSigma(params, origScale), expOn, wbL);
    }

    const sharpen = opts.sharpen ?? 0;
    const mainTarget = sharpen > 0 ? this.ensurePost(v.outW, v.outH) : null;
    if (!mainTarget) this.resizeCanvas(v.outW, v.outH);
    const texBlur = useTex && out.lumA ? out.lumA.tex : an.sCoef.tex;
    const sharpBlur = useSharp && out.shA ? out.shA.tex : an.sCoef.tex;
    const winW = v.win.x1 - v.win.x0;
    const winH = v.win.y1 - v.win.y0;
    this.seed = (this.seed + 1) % 1024;
    this.draw(this.p.main, mainTarget, [input.tex, an.sCoef.tex, texBlur, an.dCoef.tex, this.src, out.lin.tex, sharpBlur, an.hCoef.tex, this.expLut, this.hsLut, an.mCoef.tex, an.gB.tex, ...this.maskTex], (pr) => {
      pr.m3('uM', v.m);
      // RAW は元の 8bit の値が無いので、補正前の値を基準にする
      pr.i('uExact', v.aligned && !raw ? 1 : 0);
      pr.v4('uWin', v.win.x0, v.win.y0, v.win.x1, v.win.y1);
      pr.v2('uOutSize', v.outW, v.outH);
      pr.v2('uFullOut', v.outW / winW, v.outH / winH);
      pr.f('uCropAspect', v.cropPx.w / v.cropPx.h);
      pr.i('uClipMode', opts.clipMode ?? 0);
      pr.i('uUseCoef', useCoef ? 1 : 0);
      pr.i('uUseTex', useTex ? 1 : 0);
      pr.i('uUseDz', useDz ? 1 : 0);
      pr.i('uUseSharp', useSharp ? 1 : 0);
      pr.i('uFlipY', opts.flipY ? 1 : 0);
      pr.f('uSeed', this.seed * 17.0);
      pr.v3('uA', A);
      pr.v3('uWbL', wbL);
      pr.i('uExpOn', expOn ? 1 : 0);
      pr.f('uWbU0', T.wbU0);
      pr.f('uWbQ', T.wbQ);
      pr.f('uHighlights', params.highlights / 100);
      pr.f('uShadows', params.shadows / 100);
      pr.f('uTexture', params.texture / 100);
      pr.f('uSoft', params.softFocus / 100);
      pr.i('uSoftType', params.softFocusType);
      pr.f('uClarity', params.clarity / 100);
      pr.f('uDehaze', params.dehaze / 100);
      pr.f('uVibrance', vibranceAmount(params.vibrance, T));
      pr.f('uSaturation', params.saturation / 100);
      pr.i('uMono', params.monochrome ? 1 : 0);
      pr.f('uVigAmount', params.vignetteAmount / 100);
      pr.f('uVigMid', params.vignetteMidpoint / 100);
      pr.f('uVigRound', params.vignetteRoundness / 100);
      pr.f('uVigFeather', params.vignetteFeather / 100);
      pr.f('uVigHi', params.vignetteHighlights / 100);
      pr.f('uGrainAmount', params.grainAmount / 100);
      // 粒の大きさ：元画像で 0.8〜5px
      pr.f('uGrainCell', (0.8 + (params.grainSize / 100) * 4.2) * origScale);
      pr.f('uGrainRough', params.grainRoughness / 100);
      pr.f('uSharpen', params.sharpenAmount / 100);
      pr.f('uSharpDetail', params.sharpenDetail / 100);
      pr.f('uSharpMask', params.sharpenMasking / 100);
      pr.v2('uHsRef', this.hsRef[0], this.hsRef[1]);
      pr.i('uRedact', this.redactOn ? 1 : 0);
      pr.v3('uMaskOn', this.maskOn);
      pr.v3('uFill', this.redact ? fillRgb(this.redact.fillColor) : [0, 0, 0]);
      pr.f('uKC', T.kC);
      pr.f('uKT', T.kT);
      pr.f('uKTNeg', T.kTNeg);
      pr.f('uKTM', T.kTM);
      pr.f('uKTMNeg', T.kTMNeg);
      pr.f('uTexEdgeM', T.texEdgeM);
      pr.f('uTexEdge', T.texEdge);
      pr.f('uDzStrength', T.dzStrength);
      pr.f('uDzToe', T.dzToe);
      pr.f('uDzLocal', T.dzLocal);
      pr.f('uDzSat', T.dzSat);
      pr.f('uDzNegVeil', T.dzNegVeil);
      pr.f('uDzNegLocal', T.dzNegLocal);
      pr.f('uDzNegBright', T.dzNegBright);
      pr.f('uSatKPos', T.satKPos);
    });

    if (mainTarget) {
      this.resizeCanvas(v.outW, v.outH);
      this.draw(this.p.sharpen, null, [mainTarget.tex], (pr) => {
        pr.f('uAmount', sharpen);
        pr.f('uRadius', 0.8);
      });
    }
    return v;
  }

  /** 輝度を取り出してガウスぼかしをかける（結果は dst） */
  private blurLuma(input: Target, dst: Target, tmp: Target, perceptual: boolean, sigma: number, expOn: boolean, wbL: Vec3) {
    const r = Math.ceil(sigma * 3);
    this.draw(this.p.luma, dst, [input.tex, this.expLut], (pr) => {
      pr.i('uPerc', perceptual ? 1 : 0);
      pr.i('uExpOn', expOn ? 1 : 0);
      pr.v3('uWbL', wbL);
      pr.f('uWbU0', this.tuning.wbU0);
      pr.f('uWbQ', this.tuning.wbQ);
    });
    this.draw(this.p.gauss, tmp, [dst.tex], (pr) => {
      pr.v2('uStep', 1 / dst.w, 0);
      pr.f('uSigma', sigma);
      pr.i('uR', r);
    });
    this.draw(this.p.gauss, dst, [tmp.tex], (pr) => {
      pr.v2('uStep', 0, 1 / dst.h);
      pr.f('uSigma', sigma);
      pr.i('uR', r);
    });
  }

  /**
   * タイルに分けて描くときに周りに付ける余白（出力の px）。
   * 各画素の結果が、どれだけ離れた画素まで影響を受けるか（ノイズ軽減 → ぼかし → テクスチャ／シャープ → 出力シャープ）の合計。
   */
  tileMargin(params: EditParams, geom: GeometrySettings, spec: ViewSpec, srcScale = 1): number {
    const v = this.view(geom, spec);
    const origScale = (v.fullOutLong / Math.max(v.cropPx.w, v.cropPx.h)) * srcScale;
    const nr = params.noiseLuminance > 0 || params.noiseColor > 0 ? nrRadii(params, origScale) : { rL: 0, rC: 0 };
    const tex = params.texture !== 0 ? Math.ceil(textureSigma(this.tuning, v) * 3) : 0;
    const sharp = params.sharpenAmount > 0 ? Math.ceil(sharpenSigma(params, origScale) * 3) + 1 : 0;
    const blur = params.blur > 0 ? Math.ceil(blurSigma(params, origScale) * 3) : 0;
    return Math.max(nr.rL, nr.rC) + blur + Math.max(tex, sharp) + 2;
  }

  /** 直前に描いた結果を読み出す。render(…, { flipY: true }) の直後に呼ぶと上から順の行になる。 */
  readPixels(): ImageData {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const data = new Uint8ClampedArray(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return new ImageData(data, w, h);
  }

  /** GPU の処理完了を待つ（速度計測用） */
  sync() {
    const gl = this.gl;
    const px = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }

  /** 元画像と出力用の大きなテクスチャを解放する */
  releaseImage() {
    const gl = this.gl;
    if (this.src) gl.deleteTexture(this.src);
    this.src = undefined;
    for (const t of [this.lin, this.lumA, this.lumB, this.nrA, this.nrB, this.bl, this.shA, this.shB, this.post]) deleteTarget(gl, t);
    this.lin = this.lumA = this.lumB = this.nrA = this.nrB = this.bl = this.shA = this.shB = this.post = undefined;
    this.analysisKey = '';
  }

  dispose() {
    this.releaseImage();
    for (const t of [this.aLin, this.sA, this.sB, this.sCoef, this.hCoef, this.mCoef, this.gA, this.gB, this.dA, this.dB, this.dCoef]) deleteTarget(this.gl, t);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private analyze(v: ViewInfo, wbL: Vec3, expOn: boolean, A: Vec3, useCoef: boolean, useDz: boolean, glow: number) {
    const T = this.tuning;
    const { aLin, sA, sB, sCoef, hCoef, mCoef, gA, gB, dA, dB, dCoef } = this.ensureAnalysisTargets(v.analysis.w, v.analysis.h);
    const long = Math.max(v.analysis.w, v.analysis.h);
    this.draw(this.p.pre, aLin, [this.src!, this.expLut, this.maskTex[0], this.maskTex[1]], (pr) => {
      pr.m3('uM', v.analysis.m);
      pr.i('uMode', 2);
      pr.f('uLod', v.analysis.lod);
      pr.i('uTransparent', 0);
      pr.v2('uOutSize', v.analysis.w, v.analysis.h);
      pr.v3('uWbL', wbL);
      pr.i('uExpOn', expOn ? 1 : 0);
      pr.f('uWbU0', T.wbU0);
      pr.f('uWbQ', T.wbQ);
      this.setRawUniforms(pr);
      this.setRedactUniforms(pr);
    });
    if (useCoef) {
      this.hsRef = this.measureRefs(aLin);
      const r1 = Math.max(1, Math.round(T.baseRadius * long));
      const r2 = Math.max(1, Math.round(T.clarityRadius * long));
      this.draw(this.p.smallPrep, sA, [aLin.tex]);
      this.boxBlur(sA, sB, sA, r1, r2);
      this.draw(this.p.sgCoef, sB, [sA.tex], (pr) => {
        pr.f('uEps1', T.baseEps);
        pr.f('uEps2', T.clarityEps);
      });
      this.boxBlur(sB, sA, sCoef, r1, r2);
      // ハイライト・シャドウのまとまり：広い範囲で、輪郭を保ってならした明るさ（まとまりごとに同じ段数だけ動かし、中の明暗の比を保つ）
      const r4 = Math.max(1, Math.round(T.hsRadius * long));
      this.draw(this.p.smallPrep, sA, [aLin.tex]);
      this.boxBlur(sA, sB, sA, r4, r4);
      this.draw(this.p.sgCoef, sB, [sA.tex], (pr) => {
        pr.f('uEps1', T.hsEps);
        pr.f('uEps2', T.hsEps);
      });
      this.boxBlur(sB, sA, hCoef, r4, r4);
      // テクスチャの中くらいの明暗差の基準：輪郭を保ってならした明るさ
      const r5 = Math.max(1, Math.round(T.texMRadius * long));
      this.draw(this.p.smallPrep, sA, [aLin.tex]);
      this.boxBlur(sA, sB, sA, r5, r5);
      this.draw(this.p.sgCoef, sB, [sA.tex], (pr) => {
        pr.f('uEps1', T.texMEps);
        pr.f('uEps2', T.texMEps);
      });
      this.boxBlur(sB, sA, mCoef, r5, r5);
    }
    if (glow > 0) {
      // ソフトフォーカスのにじみ：解析用の縮小画像をガウスでぼかす（横・縦）
      const sigma = Math.max(0.5, glow * long);
      const r = Math.ceil(sigma * 3);
      this.draw(this.p.glow, gA, [aLin.tex], (pr) => {
        pr.v2('uStep', 1 / aLin.w, 0);
        pr.f('uSigma', sigma);
        pr.i('uR', r);
      });
      this.draw(this.p.glow, gB, [gA.tex], (pr) => {
        pr.v2('uStep', 0, 1 / gA.h);
        pr.f('uSigma', sigma);
        pr.i('uR', r);
      });
    }
    if (useDz) {
      const rd = Math.max(1, Math.round(T.dzPatch * long));
      const rg = Math.max(1, Math.round(T.dzRadius * long));
      this.draw(this.p.dzPrep, dA, [aLin.tex], (pr) => pr.v3('uA', A));
      this.draw(this.p.min, dB, [dA.tex], (pr) => {
        pr.v2('uStep', 1 / dA.w, 0);
        pr.i('uR', rd);
      });
      this.draw(this.p.min, dA, [dB.tex], (pr) => {
        pr.v2('uStep', 0, 1 / dA.h);
        pr.i('uR', rd);
      });
      this.draw(this.p.gfPrep, dB, [dA.tex]);
      this.boxBlur(dB, dA, dB, rg, rg);
      this.draw(this.p.gfCoef, dA, [dB.tex], (pr) => pr.f('uEps', T.dzEps));
      this.boxBlur(dA, dB, dCoef, rg, rg);
    }
  }

  /**
   * ハイライト・シャドウの基準：解析用の縮小画像（色温度・露光量・コントラスト・白レベル・黒レベルの後）の、
   * 明るさの対数平均（ハイライト用）とリニアの平均の明るさ（シャドウ用）。どちらも log2
   */
  private measureRefs(t: Target): [number, number] {
    const gl = this.gl;
    const px = new Float32Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, px);
    let sl = 0;
    let sm = 0;
    const n = t.w * t.h;
    for (let i = 0; i < px.length; i += 4) {
      const y = Math.max(0, 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
      sl += Math.log2(Math.max(y, 1e-4));
      sm += y;
    }
    return [sl / n, Math.log2(Math.max(sm / n, 1e-4))];
  }

  private resizeCanvas(w: number, h: number) {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  private draw(prog: Program, target: Target | null, inputs: WebGLTexture[], set?: (p: Program) => void) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, target ? target.w : this.canvas.width, target ? target.h : this.canvas.height);
    gl.useProgram(prog.prog);
    for (let i = 0; i < inputs.length; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, inputs[i]);
    }
    set?.(prog);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private boxBlur(src: Target, tmp: Target, dst: Target, r1: number, r2: number) {
    this.draw(this.p.box, tmp, [src.tex], (pr) => {
      pr.v2('uStep', 1 / src.w, 0);
      pr.i('uR1', r1);
      pr.i('uR2', r2);
    });
    this.draw(this.p.box, dst, [tmp.tex], (pr) => {
      pr.v2('uStep', 0, 1 / tmp.h);
      pr.i('uR1', r1);
      pr.i('uR2', r2);
    });
  }

  private ensureAnalysisTargets(w: number, h: number) {
    const gl = this.gl;
    if (!this.aLin || this.aLin.w !== w || this.aLin.h !== h) {
      for (const t of [this.aLin, this.sA, this.sB, this.sCoef, this.hCoef, this.mCoef, this.gA, this.gB, this.dA, this.dB, this.dCoef]) deleteTarget(gl, t);
      // 分散の計算に精度が要るので 32bit 浮動小数にする
      const mk = () => createTarget(gl, w, h, gl.RGBA32F);
      this.aLin = mk();
      this.sA = mk();
      this.sB = mk();
      this.sCoef = mk();
      this.hCoef = mk();
      this.mCoef = mk();
      this.gA = mk();
      this.gB = mk();
      this.dA = mk();
      this.dB = mk();
      this.dCoef = mk();
      this.analysisKey = '';
    }
    return {
      aLin: this.aLin,
      sA: this.sA!,
      sB: this.sB!,
      sCoef: this.sCoef!,
      hCoef: this.hCoef!,
      mCoef: this.mCoef!,
      gA: this.gA!,
      gB: this.gB!,
      dA: this.dA!,
      dB: this.dB!,
      dCoef: this.dCoef!,
    };
  }

  private ensureOutTargets(w: number, h: number, need: { lum: boolean; nr: boolean; sharp: boolean; blur: boolean }) {
    const gl = this.gl;
    if (!this.lin || this.lin.w !== w || this.lin.h !== h) {
      for (const t of [this.lin, this.lumA, this.lumB, this.nrA, this.nrB, this.bl, this.shA, this.shB]) deleteTarget(gl, t);
      this.lin = createTarget(gl, w, h, gl.RGBA16F);
      this.lumA = this.lumB = this.nrA = this.nrB = this.bl = this.shA = this.shB = undefined;
    }
    if (need.lum && !this.lumA) {
      this.lumA = createTarget(gl, w, h, gl.RG32F);
      this.lumB = createTarget(gl, w, h, gl.RG32F);
    }
    // ぼかしも nrA・nrB を作業に使う。ノイズ軽減と両方使うときだけ、もう1枚要る
    if ((need.nr || need.blur) && !this.nrA) {
      this.nrA = createTarget(gl, w, h, gl.RGBA16F);
      this.nrB = createTarget(gl, w, h, gl.RGBA16F);
    }
    if (need.nr && need.blur && !this.bl) this.bl = createTarget(gl, w, h, gl.RGBA16F);
    if (need.sharp && !this.shA) {
      this.shA = createTarget(gl, w, h, gl.RG16F);
      this.shB = createTarget(gl, w, h, gl.RG16F);
    }
    return { lin: this.lin, lumA: this.lumA, lumB: this.lumB, nrA: this.nrA, nrB: this.nrB, bl: this.bl, shA: this.shA, shB: this.shB };
  }

  private ensurePost(w: number, h: number): Target {
    if (!this.post || this.post.w !== w || this.post.h !== h) {
      deleteTarget(this.gl, this.post);
      this.post = createTarget(this.gl, w, h, this.gl.RGBA8);
    }
    return this.post;
  }
}

/** ノイズ軽減の広がり（出力の px）。元画像の画素で決め、出力の倍率に合わせる */
function nrRadii(p: EditParams, origScale: number) {
  const sl = p.noiseLuminance / 100;
  const sc = p.noiseColor / 100;
  const sigL = Math.max(0.3, (0.8 + 2.2 * sl) * origScale);
  const sigC = Math.max(0.5, (1.5 + 6 * sc) * origScale);
  const rL = sl > 0 ? Math.min(8, Math.max(1, Math.ceil(2 * sigL))) : 0;
  const rC = sc > 0 ? Math.min(24, Math.max(1, Math.ceil(2.5 * sigC))) : 0;
  return { sigL, sigC, rL, rC };
}

const textureSigma = (T: Tuning, v: ViewInfo) => Math.max(0.6, T.texSigma * v.fullOutLong);
const sharpenSigma = (p: EditParams, origScale: number) => Math.max(0.5, p.sharpenRadius * origScale);
/** ぼかしの半径（出力の px）。縮小表示では元画像の画素に合わせて小さくなる（書き出しを縮小したときと同じ見え方） */
const blurSigma = (p: EditParams, origScale: number) => Math.max(0.05, p.blurRadius * origScale);

/** 露光量・コントラスト・白レベル・黒レベルの表の作り直しを判断するためのキー */
const lutKey = (ev: number, contrast: number, mid: number, whites: number, blacks: number, p: TonePoints) =>
  `${ev},${contrast},${mid},${whites},${blacks},${p.whiteUp},${p.whiteDown},${p.blackUp},${p.blackDown}`;

/** 8bit の sRGB の値 → リニア */
/** RAW（16bit の RGBA）を長辺 long px ほどに、ブロックの平均で縮める（統計用。カメラの色、0〜1） */
function rawStatOf(rgba16: Uint16Array, w: number, h: number, long: number): Float32Array {
  const k = Math.max(1, Math.floor(Math.max(w, h) / long));
  const sw = Math.floor(w / k);
  const sh = Math.floor(h / k);
  const out = new Float32Array(sw * sh * 3);
  const step = Math.max(1, Math.floor(k / 8));
  for (let by = 0; by < sh; by++) {
    for (let bx = 0; bx < sw; bx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = by * k; y < (by + 1) * k; y += step) {
        for (let x = bx * k, i = (y * w + x) * 4; x < (bx + 1) * k; x += step, i += 4 * step) {
          r += rgba16[i];
          g += rgba16[i + 1];
          b += rgba16[i + 2];
          n++;
        }
      }
      const o = (by * sw + bx) * 3;
      out[o] = r / n / 65535;
      out[o + 1] = g / n / 65535;
      out[o + 2] = b / n / 65535;
    }
  }
  return out;
}

/** 16bit の整数（0〜65535 を 0〜1 とみなす）→ 半精度の浮動小数のビット列 */
let HALF: Uint16Array | null = null;
function toHalf(v: Uint16Array): Uint16Array {
  if (!HALF) {
    HALF = new Uint16Array(65536);
    const f = new Float32Array(1);
    const u = new Uint32Array(f.buffer);
    for (let i = 0; i < 65536; i++) {
      f[0] = i / 65535;
      const x = u[0];
      const e = ((x >>> 23) & 0xff) - 127 + 15;
      const m = x & 0x7fffff;
      HALF[i] = e <= 0 ? (e < -10 ? 0 : (m | 0x800000) >> (14 - e)) : (e << 10) | (m >> 13);
    }
  }
  const out = new Uint16Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = HALF[v[i]];
  return out;
}

const LIN8 = Float32Array.from({ length: 256 }, (_, i) => {
  const u = i / 255;
  return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
});

/** sRGB（リニア）→ ProPhoto RGB（リニア、D50 へ Bradford で合わせる）。色温度・色かぶり補正はこの広い色空間で行う */
const S2P = [
  [0.529346, 0.330073, 0.140581],
  [0.098374, 0.873461, 0.028165],
  [0.016883, 0.117672, 0.865444],
];
const P2S = [
  [2.034076, -0.727334, -0.306742],
  [-0.228813, 1.23173, -0.002917],
  [-0.00857, -0.153287, 1.161856],
];
const mul3 = (m: number[][], c: Vec3): Vec3 => [
  m[0][0] * c[0] + m[0][1] * c[1] + m[0][2] * c[2],
  m[1][0] * c[0] + m[1][1] * c[1] + m[1][2] * c[2],
  m[2][0] * c[0] + m[2][1] * c[1] + m[2][2] * c[2],
];

/**
 * 色温度ごとの、ProPhoto RGB の各チャンネルの倍率（log。暗い所・中間での値）。JPEG の色温度の動きを測って合わせた値。
 * 間は直線で結ぶ（+100 は +30〜+60 の傾きで延ばした値）。どのチャンネルも下げずに足す向きに動かす
 */
const TEMP_NODES: [number, Vec3][] = [
  [-100, [0.656, 1.02, 3.27]],
  [-60, [0.321, 0.499, 1.95]],
  [-30, [0.075, 0.225, 0.97]],
  [0, [0, 0, 0]],
  [30, [0.814, 0.677, 0.038]],
  [60, [1.302, 1.099, 0.048]],
  [100, [1.953, 1.662, 0.061]],
];

/**
 * 色かぶり補正ごとの、ProPhoto RGB の各チャンネルの倍率（log。暗い所・中間での値）。JPEG の色かぶり補正の動きを
 * 写真 4 枚で測って合わせた値（＋は赤と、それより強く青を足す。−は緑と、少し赤を足す）。
 * 間は直線で結ぶ（±100 は ±30〜±60 の傾きで延ばした値）
 */
const TINT_NODES: [number, Vec3][] = [
  [-100, [0.378, 1.202, 0.019]],
  [-60, [0.222, 0.681, 0.009]],
  [-30, [0.105, 0.291, 0.002]],
  [0, [0, 0, 0]],
  [30, [0.182, 0.011, 0.321]],
  [60, [0.411, 0.023, 0.784]],
  [100, [0.716, 0.04, 1.402]],
];

/** 表（値の小さい順）の間を直線で結んで読む。範囲の外は端の値 */
function nodeAt(nodes: [number, Vec3][], t: number): Vec3 {
  const v = Math.max(nodes[0][0], Math.min(nodes[nodes.length - 1][0], t));
  for (let i = 0; i < nodes.length - 1; i++) {
    const [t0, a] = nodes[i];
    const [t1, b] = nodes[i + 1];
    if (v >= t0 && v <= t1) {
      const k = (v - t0) / (t1 - t0);
      return [0, 1, 2].map((j) => a[j] + (b[j] - a[j]) * k) as Vec3;
    }
  }
  return [0, 0, 0];
}

/**
 * sRGB からはみ出した色の丸め方（測った値に合わせた）。0 を下回る分は切る。いちばん明るいチャンネルが 1 を超えたら、
 * 「全体を同じ割合で暗くする（色の比を保つ）」と「明るさを保って彩度を下げる」を混ぜて収める。
 * 混ぜる割合は、いちばん明るいのが赤・緑・青のどれかで変える（赤：ほぼ暗くする、青：彩度を下げる）
 */
const WB_GAMUT_K: Vec3 = [0.18, 0.54, 1];
function wbGamut(s: Vec3): Vec3 {
  const c = s.map((v) => Math.max(0, v)) as Vec3;
  let mi = 0;
  if (c[1] > c[mi]) mi = 1;
  if (c[2] > c[mi]) mi = 2;
  const m = c[mi];
  if (m <= 1) return c;
  const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const k = WB_GAMUT_K[mi];
  return c.map((v) => {
    const scaled = v / m;
    const desat = y >= 1 ? 1 : y + ((v - y) * (1 - y)) / (m - y);
    return Math.min(1, Math.max(0, scaled + (desat - scaled) * k));
  }) as Vec3;
}

/**
 * 自然な彩度の値（−100〜100）→ シェーダーで使う強さ（色の薄い所で、灰色との差を 1 + 強さ 倍にする。−は負）。
 * JPEG を補正したときの動きを測って合わせた曲線（＋は +100 で +50 の 2 倍より強く、−は −50 から先はゆるやかに強まる）
 */
export function vibranceAmount(v: number, T: Pick<Tuning, 'vibK' | 'vibKNeg'>): number {
  const s = Math.max(-100, Math.min(100, v)) / 100;
  return s >= 0 ? (0.797 * s + 0.522 * s * s) * T.vibK : -(1.505 * -s - 0.614 * s * s) * T.vibKNeg;
}

/** 色温度・色かぶり補正の、ProPhoto RGB の各チャンネルの倍率（log） */
export function wbLog(p: { temp: number; tint: number }, T: Tuning): Vec3 {
  // 無補正のときは厳密に 0 にする（浮動小数の誤差で元の値からずれないように）
  if (p.temp === 0 && p.tint === 0) return [0, 0, 0];
  const a = nodeAt(TEMP_NODES, p.temp);
  // 色かぶり補正：＋は赤紫（赤と青を足す）、−は緑（緑を足す）。色温度の倍率に足し合わせる
  const b = nodeAt(TINT_NODES, p.tint);
  return [0, 1, 2].map((j) => a[j] * T.tempScale + b[j] * T.tintScale) as Vec3;
}

/**
 * シェーダーの wbExp と同じ：色温度・色かぶり補正と露光量（exp：engine/exposure.ts の exposureFn）をかける（c はリニアの sRGB）。
 * ProPhoto RGB で各チャンネルに倍率 exp(L·w) を掛ける。w はそのチャンネル自身の明るさで決まり、暗い所・中間で 1、
 * 白に近づくほど 0 になる（白は白のまま。明るい所ほど色づきが弱い）。sRGB に戻してはみ出した色は wbGamut で丸める
 */
export function wbApply(c: Vec3, L: Vec3, T: Pick<Tuning, 'wbU0' | 'wbQ'>, exp?: (x: number) => number): Vec3 {
  const wb = L[0] !== 0 || L[1] !== 0 || L[2] !== 0;
  if (!wb && !exp) return c;
  return wbGamut(wbUnclamped(c, L, T, exp));
}

/** wbApply の、sRGB からはみ出した色を丸める前の値 */
function wbUnclamped(c: Vec3, L: Vec3, T: Pick<Tuning, 'wbU0' | 'wbQ'>, exp?: (x: number) => number): Vec3 {
  const wb = L[0] !== 0 || L[1] !== 0 || L[2] !== 0;
  const p = mul3(S2P, c).map((x, i) => {
    let v = Math.max(0, x);
    if (wb) {
      const u = Math.pow(Math.min(1, v), 1 / 2.2);
      const w = Math.pow(Math.min(1, Math.max(0, (1 - u) / (1 - T.wbU0))), T.wbQ);
      v *= Math.exp(L[i] * w);
    }
    return exp ? exp(v) : v;
  }) as Vec3;
  return mul3(P2S, p);
}

/**
 * 写真の平均的な色（リニア RGB）を無彩色にする色温度・色かぶり補正を求める（ホワイトバランスの「自動」とスポイト）。
 * 補正の式は明るさで効き方が変わる（明るい所ほど弱い）ので、輝度が maxY より明るい色は maxY にそろえてから、-100〜100 の整数から探す。
 * 自動は写真を照らす光の色を求めるので中間（0.18）にそろえ、スポイトはクリックした所を無彩色にするのでその明るさのまま（白に近すぎる所だけ 0.5 に抑える）。sRGB に丸める前の値で比べる（明るい色で、全部が白に張り付いたのを無彩色と見なさないように）
 */
export function neutralizeWb(rgb: Vec3, T: Tuning, maxY = 0.18): { temp: number; tint: number } {
  const c0 = rgb.map((v) => Math.max(v, 1e-6)) as Vec3;
  const y = 0.2126 * c0[0] + 0.7152 * c0[1] + 0.0722 * c0[2];
  const c = c0.map((v) => (y > maxY ? (v * maxY) / y : v)) as Vec3;
  const cost = (temp: number, tint: number) => {
    const o = wbUnclamped(c, wbLog({ temp, tint }, T), T).map((v) => Math.log(Math.max(v, 1e-6)));
    return (o[0] - o[1]) ** 2 + (o[2] - o[1]) ** 2;
  };
  let best = { temp: 0, tint: 0, f: cost(0, 0) };
  const search = (t0: number, t1: number, m0: number, m1: number, step: number) => {
    for (let t = t0; t <= t1; t += step)
      for (let m = m0; m <= m1; m += step) {
        const tt = Math.max(-100, Math.min(100, t));
        const mm = Math.max(-100, Math.min(100, m));
        const f = cost(tt, mm);
        if (f < best.f) best = { temp: tt, tint: mm, f };
      }
  };
  search(-100, 100, -100, 100, 4);
  search(best.temp - 4, best.temp + 4, best.tint - 4, best.tint + 4, 1);
  return { temp: best.temp, tint: best.tint };
}
