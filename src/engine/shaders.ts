import { HS_N, HS_STEP, HS_X0 } from './highlightsShadows';
import { RAW_TONE } from './rawLook';
// WebGL2 (GLSL ES 3.00) のシェーダー。
// 中間テクスチャはすべて「画像の上が t=1」の向きで持ち、最終パスでだけ必要に応じて上下を反転する。

export const VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float lum(vec3 c) { return dot(c, LUMA); }
`;

// 色温度・色かぶり補正と露光量（JPEG の動きを測って合わせた形。engine/Renderer.ts の wbApply・engine/exposure.ts と同じ）。
// どちらも ProPhoto RGB（リニア）で赤・緑・青それぞれにかけ、sRGB に戻してはみ出した色は wbGamut で丸める。
// 色温度・色かぶり補正：各チャンネルに倍率 exp(uWbL·w) を掛ける。w はそのチャンネル自身の明るさで決まり、暗い所・中間で 1、
// 白に近づくほど 0（白は白のまま。明るい所ほど色づきが弱い）。どのチャンネルも下げずに足す向きに動かすので、全体は少し明るくなる。
// 露光量：各チャンネルに明るさの曲線（表 uExpLut）を掛ける。明るくすると明るい色ほど白に寄り、暗くすると淡い色の色が濃くなる
const EXPOSURE = /* glsl */ `
uniform vec3 uWbL;
uniform float uWbU0;
uniform float uWbQ;
uniform bool uExpOn;
// 露光量の表：知覚的な明るさ u = x^(1/2.2) を等分した点での出力（リニア）。横 1 行
uniform sampler2D uExpLut;
// 行ごとに並べた行列。v * M で「M・v」になる
const mat3 S2P = mat3(0.529346, 0.330073, 0.140581, 0.098374, 0.873461, 0.028165, 0.016883, 0.117672, 0.865444);
const mat3 P2S = mat3(2.034076, -0.727334, -0.306742, -0.228813, 1.23173, -0.002917, -0.00857, -0.153287, 1.161856);
// sRGB からはみ出した色の丸め方：0 を下回る分は切る。いちばん明るいチャンネルが 1 を超えたら、全体を同じ割合で暗くした色と、
// 明るさを保って彩度を下げた色を混ぜる（いちばん明るいのが赤なら 0.18、緑なら 0.54、青なら 1 の割合で彩度を下げる方へ）
vec3 wbGamut(vec3 s) {
  vec3 c = max(s, 0.0);
  float m = c.r;
  float k = 0.18;
  if (c.g > m) { m = c.g; k = 0.54; }
  if (c.b > m) { m = c.b; k = 1.0; }
  if (m <= 1.0) return c;
  float y = lum(c);
  vec3 desat = y >= 1.0 ? vec3(1.0) : y + (c - y) * ((1.0 - y) / (m - y));
  return clamp(mix(c / m, desat, k), 0.0, 1.0);
}
float expCh(float x) {
  int n = textureSize(uExpLut, 0).x;
  float f = pow(clamp(x, 0.0, 1.0), 1.0 / 2.2) * float(n - 1);
  int i = min(int(floor(f)), n - 2);
  return mix(texelFetch(uExpLut, ivec2(i, 0), 0).r, texelFetch(uExpLut, ivec2(i + 1, 0), 0).r, f - float(i));
}
vec3 wbExp(vec3 c) {
  bool wb = uWbL != vec3(0.0);
  if (!wb && !uExpOn) return c;
  vec3 p = max(c * S2P, 0.0);
  if (wb) {
    vec3 u = pow(min(p, vec3(1.0)), vec3(1.0 / 2.2));
    vec3 w = pow(clamp((1.0 - u) / (1.0 - uWbU0), 0.0, 1.0), vec3(uWbQ));
    p *= exp(uWbL * w);
  }
  if (uExpOn) p = vec3(expCh(p.r), expCh(p.g), expCh(p.b));
  return wbGamut(p * P2S);
}
`;

const DECODE = /* glsl */ `
float dec(float x) { return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4); }
vec3 decode(vec3 c) { return vec3(dec(c.r), dec(c.g), dec(c.b)); }

// RAW：元画像はカメラの色（撮影時のホワイトバランスで白を合わせた 16bit・リニア）。ホワイトバランスの倍率 → sRGB → 露光量 → 初めの見た目のトーンカーブ
// （engine/rawColor.ts の rawDisplay と同じ）。白飛びした所は、ホワイトバランスで色が付かないよう無彩色へ寄せる
uniform bool uRaw;
uniform vec3 uRawMul;
uniform vec3 uRawM0;
uniform vec3 uRawM1;
uniform vec3 uRawM2;
uniform float uRawGain;
const float RAW_TONE[33] = float[33](${RAW_TONE.map((v) => v.toFixed(4)).join(', ')});
float rawTone(float x) {
  float u = pow(max(x, 0.0), 1.0 / 2.2) * 32.0;
  if (u >= 32.0) return 1.0;
  int i = int(u);
  return pow(mix(RAW_TONE[i], RAW_TONE[i + 1], u - float(i)), 2.2);
}
vec3 rawDisplay(vec3 cam) {
  float mx = max(cam.r, max(cam.g, cam.b));
  vec3 c = cam * uRawMul;
  c = mix(c, vec3((c.r + c.g + c.b) / 3.0), smoothstep(0.9, 1.0, mx));
  vec3 s = max(vec3(dot(uRawM0, c), dot(uRawM1, c), dot(uRawM2, c)), 0.0) * uRawGain;
  return vec3(rawTone(s.r), rawTone(s.g), rawTone(s.b));
}
// 元画像の値 → リニアの sRGB（JPEG などは sRGB の値を展開、RAW は初めの見た目まで）
vec3 srcLin(vec3 t) { return uRaw ? rawDisplay(t) : decode(t); }
`;

// 元画像（RGBA8、sRGB の値のまま、上の行が 0）→ 切り抜き・回転を反映し、リニア化してホワイトバランス・露光量を掛けた画像。
// sRGB の展開は GPU 任せにせず式で行う（GPU によって誤差があるため）。
// uMode 0: 等倍・回転なし（画素をそのまま読む）、1: 回転あり（バイキュービック補間）、2: 縮小（解析用、ミップマップ）
export const PRE_FS = HEADER + DECODE + EXPOSURE + /* glsl */ `
uniform sampler2D uSrc;
uniform mat3 uM;
uniform int uMode;
uniform float uLod;
uniform bool uTransparent;
uniform vec2 uOutSize;

vec4 fetchLin(ivec2 p, ivec2 sz) {
  vec4 t = texelFetch(uSrc, clamp(p, ivec2(0), sz - 1), 0);
  return vec4(srcLin(t.rgb), t.a);
}

vec4 crWeights(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return vec4(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}

vec4 bicubic(vec2 s, ivec2 sz) {
  vec2 p = s - 0.5;
  vec2 f = floor(p);
  vec2 t = p - f;
  ivec2 b = ivec2(f);
  vec4 wx = crWeights(t.x);
  vec4 wy = crWeights(t.y);
  vec4 acc = vec4(0.0);
  for (int j = 0; j < 4; j++) {
    vec4 row = vec4(0.0);
    for (int i = 0; i < 4; i++) row += fetchLin(b + ivec2(i - 1, j - 1), sz) * wx[i];
    acc += row * wy[j];
  }
  return vec4(max(acc.rgb, 0.0), clamp(acc.a, 0.0, 1.0));
}

// モザイク（画像の一部をブラシで塗って隠す）：範囲の画像（効果ごとに 1 枚、不透明度が塗りの濃さ）は元画像に重なる。uMaskOn は効果ごとに塗りがあるか。
// モザイクは元画像の格子（uMosaicPx の正方形）にそろえ、ブロックの中心で縮小版（ミップマップ）を読んでブロックの平均にする。
// ぼかしは周りの 12 点を縮小版で読んで平均する。塗りつぶしは最終パスで掛ける
uniform bool uRedact;
uniform vec3 uMaskOn;
uniform sampler2D uMaskM;
uniform sampler2D uMaskB;
uniform float uMosaicPx;
uniform float uBlurPx;
vec4 redactPre(vec4 col, vec2 s, vec2 szf) {
  if (!uRedact) return col;
  vec2 mu = s / szf;
  vec2 m = vec2(uMaskOn.x > 0.5 ? texture(uMaskM, mu).a : 0.0, uMaskOn.y > 0.5 ? texture(uMaskB, mu).a : 0.0);
  if (m.y > 0.002) {
    float lod = log2(max(uBlurPx * 0.5, 1.0));
    vec3 acc = srcLin(textureLod(uSrc, clamp(s, vec2(0.5), szf - 0.5) / szf, lod).rgb);
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 0.5236;
      vec2 o = vec2(cos(a), sin(a)) * uBlurPx * (i % 2 == 0 ? 0.5 : 1.0);
      acc += srcLin(textureLod(uSrc, clamp(s + o, vec2(0.5), szf - 0.5) / szf, lod).rgb);
    }
    col.rgb = mix(col.rgb, acc / 13.0, m.y);
  }
  if (m.x > 0.002) {
    vec2 bc = (floor(s / uMosaicPx) + 0.5) * uMosaicPx;
    vec3 mc = srcLin(textureLod(uSrc, clamp(bc, vec2(0.5), szf - 0.5) / szf, log2(max(uMosaicPx, 1.0))).rgb);
    col.rgb = mix(col.rgb, mc, m.x);
  }
  return col;
}

void main() {
  // 出力の画素（左上原点）→ 元画像の画素
  vec2 outPx = vec2(gl_FragCoord.x, uOutSize.y - gl_FragCoord.y);
  vec2 s = (uM * vec3(outPx, 1.0)).xy;
  ivec2 sz = textureSize(uSrc, 0);
  vec2 szf = vec2(sz);
  if (uTransparent && (s.x < 0.0 || s.y < 0.0 || s.x > szf.x || s.y > szf.y)) {
    outColor = vec4(0.0);
    return;
  }
  vec4 col;
  if (uMode == 0) {
    col = fetchLin(ivec2(floor(s)), sz);
  } else if (uMode == 1) {
    col = bicubic(s, sz);
  } else {
    vec4 t = textureLod(uSrc, clamp(s, vec2(0.5), szf - 0.5) / szf, uLod);
    col = vec4(srcLin(t.rgb), t.a);
  }
  col = redactPre(col, s, szf);
  vec3 g = col.rgb;
  // 解析用（uMode 2）は、最終パスと同じく色温度・色かぶり補正と露光量を掛ける（それ以外は補正前の値のまま。補正は最終パスで掛ける）
  if (uMode == 2) g = wbExp(g);
  outColor = vec4(g, col.a);
}`;

// 書き出し用の出力シャープ（輝度だけにアンシャープマスク）
export const SHARPEN_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform float uAmount;
uniform float uRadius;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uTex, 0);
  vec4 c = texelFetch(uTex, p, 0);
  vec3 sum = vec3(0.0);
  float ws = 0.0;
  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      vec4 t = texelFetch(uTex, clamp(p + ivec2(i, j), ivec2(0), sz - 1), 0);
      float w = exp(-float(i * i + j * j) / (2.0 * uRadius * uRadius)) * t.a;
      sum += t.rgb * w;
      ws += w;
    }
  }
  float d = ws > 1e-4 ? lum(c.rgb) - lum(sum / ws) : 0.0;
  outColor = vec4(clamp(c.rgb + uAmount * d, 0.0, 1.0), c.a);
}`;

// 局所処理用の縮小画像：log2 輝度とその2乗（2種類のぼかし半径用に2組）
export const SMALL_PREP_FS = HEADER + /* glsl */ `
uniform sampler2D uLin;
void main() {
  vec3 c = texture(uLin, vUv).rgb;
  float l = log2(max(lum(c), 1e-5));
  outColor = vec4(l, l * l, l, l * l);
}`;

// 箱型ぼかし（1方向）。xy は半径 uR1、zw は半径 uR2 でぼかす。
export const BOX_BLUR_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uStep;
uniform int uR1;
uniform int uR2;
void main() {
  int R = max(uR1, uR2);
  vec2 s1 = vec2(0.0);
  vec2 s2 = vec2(0.0);
  for (int i = -R; i <= R; i++) {
    vec4 v = texture(uTex, vUv + uStep * float(i));
    if (i >= -uR1 && i <= uR1) s1 += v.xy;
    if (i >= -uR2 && i <= uR2) s2 += v.zw;
  }
  outColor = vec4(s1 / float(2 * uR1 + 1), s2 / float(2 * uR2 + 1));
}`;

// ガイド付きフィルタ（ガイド＝入力自身）の係数 a, b を2組計算する
export const SELF_GUIDED_COEF_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform float uEps1;
uniform float uEps2;
void main() {
  vec4 m = texture(uTex, vUv);
  float v1 = max(m.y - m.x * m.x, 0.0);
  float a1 = v1 / (v1 + uEps1);
  float v2 = max(m.w - m.z * m.z, 0.0);
  float a2 = v2 / (v2 + uEps2);
  outColor = vec4(a1, m.x - a1 * m.x, a2, m.z - a2 * m.z);
}`;

// かすみの除去：暗チャンネル d（大気光で正規化した RGB の最小値）とガイド g（知覚的な輝度）
export const DZ_PREP_FS = HEADER + /* glsl */ `
uniform sampler2D uLin;
uniform vec3 uA;
void main() {
  vec3 c = texture(uLin, vUv).rgb;
  vec3 n = c / max(uA, vec3(1e-4));
  float d = min(min(n.r, n.g), n.b);
  float g = pow(clamp(lum(c), 0.0, 4.0), 1.0 / 2.2);
  outColor = vec4(d, g, 0.0, 1.0);
}`;

// x チャンネルの最小値フィルタ（1方向）。yzw はそのまま通す。
export const MIN_FILTER_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uStep;
uniform int uR;
void main() {
  vec4 c = texture(uTex, vUv);
  float m = c.x;
  for (int i = -uR; i <= uR; i++) {
    m = min(m, texture(uTex, vUv + uStep * float(i)).x);
  }
  outColor = vec4(m, c.yzw);
}`;

// ガイド付きフィルタの準備：I = ガイド(y)、p = 入力(x) → (I, p, I*p, I*I)
export const GF_PREP_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
void main() {
  vec4 c = texture(uTex, vUv);
  float I = c.y;
  float p = c.x;
  outColor = vec4(I, p, I * p, I * I);
}`;

export const GF_COEF_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform float uEps;
void main() {
  vec4 m = texture(uTex, vUv);
  float varI = max(m.w - m.x * m.x, 0.0);
  float cov = m.z - m.x * m.y;
  float a = cov / (varI + uEps);
  float b = m.y - a * m.x;
  outColor = vec4(a, b, a, b);
}`;


// テクスチャ・シャープ用：元の解像度の輝度（uPerc が false なら log2、true なら知覚的な明るさ）。
// x = 輝度 × 透明度、y = 透明度。ぼかした後に x / y で読む（透明な部分を黒として混ぜないため）
export const LUMA_FS = HEADER + EXPOSURE + /* glsl */ `
uniform sampler2D uLin;
uniform bool uPerc;
void main() {
  vec4 c = texelFetch(uLin, ivec2(gl_FragCoord.xy), 0);
  float y = max(lum(wbExp(c.rgb)), 1e-5);
  outColor = vec4((uPerc ? pow(y, 1.0 / 2.2) : log2(y)) * c.a, c.a, 0.0, 1.0);
}`;

// ガウスぼかし（1方向、x・y チャンネル）
export const GAUSS_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uStep;
uniform float uSigma;
uniform int uR;
void main() {
  vec2 sum = vec2(0.0);
  float wsum = 0.0;
  for (int i = -uR; i <= uR; i++) {
    float fi = float(i);
    float w = exp(-0.5 * fi * fi / (uSigma * uSigma));
    sum += texture(uTex, vUv + uStep * fi).xy * w;
    wsum += w;
  }
  outColor = vec4(sum / wsum, 0.0, 1.0);
}`;

// ソフトフォーカスのにじみ：解析用の縮小画像（リニア RGB）のガウスぼかし（1方向）
export const GLOW_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uStep;
uniform float uSigma;
uniform int uR;
void main() {
  vec3 sum = vec3(0.0);
  float wsum = 0.0;
  for (int i = -uR; i <= uR; i++) {
    float fi = float(i);
    float w = exp(-0.5 * fi * fi / (uSigma * uSigma));
    sum += max(texture(uTex, vUv + uStep * fi).rgb, 0.0) * w;
    wsum += w;
  }
  outColor = vec4(sum / wsum, 1.0);
}`;

// ノイズ軽減：1方向のバイラテラルフィルタを横・縦の2回かける。
// 知覚的な明るさ Y と色差（R−Y、B−Y）に分け、輝度は細かく、色差は広い範囲で滑らかにする。
// uPass 0: 横（入力はリニア RGB、出力は Y・色差）、1: 縦（入力は Y・色差、出力はリニア RGB）
export const NR_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform int uPass;
uniform ivec2 uDir;
uniform int uRL;
uniform float uSigL;
uniform float uRangeL;
uniform int uRC;
uniform int uStepC;
uniform float uSigC;
uniform float uRangeC;

vec4 toYC(vec4 t) {
  vec3 p = pow(max(t.rgb, 0.0), vec3(1.0 / 2.2));
  float y = dot(p, LUMA);
  return vec4(y, p.r - y, p.b - y, t.a);
}

vec4 fetchYC(ivec2 q, ivec2 sz) {
  vec4 t = texelFetch(uTex, clamp(q, ivec2(0), sz - 1), 0);
  return uPass == 0 ? toYC(t) : t;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uTex, 0);
  vec4 c0 = fetchYC(p, sz);
  float y = c0.x;
  if (uRL > 0) {
    float sy = 0.0;
    float wy = 0.0;
    for (int i = -uRL; i <= uRL; i++) {
      vec4 c = fetchYC(p + uDir * i, sz);
      float fi = float(i);
      float d = (c.x - c0.x) / uRangeL;
      float w = exp(-0.5 * fi * fi / (uSigL * uSigL) - 0.5 * d * d) * (c.a + 1e-4);
      sy += c.x * w;
      wy += w;
    }
    y = sy / wy;
  }
  vec2 ch = c0.yz;
  if (uRC > 0) {
    vec2 sc = vec2(0.0);
    float wc = 0.0;
    // 間引いて読むときも中心の画素は必ず含める（含めないと重みが全部 0 になり得る）
    int n = uRC / uStepC;
    for (int k = -n; k <= n; k++) {
      int i = k * uStepC;
      vec4 c = fetchYC(p + uDir * i, sz);
      float fi = float(i);
      // 明るさが大きく違う所（輪郭の向こう側）と、色が大きく違う所からは色を持ってこない
      float dl = (c.x - c0.x) / 0.12;
      vec2 dc = (c.yz - c0.yz) / uRangeC;
      float w = exp(-0.5 * fi * fi / (uSigC * uSigC) - 0.5 * (dl * dl + dot(dc, dc))) * (c.a + 1e-4);
      sc += c.yz * w;
      wc += w;
    }
    ch = wc > 0.0 ? sc / wc : c0.yz;
  }
  if (uPass == 0) {
    outColor = vec4(y, ch, c0.a);
  } else {
    float pr = y + ch.x;
    float pb = y + ch.y;
    float pg = (y - 0.2126 * pr - 0.0722 * pb) / 0.7152;
    outColor = vec4(pow(max(vec3(pr, pg, pb), 0.0), vec3(2.2)), c0.a);
  }
}`;

// ぼかし：ガウスぼかしを横・縦の2回かけ、縦のときに元の画像と混ぜる（シャープの逆）。
// シャープの輪郭はふつう知覚的な明るさの上で付くので、ぼかしもリニアではなく 1/2.2 乗した値の上でかける。
// 透明な画素は混ぜない（アルファで重み付け）。uPass 0: 横（入力はリニア、出力は知覚的な値と覆う割合）、1: 縦（出力はリニア）
export const BLUR_FS = HEADER + /* glsl */ `
uniform sampler2D uTex;
uniform sampler2D uOrig;
uniform int uPass;
uniform ivec2 uDir;
uniform int uR;
uniform float uSigma;
uniform float uMix;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uTex, 0);
  vec3 sum = vec3(0.0);
  float wa = 0.0;
  float ws = 0.0;
  for (int i = -uR; i <= uR; i++) {
    vec4 t = texelFetch(uTex, clamp(p + uDir * i, ivec2(0), sz - 1), 0);
    vec3 c = uPass == 0 ? pow(max(t.rgb, 0.0), vec3(1.0 / 2.2)) : t.rgb;
    float fi = float(i);
    float w = exp(-0.5 * fi * fi / (uSigma * uSigma));
    sum += c * w * t.a;
    wa += w * t.a;
    ws += w;
  }
  if (uPass == 0) {
    outColor = vec4(wa > 1e-5 ? sum / wa : vec3(0.0), wa / ws);
  } else {
    vec4 o = texelFetch(uOrig, p, 0);
    vec3 op = pow(max(o.rgb, 0.0), vec3(1.0 / 2.2));
    vec3 b = wa > 1e-5 ? sum / wa : op;
    outColor = vec4(pow(max(mix(op, b, uMix), 0.0), vec3(2.2)), o.a);
  }
}`;

// 最終パス：露光量 → 基本補正（コントラスト → ハイライト・シャドウ → 白レベル・黒レベル）
// → 効果（かすみの除去・明瞭度・テクスチャ）・シャープ → 白黒 → 自然な彩度・彩度 → 周辺光量補正 → 粒子 → sRGB 化
export const MAIN_FS = HEADER + EXPOSURE + /* glsl */ `
uniform sampler2D uLin;
uniform sampler2D uCoef;
uniform sampler2D uTexBlur;
uniform sampler2D uDzCoef;
uniform sampler2D uSrc;
uniform sampler2D uLinRef;
uniform sampler2D uSharpBlur;
uniform sampler2D uRegionCoef;
uniform sampler2D uHsLut;
uniform bool uRedact;
uniform vec3 uMaskOn;
uniform sampler2D uMaskM;
uniform sampler2D uMaskB;
uniform sampler2D uMaskF;
uniform vec3 uFill;
uniform sampler2D uTexMCoef;
uniform sampler2D uGlow;
uniform float uSoft;
uniform int uSoftType;
uniform vec2 uHsRef;
uniform mat3 uM;
uniform bool uExact;
uniform vec4 uWin;
uniform vec2 uOutSize;
uniform vec2 uFullOut;
uniform float uCropAspect;
uniform int uClipMode;
uniform bool uUseCoef;
uniform bool uUseTex;
uniform bool uUseDz;
uniform bool uUseSharp;
uniform bool uFlipY;
uniform float uSeed;
uniform vec3 uA;

uniform float uHighlights;
uniform float uShadows;
uniform float uTexture;
uniform float uClarity;
uniform float uDehaze;
uniform float uVibrance;
uniform float uSaturation;
uniform bool uMono;
uniform float uVigAmount;
uniform float uVigMid;
uniform float uVigRound;
uniform float uVigFeather;
uniform float uVigHi;
uniform float uGrainAmount;
uniform float uGrainCell;
uniform float uGrainRough;
uniform float uSharpen;
uniform float uSharpDetail;
uniform float uSharpMask;

uniform float uKC;
uniform float uKT;
uniform float uKTNeg;
uniform float uKTM;
uniform float uKTMNeg;
uniform float uTexEdgeM;
uniform float uTexEdge;
uniform float uDzStrength;
uniform float uDzToe;
uniform float uDzLocal;
uniform float uDzSat;
uniform float uDzNegVeil;
uniform float uDzNegLocal;
uniform float uDzNegBright;
uniform float uSatKPos;

// ハイライト・シャドウの表（行 row、基準からの段数 x）を直線で補って読む
float hsTab(int row, float x) {
  float p = clamp((x - (${HS_X0.toFixed(4)})) / ${HS_STEP.toFixed(4)}, 0.0, ${(HS_N - 1).toFixed(1)});
  int i = min(int(p), ${HS_N - 2});
  float a = texelFetch(uHsLut, ivec2(i, row), 0).r;
  float b = texelFetch(uHsLut, ivec2(i + 1, row), 0).r;
  return mix(a, b, p - float(i));
}

float srgbEnc1(float x) { return x <= 0.0031308 ? 12.92 * x : 1.055 * pow(x, 1.0 / 2.4) - 0.055; }
vec3 srgbEnc(vec3 c) { return vec3(srgbEnc1(c.r), srgbEnc1(c.g), srgbEnc1(c.b)); }
float srgbDec1(float x) { return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4); }
vec3 srgbDec(vec3 c) { return vec3(srgbDec1(c.r), srgbDec1(c.g), srgbDec1(c.b)); }


vec3 lin2oklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  l = pow(max(l, 0.0), 1.0 / 3.0);
  m = pow(max(m, 0.0), 1.0 / 3.0);
  s = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
}

vec3 oklab2lin(vec3 L) {
  float l = L.x + 0.3963377774 * L.y + 0.2158037573 * L.z;
  float m = L.x - 0.1055613458 * L.y - 0.0638541728 * L.z;
  float s = L.x - 0.0894841775 * L.y - 1.2914855480 * L.z;
  l = l * l * l;
  m = m * m * m;
  s = s * s * s;
  return vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// ぼかした輝度（LUMA_FS の x / y）。透明な所では fallback を返す
float blurredAt(sampler2D t, ivec2 q, float fallback) {
  vec2 v = texelFetch(t, clamp(q, ivec2(0), ivec2(uOutSize) - 1), 0).xy;
  return v.y > 1e-4 ? v.x / v.y : fallback;
}

// 格子点の乱数を滑らかにつないだノイズ（-1〜1）
float vnoise(vec2 q, float salt) {
  vec2 i = floor(q);
  vec2 f = q - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash12(i + salt);
  float b = hash12(i + vec2(1.0, 0.0) + salt);
  float c = hash12(i + vec2(0.0, 1.0) + salt);
  float d = hash12(i + vec2(1.0, 1.0) + salt);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 2.0 - 1.0;
}

// 粒子のパターン（標準偏差がおよそ 1）。gp は切り抜き全体での出力の画素位置。
// 粒が出力の 1px より小さいとき（縮小表示・縮小書き出し）は、縮小したときと同じように細かく弱くなる。
float grainNoise(vec2 gp) {
  float cell = uGrainCell;
  if (cell < 1.0) {
    vec2 ip = floor(gp);
    float n = (hash12(ip + 17.0) + hash12(ip + 91.0) + hash12(ip + 53.0) - 1.5) * 2.0;
    return n * cell;
  }
  vec2 q = gp / cell;
  float n = (vnoise(q, 17.0) + vnoise(q + 0.5, 91.0)) * 1.6;
  // 粗さ：大きな塊と、粒の強さのむらを加える
  n += uGrainRough * 1.2 * vnoise(q * 0.45, 53.0);
  n *= 1.0 + uGrainRough * 0.6 * vnoise(q * 0.2, 29.0);
  return n / (1.0 + uGrainRough * 0.5);
}

void main() {
  // 出力と同じ大きさのテクスチャは整数座標で読む。解析用の縮小画像（局所処理の係数）だけ補間して読む。
  ivec2 fc = ivec2(gl_FragCoord.xy);
  int H = int(uOutSize.y);
  int imgRow = uFlipY ? fc.y : H - 1 - fc.y;
  ivec2 pl = ivec2(fc.x, H - 1 - imgRow);
  vec2 outPx = vec2(float(fc.x) + 0.5, float(imgRow) + 0.5);
  vec2 outN = outPx / uOutSize;
  vec2 cropN = vec2(mix(uWin.x, uWin.z, outN.x), mix(uWin.y, uWin.w, outN.y));
  vec2 uv = vec2(cropN.x, 1.0 - cropN.y);
  // uLinRef は補正前の値（出力の基準）、uLin はノイズ軽減後の値（補正の入力）
  vec4 src = texelFetch(uLinRef, pl, 0);
  // 色温度・色かぶり補正 → 露光量
  vec3 c = wbExp(texelFetch(uLin, pl, 0).rgb);
  float l0 = log2(max(lum(c), 1e-5));
  float p0 = pow(max(lum(c), 0.0), 1.0 / 2.2);

  // 局所処理の基準：解析用の縮小画像から求めた、輪郭を保ってぼかした明るさ（log2）。
  // base はかすみの除去の明暗差用、base2 は明瞭度用、baseR はハイライト・シャドウ用（広い範囲の明るさのまとまり）
  vec4 cf = uUseCoef ? texture(uCoef, uv) : vec4(0.0);
  float base = cf.x * l0 + cf.y;
  float base2 = cf.z * l0 + cf.w;
  vec4 rcf = uUseCoef ? texture(uRegionCoef, uv) : vec4(0.0);
  float baseR = rcf.x * l0 + rcf.y;

  // ---- 基本補正。明瞭度・テクスチャ・かすみの除去より先に掛ける ----
  // ハイライト・シャドウ：まとまりの明るさ baseR が写真の基準（uHsRef：ハイライトは対数平均、シャドウはリニアの平均。log2）から
  // 何段離れているかで、動かす段数を測った表から読む。まとまりの中は同じ比で動くので、中の明暗の比が保たれる。RGB の比率も保つ
  if (uUseCoef && (uHighlights != 0.0 || uShadows != 0.0)) {
    float ev = 0.0;
    if (uHighlights != 0.0) ev += abs(uHighlights) * hsTab(uHighlights > 0.0 ? 1 : 0, baseR - uHsRef.x);
    if (uShadows != 0.0) ev += abs(uShadows) * hsTab(uShadows > 0.0 ? 3 : 2, baseR - uHsRef.y);
    c *= exp2(ev);
  }
  // （白レベル・黒レベルは wbExp で、露光量・コントラストに続けて ProPhoto RGB の赤・緑・青それぞれに掛け済み）

  // ---- 効果（かすみの除去・明瞭度・テクスチャ）とシャープ ----
  // かすみの除去。暗チャンネルから求めた霞の濃さ h（0〜1）に応じて、知覚的な明るさの空間で RGB それぞれを処理する。
  // ＋：霞の分だけ黒の位置を下げる（白は白のまま）。暗い部分は足もとを丸めてつぶさない。
  // −：霞を足し、少し明るくする。大きな範囲の明暗差を弱める処理は局所処理と一緒に行う。
  float dzH = 0.0;
  if (uUseDz) {
    vec4 dz = texture(uDzCoef, uv);
    dzH = clamp(dz.x * p0 + dz.y, 0.0, 1.0);
    vec3 Ap = srgbEnc(clamp(uA / max(max(uA.r, uA.g), max(uA.b, 1e-4)), 0.0, 1.0));
    vec3 p = srgbEnc(max(c, 0.0));
    if (uDehaze > 0.0) {
      // 霞の濃さ h は、その付近で最も暗い色（リニア）。知覚的な明るさに直した値を黒の位置とみなし、その一定割合を取り除く
      vec3 v = min(uDehaze * uDzStrength * srgbEnc1(dzH), 0.9) * Ap;
      vec3 lifted = (p - v) / (1.0 - v);
      // 霞の薄い所の暗部は元の明るさの一定割合より暗くしない。霞の濃い所では、霞を取り除けるよう保護を弱める
      vec3 floorP = p * uDzToe * (1.0 - dzH) * (1.0 - dzH);
      vec3 k = 0.3 * v;
      vec3 dd = lifted - floorP;
      p = 0.5 * (lifted + floorP + sqrt(dd * dd + k * k));
    } else {
      float s = -uDehaze;
      float v = s * uDzNegVeil * mix(0.7, 1.3, dzH);
      p = mix(p, Ap, v) * exp2(s * uDzNegBright / 2.2);
    }
    c = srgbDec(max(p, 0.0));
  }

  // 明瞭度・テクスチャ・シャープ・かすみの除去の明暗差：輝度だけを log2 で増減し、RGB の比率は保つ
  float delta = 0.0;
  if (uUseCoef) {
    if (uClarity != 0.0) {
      float d2 = l0 - base2;
      float bp2 = pow(clamp(exp2(base2), 0.0, 1.0), 1.0 / 2.2);
      float e = abs(bp2 - 0.5) * 2.0;
      float mw = 1.0 - 0.7 * e * e;
      delta += uClarity * (uClarity > 0.0 ? uKC : 1.0) * d2 * mw;
    }
    if (uDehaze != 0.0) {
      // かすみの除去：大きな範囲の明暗差を強める（−では弱める）。白飛び・黒つぶれしそうな所では控える。
      float d1 = l0 - base;
      d1 = d1 / (1.0 + abs(d1) * 0.5);
      float pc = pow(clamp(lum(c), 0.0, 1.0), 1.0 / 2.2);
      float dd = uDehaze > 0.0 ? uDehaze * uDzLocal * (0.6 + 0.4 * dzH) * d1 : uDehaze * uDzNegLocal * d1;
      dd *= dd > 0.0 ? 1.0 - smoothstep(0.6, 1.0, pc) : smoothstep(0.0, 0.2, pc);
      delta += dd;
    }
  }
  if (uUseTex) {
    // テクスチャ：細かな明暗差（出力の解像度でぼかした明るさとの差）と、中くらいの明暗差（解析用の縮小画像で輪郭を保ってならした
    // 明るさとの差）を強める・弱める。どちらも大きな明暗差ほど控える（小さな明暗ほど強く効き、強い輪郭は縁取りしない）
    float lb = blurredAt(uTexBlur, pl, l0);
    float d3 = l0 - lb;
    float q = d3 / uTexEdge;
    delta += uTexture * (uTexture > 0.0 ? uKT : uKTNeg) * d3 / (1.0 + q * q);
    vec4 mc = texture(uTexMCoef, uv);
    float dm = lb - (mc.x * lb + mc.y);
    float qm = dm / uTexEdgeM;
    delta += uTexture * (uTexture > 0.0 ? uKTM : uKTMNeg) * dm / (1.0 + qm * qm);
  }
  if (uUseSharp) {
    // シャープ：知覚的な明るさのアンシャープマスク。ディテールが低いほど大きな輪郭を控えて縁取りを防ぐ。
    // マスクを上げると、平らな所（輪郭の弱い所）にはかけない。
    float pb = blurredAt(uSharpBlur, pl, p0);
    float d = p0 - pb;
    float lim = 0.02 + 0.6 * uSharpDetail * uSharpDetail;
    float ds = d / (1.0 + abs(d) / lim);
    float m = 1.0;
    if (uSharpMask > 0.0) {
      float gx = blurredAt(uSharpBlur, pl + ivec2(1, 0), pb) - blurredAt(uSharpBlur, pl - ivec2(1, 0), pb);
      float gy = blurredAt(uSharpBlur, pl + ivec2(0, 1), pb) - blurredAt(uSharpBlur, pl - ivec2(0, 1), pb);
      float th = 0.1 * uSharpMask * uSharpMask;
      m = smoothstep(th * 0.5, th * 1.5, length(vec2(gx, gy)));
    }
    float pn = max(p0 + uSharpen * ds * m, 1e-4);
    delta += 2.2 * log2(pn / max(p0, 1e-4));
  }
  c *= exp2(delta);

  // ソフトフォーカス：解析用の縮小画像をぼかした光（リニア）を重ねる。
  // レンズ風：光の量で混ぜる（明るい所の光が周りににじみ、芯は残る）。
  // ディフュージョン：にじみをスクリーンで重ねる（明るい所がにじみ、暗い所が少し浮いて明暗差が下がる）。
  // オートン：明るくした写真と、明るくしたにじみを掛け合わせる（どちらも約 1.5 段明るくする。明るく鮮やかで幻想的になる）
  if (uSoft > 0.0) {
    vec3 g = max(texture(uGlow, uv).rgb, 0.0);
    if (uSoftType == 0) {
      c = mix(c, g, 0.6 * uSoft);
    } else {
      vec3 p = srgbEnc(clamp(c, 0.0, 1.0));
      vec3 pg = srgbEnc(clamp(g, 0.0, 1.0));
      if (uSoftType == 1) {
        p = 1.0 - (1.0 - p) * (1.0 - 0.85 * uSoft * pg);
      } else {
        vec3 q = 1.0 - p;
        vec3 qg = 1.0 - pg;
        vec3 a = 1.0 - q * q * q;
        vec3 b = 1.0 - qg * qg * qg;
        p = mix(p, a * b, 0.85 * uSoft);
      }
      c = srgbDec(p);
    }
  }

  if (uMono) c = vec3(lum(c));

  // 自然な彩度 → 彩度（JPEG を補正したときの動きを測って合わせた形）。
  // 自然な彩度：灰色との差を k 倍する。k = 1 + uVibrance·(1 − S/S0)^P（uVibrance は値から求めた強さ。−は負）で、S（その色空間での (最大 − 最小)/最大）が小さい色ほど強く効く。
  //   ＋は ProPhoto RGB（リニア）で赤緑青の最大と最小の中間を保つ（青は暗く深くなり、黄・緑は少し明るくなる）。
  //   −は ProPhoto RGB（知覚的）で赤緑青の平均を保つ（色の薄い所はほぼ灰色になる）
  // 彩度：リニアのまま、同じ明るさ（輝度）の灰色との差を k = 1 + 値（＋は uSatKPos 倍）にする。
  // sRGB からはみ出した色は、色温度と同じ丸め方（wbGamut）で収める
  float dzSat = uDehaze > 0.0 ? uDehaze * uDzSat * (0.4 + 0.6 * dzH) : 0.0;
  if (!uMono && (uVibrance != 0.0 || uSaturation != 0.0 || dzSat != 0.0)) {
    vec3 c0 = max(c, 0.0);
    if (uVibrance > 0.0) {
      vec3 p = max(c0 * S2P, 0.0);
      float mx = max(p.r, max(p.g, p.b));
      float mn = min(p.r, min(p.g, p.b));
      float S = mx > 1e-4 ? (mx - mn) / mx : 0.0;
      float k = 1.0 + uVibrance * pow(1.0 - min(S / 0.92, 1.0), 0.44);
      float g = 0.5 * (mx + mn);
      c0 = max(g + k * (p - g), 0.0) * P2S;
    } else if (uVibrance < 0.0) {
      vec3 p = pow(max(c0 * S2P, 0.0), vec3(1.0 / 2.2));
      float mx = max(p.r, max(p.g, p.b));
      float mn = min(p.r, min(p.g, p.b));
      float S = mx > 1e-4 ? (mx - mn) / mx : 0.0;
      float k = max(1.0 + uVibrance * pow(1.0 - min(S / 0.98, 1.0), 0.36), 0.0);
      float g = (p.r + p.g + p.b) / 3.0;
      c0 = pow(max(g + k * (p - g), 0.0), vec3(2.2)) * P2S;
    }
    float ks = max((1.0 + uSaturation * (uSaturation > 0.0 ? uSatKPos : 1.0)) * (1.0 + dzSat), 0.0);
    if (ks != 1.0) {
      float y = lum(c0);
      c0 = y + ks * (c0 - y);
    }
    c = wbGamut(c0);
  }

  // 周辺光量補正（切り抜き後の画像の四隅）。丸み −100 で角の丸い長方形、0 で楕円、+100 で円。
  if (uVigAmount != 0.0) {
    vec2 x = abs(cropN * 2.0 - 1.0);
    float sa = sqrt(uCropAspect);
    x *= mix(vec2(1.0), vec2(sa, 1.0 / sa), max(uVigRound, 0.0));
    float n = 2.0 + max(-uVigRound, 0.0) * 6.0;
    float d = pow(pow(x.x, n) + pow(x.y, n), 1.0 / n);
    float mid = mix(0.45, 1.65, uVigMid);
    float v = smoothstep(mid * (1.0 - 0.9 * uVigFeather), mid * (1.0 + 0.45 * uVigFeather) + 0.02, d);
    if (uVigAmount < 0.0) {
      float py = pow(clamp(lum(c), 0.0, 1.0), 1.0 / 2.2);
      float protect = 1.0 - uVigHi * smoothstep(0.4, 1.0, py);
      c *= exp2(uVigAmount * 2.8 * v * protect);
    } else {
      vec3 p = srgbEnc(max(c, 0.0));
      c = srgbDec(mix(p, vec3(1.0), uVigAmount * 0.85 * v));
    }
  }

  // 粒子（明るさだけに加える。暗部と明部では弱める）
  if (uGrainAmount > 0.0) {
    float n = grainNoise(cropN * uFullOut);
    vec3 p = srgbEnc(max(c, 0.0));
    float y = clamp(dot(p, LUMA), 0.0, 1.0);
    float w = 0.3 + 2.8 * y * (1.0 - y);
    c = srgbDec(max(p + n * uGrainAmount * 0.09 * w, 0.0));
  }

  c = max(c, 0.0);
  float mx = max(c.r, max(c.g, c.b));

  // 白飛び・黒つぶれの表示（1: 警告を重ねる、2: 白飛びだけを表示、3: 黒つぶれだけを表示）
  if (uClipMode != 0 && src.a > 0.0) {
    bvec3 hiC = greaterThanEqual(c, vec3(0.9995));
    bvec3 loC = lessThanEqual(c, vec3(0.0002));
    if (uClipMode == 2) {
      outColor = vec4(vec3(hiC), 1.0);
      return;
    }
    if (uClipMode == 3) {
      outColor = vec4(vec3(not(loC)), 1.0);
      return;
    }
    if (any(hiC)) {
      outColor = vec4(1.0, 0.0, 0.0, 1.0);
      return;
    }
    if (all(loC)) {
      outColor = vec4(0.1, 0.35, 1.0, 1.0);
      return;
    }
  }

  // 白飛びする色は、明るさを保ったまま白へ寄せて色相のずれを防ぐ
  if (mx > 1.0) {
    float Y = lum(c);
    c = Y >= 1.0 ? vec3(1.0) : Y + (c - Y) * ((1.0 - Y) / (mx - Y));
  }

  // sRGB 化。出力は「元の 8bit 値 ＋ 補正による変化量」として求める。
  // 中間の 16bit 浮動小数の誤差が打ち消し合うので、無補正なら元の値と完全に一致する。
  // 回転などで元の画素と1対1に対応しない場合は、補間した値を基準にする。
  vec3 cRef = src.rgb;
  vec3 base0 = srgbEnc(clamp(cRef, 0.0, 1.0));
  // モザイクの範囲（元画像に対する位置で読む）。モザイク・ぼかしの所は元の 8bit の値を基準にしない（元の画素が戻ってしまうため）
  vec2 sR = (uM * vec3(outPx, 1.0)).xy;
  vec2 mu = sR / vec2(textureSize(uSrc, 0));
  vec3 mk = uRedact ? vec3(uMaskOn.x > 0.5 ? texture(uMaskM, mu).a : 0.0, uMaskOn.y > 0.5 ? texture(uMaskB, mu).a : 0.0, uMaskOn.z > 0.5 ? texture(uMaskF, mu).a : 0.0) : vec3(0.0);
  if (uExact && mk.r + mk.g < 0.002) base0 = texelFetch(uSrc, ivec2(floor(sR)), 0).rgb;
  vec3 outP = base0 + (srgbEnc(clamp(c, 0.0, 1.0)) - srgbEnc(clamp(cRef, 0.0, 1.0)));
  // ±0.4 段階のノイズで、8bit 化で生じる縞を防ぐ（0.5 未満なので元の値は変わらない）
  // 塗りつぶしは補正の後に掛け、指定した色そのものにする
  outP = mix(clamp(outP, 0.0, 1.0), uFill, mk.b) + (hash12(gl_FragCoord.xy + uSeed) - 0.5) * (0.8 / 255.0) * (1.0 - mk.b);
  outColor = vec4(outP, src.a);
}`;
