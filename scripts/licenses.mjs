// アプリに組み込んでいる他者のソフトウェアのライセンス一覧（public/licenses.txt）を作る。
// npm run build の前に自動で実行する。手で実行する場合: node scripts/licenses.mjs
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public', 'licenses.txt');
const EXTRA = path.join(import.meta.dirname, 'licenses-extra');

// 型定義だけの部品は配布物に入らないので除く
const SKIP = (name) => name.startsWith('@types/') || name === 'csstype';
// 開発用の部品だが、オフライン用のサービスワーカーに組み込まれるもの
const BUNDLED_DEV = ['workbox-core', 'workbox-precaching', 'workbox-routing', 'workbox-strategies', 'workbox-window'];
// WASM の中に組み込まれた部品（npm の部品としては現れない）
const EMBEDDED = {
  '@jsquash/jpeg': [{ title: 'MozJPEG / libjpeg-turbo（JPEG の書き出し）', file: 'codec/LICENSE.codec.md' }],
  '@jsquash/webp': [{ title: 'libwebp（WebP の書き出し）', file: 'codec/LICENSE.codec.md' }],
  '@jsquash/oxipng': [{ title: 'oxipng（PNG の圧縮）', file: 'codec/LICENSE.codec.md' }],
  '@jsquash/avif': [
    { title: 'libavif v1.0.1（AVIF の書き出し）', extra: 'libavif-LICENSE.txt' },
    { title: 'libaom v3.7.0（AV1 の符号化）', extra: 'libaom-LICENSE.txt' },
    { title: 'libaom v3.7.0 — Alliance for Open Media Patent License 1.0', extra: 'libaom-PATENTS.txt' },
    { title: 'libyuv（色の変換）', extra: 'libyuv-LICENSE.txt' },
    { title: 'libsharpyuv（libwebp の一部。ライセンスは libwebp と同じ）', file: '../webp/codec/LICENSE.codec.md' },
  ],
  'libraw-wasm': [
    { title: 'LibRaw 0.22.1（RAW の展開）— 著作権表示', extra: 'libraw-COPYRIGHT.txt' },
    { title: 'LibRaw 0.22.1 — GNU Lesser General Public License 2.1（CDDL 1.0 と選べるうち、こちらを適用）', extra: 'libraw-LICENSE.LGPL.txt' },
    { title: 'LibRaw 0.22.1 — Common Development and Distribution License 1.0', extra: 'libraw-LICENSE.CDDL.txt' },
    { title: 'Little CMS 2.19.1（色の変換）', extra: 'lcms2-LICENSE.txt' },
    { title: 'libjpeg（Independent JPEG Group。RAW に埋め込まれた JPEG の展開）', extra: 'libjpeg-LEGAL.txt' },
    { title: 'zlib（圧縮された RAW の展開）', extra: 'zlib-LICENSE.txt' },
  ],
};
const NOTES = {
  '@jsquash/jpeg': 'This software is based in part on the work of the Independent JPEG Group.',
  'libraw-wasm': [
    'This software is based in part on the work of the Independent JPEG Group.',
    'LibRaw は変更せずに WebAssembly にしたものを、別のファイル（libraw.wasm）として使っています。LibRaw のソース: https://github.com/LibRaw/LibRaw （0.22.1）、WebAssembly にする手順: https://github.com/ybouane/LibRaw-Wasm （v1.6.0）',
    'LibRaw is used unmodified, compiled to WebAssembly as a separate file (libraw.wasm). Source: https://github.com/LibRaw/LibRaw (0.22.1); build scripts: https://github.com/ybouane/LibRaw-Wasm (v1.6.0).',
  ].join(String.fromCharCode(10)),
};

const prodDirs = execSync('npm ls --omit=dev --all --parseable', { cwd: ROOT, encoding: 'utf8' })
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter((s) => s && path.resolve(s) !== ROOT);
const dirs = [...prodDirs, ...BUNDLED_DEV.map((n) => path.join(ROOT, 'node_modules', n))];

/** package.json の repository を開ける URL にする（owner/repo・github:owner/repo・git+https://… など） */
function repoUrl(repo) {
  if (!repo) return '';
  const short = repo.match(/^(?:github:)?([\w.-]+\/[\w.-]+)(\/.*)?$/);
  if (short) return `https://github.com/${short[1]}`;
  return repo.replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://').replace(/\.git$/, '');
}

const LICENSE_FILE = /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i;
const seen = new Set();
const pkgs = [];
for (const dir of dirs) {
  const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const key = `${pj.name}@${pj.version}`;
  if (SKIP(pj.name) || seen.has(key)) continue;
  seen.add(key);
  const file = fs.readdirSync(dir).find((f) => LICENSE_FILE.test(f));
  const license = (typeof pj.license === 'string' ? pj.license : pj.license?.type ?? 'unknown').replace(/^\((.*)\)$/, '$1');
  const repo = typeof pj.repository === 'string' ? pj.repository : pj.repository?.url;
  pkgs.push({
    name: pj.name,
    version: pj.version,
    license,
    url: repoUrl(repo) || pj.homepage || '',
    text: file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : null,
    dir,
  });
}
pkgs.sort((a, b) => a.name.localeCompare(b.name));

const LINE = '='.repeat(78);
const SUB = '-'.repeat(78);
const out = [
  'Lightbox が利用しているオープンソースソフトウェア',
  'Open source software used in Lightbox',
  '',
  'Lightbox は、以下のソフトウェアを利用しています。それぞれの著作権表示とライセンスを掲載します。',
  'This application includes the following third-party software. Their copyright notices and licenses follow.',
  '',
  ...pkgs.map((p) => `  ${p.name} ${p.version}  (${p.license})`),
  '',
];
const missing = [];
for (const p of pkgs) {
  out.push(LINE, `${p.name} ${p.version}`, `License: ${p.license}`);
  if (p.url) out.push(p.url);
  out.push(LINE, '');
  if (NOTES[p.name]) out.push(NOTES[p.name], '');
  if (p.text) out.push(p.text, '');
  else {
    missing.push(p.name);
    out.push(`(No license file is included in this package. License: ${p.license})`, '');
  }
  for (const e of EMBEDDED[p.name] ?? []) {
    const text = fs.readFileSync(e.file ? path.join(p.dir, e.file) : path.join(EXTRA, e.extra), 'utf8').trim();
    out.push(SUB, `${p.name} に含まれる部品: ${e.title}`, SUB, '', text, '');
  }
}
// Emscripten（WASM を動かすための補助コード）
out.push(LINE, 'Emscripten（WASM の部品を動かす補助コード / runtime code in the WASM codecs）', 'License: MIT / University of Illinois/NCSA', 'https://github.com/emscripten-core/emscripten', LINE, '');
out.push(fs.readFileSync(path.join(EXTRA, 'emscripten-LICENSE.txt'), 'utf8').trim(), '');

fs.writeFileSync(OUT, out.join('\n').replace(/\r\n/g, '\n'));
console.log(`licenses.txt: ${pkgs.length} 個の部品${missing.length ? `（ライセンス本文なし: ${missing.join(', ')}）` : ''}`);
