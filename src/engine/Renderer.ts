import { Program, createTarget, deleteTarget, type Target } from './gl';
import * as S from './shaders';
import { DEFAULT_TUNING, type EditParams, type Tuning } from './params';
import { computeView, type ViewInfo, type ViewSpec } from './view';
import { exposureK, exposureRgb } from './exposure';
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
  /** ハイライトの範囲の基準にする「写真の白」（知覚的な明るさ）。解析のたびに求める */
  private hlRef = 1;
  /** 黒レベルの基準にする「写真の黒」（暗い方から 1% の知覚的な明るさ） */
  private blRef = 0;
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
  private tCoef?: Target;
  private hCoef?: Target;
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

    const P = (fs: string, samplers: string[] = ['uTex']) => new Program(gl, S.VS, fs, samplers);
    this.p = {
      pre: P(S.PRE_FS, ['uSrc']),
      smallPrep: P(S.SMALL_PREP_FS, ['uLin']),
      box: P(S.BOX_BLUR_FS),
      sgCoef: P(S.SELF_GUIDED_COEF_FS),
      dzPrep: P(S.DZ_PREP_FS, ['uLin']),
      min: P(S.MIN_FILTER_FS),
      gfPrep: P(S.GF_PREP_FS),
      gfCoef: P(S.GF_COEF_FS),
      luma: P(S.LUMA_FS, ['uLin']),
      gauss: P(S.GAUSS_FS),
      nr: P(S.NR_FS),
      blur: P(S.BLUR_FS, ['uTex', 'uOrig']),
      main: P(S.MAIN_FS, ['uLin', 'uCoef', 'uTexBlur', 'uDzCoef', 'uSrc', 'uLinRef', 'uSharpBlur', 'uToneCoef', 'uRegionCoef']),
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

  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
  }

  /** 元画像（向き補正済み、任意の倍率）を GPU へ転送する */
  setSource(source: TexImageSource, width: number, height: number) {
    const gl = this.gl;
    const max = this.maxTextureSize;
    if (width > max || height > max) {
      throw new Error(`画像が大きすぎます（${width}×${height}、GPU の上限 ${max}px）`);
    }
    if (this.src) gl.deleteTexture(this.src);
    this.srcW = width;
    this.srcH = height;
    const src = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, src);
    const levels = Math.floor(Math.log2(Math.max(width, height))) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, width, height);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.src = src;
    this.srcVersion++;
    this.analysisKey = '';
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
    const gain = wbGain(params, T);
    const expK = exposureK(params.exposure);
    const useDz = params.dehaze !== 0;
    // 白レベル・黒レベルも「写真の白・黒」を使うので解析する
    const useCoef = params.highlights !== 0 || params.shadows !== 0 || params.clarity !== 0 || params.whites !== 0 || params.blacks !== 0 || useDz;
    const useTex = params.texture !== 0;
    const useSharp = params.sharpenAmount > 0;
    const useNr = params.noiseLuminance > 0 || params.noiseColor > 0;
    const useBlur = params.blur > 0;
    // 大気光（霞の色）も、写真と同じくホワイトバランスと露光量のカーブを通した値にする
    const A = exposureRgb([Math.min(1, this.airlight[0] * gain[0]), Math.min(1, this.airlight[1] * gain[1]), Math.min(1, this.airlight[2] * gain[2])], expK);
    // 出力 1px が元画像の何 px にあたるか（シャープ・ノイズ軽減・粒子の大きさを元画像の画素で決めるため）
    const origScale = (v.fullOutLong / Math.max(v.cropPx.w, v.cropPx.h)) * (opts.srcScale ?? 1);

    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    const an = this.ensureAnalysisTargets(v.analysis.w, v.analysis.h);
    if (useCoef || useDz) {
      const key = JSON.stringify([this.srcVersion, v.analysis, gain, expK, useCoef, useDz, T, A, spec.mode]);
      if (key !== this.analysisKey) {
        this.analyze(v, gain, expK, A, useCoef, useDz);
        this.analysisKey = key;
      }
    }

    const out = this.ensureOutTargets(v.outW, v.outH, { lum: useTex, nr: useNr, sharp: useSharp, blur: useBlur });
    this.draw(this.p.pre, out.lin, [this.src], (pr) => {
      pr.m3('uM', v.m);
      pr.i('uMode', v.aligned ? 0 : 1);
      pr.f('uLod', 0);
      pr.i('uTransparent', spec.mode === 'bbox' ? 1 : 0);
      pr.v2('uOutSize', v.outW, v.outH);
      pr.v3('uGain', gain);
      pr.f('uExpK', 1);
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
      this.blurLuma(input, out.lumA, out.lumB, false, textureSigma(T, v), expK);
    }
    if (useSharp && out.shA && out.shB) {
      this.blurLuma(input, out.shA, out.shB, true, sharpenSigma(params, origScale), expK);
    }

    const sharpen = opts.sharpen ?? 0;
    const mainTarget = sharpen > 0 ? this.ensurePost(v.outW, v.outH) : null;
    if (!mainTarget) this.resizeCanvas(v.outW, v.outH);
    const texBlur = useTex && out.lumA ? out.lumA.tex : an.sCoef.tex;
    const sharpBlur = useSharp && out.shA ? out.shA.tex : an.sCoef.tex;
    const winW = v.win.x1 - v.win.x0;
    const winH = v.win.y1 - v.win.y0;
    this.seed = (this.seed + 1) % 1024;
    this.draw(this.p.main, mainTarget, [input.tex, an.sCoef.tex, texBlur, an.dCoef.tex, this.src, out.lin.tex, sharpBlur, an.tCoef.tex, an.hCoef.tex], (pr) => {
      pr.m3('uM', v.m);
      pr.i('uExact', v.aligned ? 1 : 0);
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
      pr.v3('uGain', gain);
      pr.f('uExpK', expK);
      pr.f('uContrast', params.contrast / 100);
      pr.f('uHighlights', params.highlights / 100);
      pr.f('uShadows', params.shadows / 100);
      pr.f('uWhites', params.whites / 100);
      pr.f('uBlacks', params.blacks / 100);
      pr.f('uTexture', params.texture / 100);
      pr.f('uClarity', params.clarity / 100);
      pr.f('uDehaze', params.dehaze / 100);
      pr.f('uVibrance', params.vibrance / 100);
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
      pr.f('uHNegAmt', T.hNegAmt);
      pr.f('uHNegStart', T.hNegStart);
      pr.f('uHDetail', T.hDetail);
      pr.f('uHContrast', T.hContrast);
      pr.f('uHPixel', T.hPixel);
      pr.f('uHRegion', T.hRegion);
      pr.f('uHRegionLow', T.hRegionLow);
      pr.f('uHGate', T.hGate);
      pr.f('uHPosRegionLow', T.hPosRegionLow);
      pr.f('uHPosContrast', T.hPosContrast);
      pr.f('uHPosStart', T.hPosStart);
      pr.f('uHPosAmt', T.hPosAmt);
      pr.f('uHlRef', this.hlRef);
      pr.f('uBlRef', this.blRef);
      pr.f('uSStart', T.sStart);
      pr.f('uSPosAmt', T.sPosAmt);
      pr.f('uSNegAmt', T.sNegAmt);
      pr.f('uSRegionLow', T.sRegionLow);
      pr.f('uSFloor', T.sFloor);
      pr.f('uSContrast', T.sContrast);
      pr.f('uKC', T.kC);
      pr.f('uKT', T.kT);
      pr.f('uTexEdge', T.texEdge);
      pr.f('uContrastK', T.contrastK);
      pr.f('uWhitesK', T.whitesK);
      pr.f('uBlacksK', T.blacksK);
      pr.f('uDzStrength', T.dzStrength);
      pr.f('uDzToe', T.dzToe);
      pr.f('uDzLocal', T.dzLocal);
      pr.f('uDzSat', T.dzSat);
      pr.f('uDzNegVeil', T.dzNegVeil);
      pr.f('uDzNegLocal', T.dzNegLocal);
      pr.f('uDzNegBright', T.dzNegBright);
      pr.f('uSatKPos', T.satKPos);
      pr.f('uVibK', T.vibK);
      pr.f('uVibRange', T.vibRange);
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
  private blurLuma(input: Target, dst: Target, tmp: Target, perceptual: boolean, sigma: number, expK: number) {
    const r = Math.ceil(sigma * 3);
    this.draw(this.p.luma, dst, [input.tex], (pr) => {
      pr.i('uPerc', perceptual ? 1 : 0);
      pr.f('uExpK', expK);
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
    for (const t of [this.aLin, this.sA, this.sB, this.sCoef, this.tCoef, this.hCoef, this.dA, this.dB, this.dCoef]) deleteTarget(this.gl, t);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private analyze(v: ViewInfo, gain: Vec3, expK: number, A: Vec3, useCoef: boolean, useDz: boolean) {
    const T = this.tuning;
    const { aLin, sA, sB, sCoef, tCoef, hCoef, dA, dB, dCoef } = this.ensureAnalysisTargets(v.analysis.w, v.analysis.h);
    const long = Math.max(v.analysis.w, v.analysis.h);
    this.draw(this.p.pre, aLin, [this.src!], (pr) => {
      pr.m3('uM', v.analysis.m);
      pr.i('uMode', 2);
      pr.f('uLod', v.analysis.lod);
      pr.i('uTransparent', 0);
      pr.v2('uOutSize', v.analysis.w, v.analysis.h);
      pr.v3('uGain', gain);
      pr.f('uExpK', expK);
    });
    if (useCoef) {
      [this.hlRef, this.blRef] = this.measureWhiteBlack(aLin, T.hlRefPct);
      const r1 = Math.max(1, Math.round(T.baseRadius * long));
      const r2 = Math.max(1, Math.round(T.clarityRadius * long));
      this.draw(this.p.smallPrep, sA, [aLin.tex]);
      this.boxBlur(sA, sB, sA, r1, r2);
      this.draw(this.p.sgCoef, sB, [sA.tex], (pr) => {
        pr.f('uEps1', T.baseEps);
        pr.f('uEps2', T.clarityEps);
      });
      this.boxBlur(sB, sA, sCoef, r1, r2);
      // ハイライト・シャドウの基準：もっと広い範囲で、小さな明暗差（雲と空など）はならして求める。
      // 明るい所どうし・暗い所どうしがまとめて上下し、その間の明暗差（コントラスト）が残る。大きな明暗差（空と建物など）の輪郭は保つ
      const r3 = Math.max(1, Math.round(T.toneRadius * long));
      this.draw(this.p.smallPrep, sA, [aLin.tex]);
      this.boxBlur(sA, sB, sA, r3, r3);
      this.draw(this.p.sgCoef, sB, [sA.tex], (pr) => {
        pr.f('uEps1', T.toneEps);
        pr.f('uEps2', T.hlEps);
      });
      this.boxBlur(sB, sA, tCoef, r3, r3);
      // ハイライトのまとまり：広い範囲で、明るい所の中の明暗差をならした明るさ（まとまりごとに同じ量だけ動かし、中の明暗差を保つため）
      const r4 = Math.max(1, Math.round(T.hRegionRadius * long));
      this.draw(this.p.smallPrep, sA, [aLin.tex]);
      this.boxBlur(sA, sB, sA, r4, r4);
      this.draw(this.p.sgCoef, sB, [sA.tex], (pr) => {
        pr.f('uEps1', T.hRegionEps);
        pr.f('uEps2', T.hRegionEps);
      });
      this.boxBlur(sB, sA, hCoef, r4, r4);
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
   * 写真の白と黒：解析用の縮小画像（ホワイトバランス・露光量を掛けた後）で、明るい方・暗い方から pct % にあたる知覚的な明るさ。
   * 全体に暗い写真でも、その中の明るい所をハイライトとして扱うため（暗い写真でもハイライトが動くように）
   */
  private measureWhiteBlack(t: Target, pct: number): [number, number] {
    const gl = this.gl;
    const px = new Float32Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, px);
    const bins = new Uint32Array(1024);
    for (let i = 0; i < px.length; i += 4) {
      const y = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      const p = Math.pow(Math.min(1, Math.max(0, y)), 1 / 2.2);
      bins[Math.min(1023, Math.floor(p * 1024))]++;
    }
    const n = Math.max(1, Math.round((t.w * t.h * pct) / 100));
    let white = 1;
    for (let b = 1023, left = n; b >= 0; b--) {
      left -= bins[b];
      if (left <= 0) {
        white = Math.min(1, Math.max(0.25, (b + 0.5) / 1024));
        break;
      }
    }
    // 写真の黒：暗い方から pct % にあたる明るさ（黒レベルの基準）
    let black = 0;
    for (let b = 0, left = n; b < 1024; b++) {
      left -= bins[b];
      if (left <= 0) {
        black = Math.min(0.5, b / 1024);
        break;
      }
    }
    return [white, black];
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
      for (const t of [this.aLin, this.sA, this.sB, this.sCoef, this.tCoef, this.hCoef, this.dA, this.dB, this.dCoef]) deleteTarget(gl, t);
      // 分散の計算に精度が要るので 32bit 浮動小数にする
      const mk = () => createTarget(gl, w, h, gl.RGBA32F);
      this.aLin = mk();
      this.sA = mk();
      this.sB = mk();
      this.sCoef = mk();
      this.tCoef = mk();
      this.hCoef = mk();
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
      tCoef: this.tCoef!,
      hCoef: this.hCoef!,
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

/** 色温度で緑を動かす割合（赤の動きに対して） */
const TEMP_GREEN = 0.35;

/** 色温度・色かぶり補正を RGB の倍率にする（白の明るさは保つ）。露光量はここではなく exposureCurve で掛ける */
export function wbGain(p: EditParams, T: Tuning): Vec3 {
  // 無補正のときは倍率を厳密に 1 にする（浮動小数の誤差で元の値からずれないように）
  if (p.temp === 0 && p.tint === 0) return [1, 1, 1];
  const t = p.temp / 100;
  const m = p.tint / 100;
  // 色温度は赤と青を逆向きに動かし、緑も少しだけ同じ向きに動かす（白い所が、暖かくすれば黄色、冷たくすれば青に色づくように。緑を固定すると冷たい側の白が水色になる）
  const r = Math.pow(2, t * T.kTemp);
  const g = Math.pow(2, TEMP_GREEN * t * T.kTemp - m * T.kTint);
  const b = Math.pow(2, -t * T.kTemp);
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [r / y, g / y, b / y];
}

/**
 * 写真の平均的な色（リニア RGB）を無彩色にする色温度・色かぶり補正を求める（ホワイトバランスの「自動」とスポイト）。
 * 結果は -100〜100 に丸める。
 */
export function neutralizeWb(rgb: Vec3, T: Tuning): { temp: number; tint: number } {
  const [R, G, B] = rgb.map((v) => Math.max(v, 1e-6)) as Vec3;
  // r/b = B/R → 2^(2 t kTemp) = B/R
  const t = Math.log2(B / R) / (2 * T.kTemp);
  // g/r = R/G → 2^(TEMP_GREEN t kTemp - m kTint - t kTemp) = R/G
  const m = -(Math.log2(R / G) + t * T.kTemp * (1 - TEMP_GREEN)) / T.kTint;
  const clamp = (v: number) => Math.round(Math.max(-100, Math.min(100, v)));
  return { temp: clamp(t * 100), tint: clamp(m * 100) };
}
