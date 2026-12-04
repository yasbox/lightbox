# Lightbox

**Adobe Lightroom（クラウド版）を手本にした、ブラウザで動く写真補正アプリです。**

画面の配置、スライダーの名前と範囲、ショートカットを Lightroom に合わせています。Lightroom で写真を選び、補正して書き出すまでの流れを、同じ手順でブラウザの中で行えます。写真も補正内容も外部へは送らず、すべて手元の PC の中で処理・保存します。オープンソース（MIT ライセンス）です。

> **English summary** — Lightbox is a photo editing web app for desktop Chrome and Edge, modeled on Adobe Lightroom (cloud version): the same panel layout, slider names and ranges, and keyboard shortcuts. Open a folder of photos, adjust light, color, effects and detail with fast, non-destructive GPU (WebGL2) processing, sync settings across similar shots, and batch-export to JPEG, PNG, WebP or AVIF. Everything runs locally in your browser: no uploads, no server. It can be installed as an app and works offline. The user interface is in Japanese. Released under the MIT License. Lightbox is an independent project and is not affiliated with or endorsed by Adobe.

![編集画面](screenshots/edit.jpg)

## Lightroom を使ったことがあれば、すぐに使えます

- **同じ画面の配置**：左にフォルダ、中央に写真、右に編集パネル、下にフィルムストリップ。写真グリッド・詳細・編集・切り抜きの切り替え方も同じです。
- **同じ名前・同じ範囲のスライダー**：ライト・カラー・効果・ディテールの各スライダーは、Lightroom で JPEG を編集するときと同じ名前・範囲・既定値です（露光量は −5.00〜+5.00、ほかは −100〜+100 など）。
- **効き方も見比べて近づけた**：同じ写真を Lightroom と並べて見比べながら、露光量・ハイライト・シャドウ・白レベル・黒レベル・かすみの除去などの効き方を近づけています。計算方法は独自のものなので、結果が完全に一致するわけではありません。
- **主なショートカットも同じ**：G・D・E・C で表示の切り替え、P・X・U でフラグ、0〜5 で星、Shift+A で自動補正、\ で補正前、Y で補正前後の比較、J で白飛び・黒つぶれの警告、Ctrl+Shift+C で設定を選んでコピー、など。
- **同じ作業の流れ**：フラグと星で選ぶ → 1枚を補正する → 設定のコピー＆ペースト・同期・プリセットで似た写真にも当てる → まとめて書き出す。

### Lightroom との違い

| | |
| --- | --- |
| **同じようにできること** | ライト・カラー・効果・ディテールの基本補正、自動補正、白黒、ホワイトバランスのスポイト、切り抜き・角度補正、設定のコピー＆ペースト・同期、プリセット、バージョン、補正前後の比較、一括書き出し |
| **まだできないこと** | トーンカーブ、カラーミキサー、カラーグレーディング、マスク（部分補正）、修復、レンズ補正、RAW 現像、クラウドへの保存・同期 |
| **Lightbox で加えたこと** | ぼかし（シャープが効きすぎた写真を柔らかくする）。写真を外部へ送らず、すべて PC の中で処理すること。オープンソースであること |

## 特長

- **写真を外へ送らない**：読み込みから補正・書き出しまで、すべてブラウザの中で行います。サーバー側の処理はなく、通信はアプリ自体を読み込むときだけです。
- **元の写真を書き換えない**：補正内容は別に保存し、書き出すときに新しいファイルを作ります。いつでも補正前に戻せます。
- **動かしながら確かめられる**：補正は GPU（WebGL2）で計算するので、スライダーの動きがすぐ写真に反映されます。
- **たくさんの写真をまとめて**：設定のコピー＆ペースト・同期・プリセットで似た写真に同じ補正をかけ、一括で書き出せます。
- **アプリとして使える**：インストールすると独立したウィンドウで開け、一度開けばオフラインでも動きます。

## 画面

| 写真の一覧 | 補正前と補正後 |
| --- | --- |
| ![写真の一覧](screenshots/grid.jpg) | ![補正前と補正後](screenshots/compare.jpg) |
| **切り抜き・角度補正** | **書き出し** |
| ![切り抜き・角度補正](screenshots/crop.jpg) | ![書き出し](screenshots/export.jpg) |

## できること

| 区分 | 内容 |
| --- | --- |
| 読み込み | フォルダを開く（サブフォルダも含められる）、写真を追加、ドラッグ＆ドロップ。JPEG・PNG・WebP・AVIF・TIFF・GIF・BMP。TIFF のカラープロファイル（Adobe RGB など）は sRGB に変換 |
| 整理 | 写真グリッド・正方形グリッド・詳細・編集の表示、フラグ（採用・除外）、星（0〜5）、並べ替え、絞り込み、一覧から外す（元の写真は消さない） |
| ライト | 露光量・コントラスト・ハイライト・シャドウ・白レベル・黒レベル |
| カラー | ホワイトバランス（自動・スポイト）、色温度、色かぶり補正、自然な彩度、彩度、白黒 |
| 効果 | テクスチャ・明瞭度・かすみの除去・周辺光量補正・粒子 |
| ディテール | シャープ、ノイズ軽減・カラーノイズ軽減、ぼかし（シャープが効きすぎた写真を柔らかくする） |
| 自動補正 | 写真の明るさの分布から、ライトと自然な彩度を自動で調整 |
| 切り抜き | 縦横比（よく使う比率の登録も可）、角度、水平ツール、90度回転、反転、ガイド |
| 表示 | ヒストグラム、白飛び・黒つぶれの警告、補正前の表示、補正前後を並べて比較、拡大・縮小（全体表示〜1600%）、全画面 |
| 設定の適用 | コピー＆ペースト、項目を選んでコピー、前の写真の設定をペースト、同期・自動同期、補正プリセット（読み込み・書き出し） |
| 履歴 | 取り消し・やり直し、操作履歴、名前を付けたバージョン |
| 書き出し | JPEG・PNG・WebP・AVIF。フォルダ・元のフォルダ内のサブフォルダ・ZIP へ。サイズ、画質、ファイルサイズの上限、出力シャープ、ファイル名の規則、メタデータ（位置情報の削除など）、書き出しプリセット。裏で実行するので書き出し中も作業を続けられる |
| 保存 | 補正内容・フラグ・星・プリセットは自動で保存。同じフォルダを開き直すと補正が戻る。バックアップの書き出し・読み込み |

トーンカーブ・カラーミキサー・カラーグレーディング・マスク（部分補正）・RAW 現像などには、今のところ対応していません（上の「Lightroom との違い」）。

## 使い方

1. Chrome か Edge でアプリを開き、「ファイル › フォルダを開く」（Ctrl+O）で写真のフォルダを選びます。
2. 写真をダブルクリックすると編集画面になります。右のパネルのスライダーで補正します。「自動」（Shift+A）で、写真に合わせた補正から始めることもできます。
3. 似た写真には、「設定をコピー」（Ctrl+C）と「設定をペースト」（Ctrl+V）で同じ補正をかけられます。複数の写真を選んで同期することもできます。
4. 「書き出し」（Ctrl+Shift+E）で、形式・サイズ・ファイル名などを選んで書き出します。

補正内容は自動で保存されます。アプリを開き直したときは、前回のフォルダへのアクセスを許可すると、写真と補正が戻ります。

### 主なショートカット

| キー | 動作 |
| --- | --- |
| G ／ E ／ C | 写真グリッド ／ 編集 ／ 切り抜き |
| ← ／ → | 前 ／ 次の写真 |
| P ／ X ／ 0〜5 | 採用 ／ 除外 ／ 星 |
| Shift+A | 自動補正 |
| \ ／ Y | 補正前を表示 ／ 補正前後を並べる |
| Z ／ マウスホイール | 100% 表示 ／ 拡大・縮小 |
| Ctrl+C ／ Ctrl+V | 設定をコピー ／ ペースト |
| Ctrl+Z ／ Ctrl+Shift+Z | 取り消し ／ やり直し |
| Ctrl+Shift+E | 書き出し |

すべてのショートカットは、アプリの中で Ctrl+/ を押すと一覧で見られます。写真やサムネイルを右クリックすると、よく使う操作のメニューも出ます。

## データの保存について

- 補正内容・フラグ・星・プリセットは、ブラウザの中（IndexedDB）に保存されます。外部には送りません。
- 保存先はブラウザごと・PC ごとです。別の PC やブラウザへ移すときは、「ファイル › バックアップの書き出し」と「バックアップの読み込み」を使います。
- ブラウザの設定でこのサイトのデータを消すと、補正内容も消えます（元の写真は消えません）。

## 動作環境

- パソコンの Chrome または Edge（最新版）
- フォルダの読み書きに File System Access API、補正に WebGL2 を使います。Firefox・Safari、スマートフォン・タブレットには対応していません。
- 画面は日本語のみです。

## 自分で動かす

Node.js（20.19 以降、または 22.12 以降）が必要です。

```bash
git clone https://github.com/yasbox/lightbox.git
cd lightbox
npm install
npm run dev        # 開発用サーバー（http://localhost:5173）
```

自分のサイトに置くときは、`npm run build` で `dist/` に書き出し、その中身を HTTPS で配信できる静的ホスティングのドメイン直下（`/`）に置きます。サーバー側の処理は要りません。

### テスト

```bash
npm test            # 単体テスト（切り抜きの計算・ファイル名・メタデータ・自動補正など）
npm run test:e2e    # 画面操作の自動テスト（インストール済みの Chrome を使う）
npm run test:perf   # 性能計測（読み込み・切り替え・一括書き出し）
```

### フォルダ構成

```
src/engine/   補正処理（WebGL2 のシェーダー、パラメータの定義）
src/model/    データの形（補正内容・切り抜きの計算・書き出し設定・ファイル名）
src/state/    状態と操作（読み込み・補正・履歴・同期・書き出し・保存）
src/io/       読み込み・書き出し（重い処理は Worker）、メタデータ、フォルダ操作
src/db/       保存（IndexedDB）
src/ui/       画面の部品
tests/        画面操作の自動テスト・性能計測
scripts/      ライセンス一覧の作成
```

### 使っている技術

- Vite・React・TypeScript、状態管理は Zustand、保存は Dexie（IndexedDB）
- 補正：WebGL2 のシェーダー
- 画像の圧縮：jSquash（MozJPEG・libwebp・libavif・OxiPNG）、縮小：pica、TIFF：UTIF、メタデータ：exifr・piexifjs、ZIP：fflate
- インストール・オフライン対応：vite-plugin-pwa（Workbox）

## ライセンス

[MIT ライセンス](LICENSE)です。

利用しているソフトウェアの著作権表示とライセンスは [public/licenses.txt](public/licenses.txt) にまとめてあり、アプリの「ヘルプ › このアプリについて › ライセンス」からも見られます。この一覧は `npm run build` のたびに `scripts/licenses.mjs` が作り直します。

## 商標について

Adobe および Lightroom は、Adobe の米国およびその他の国における登録商標または商標です。Lightbox は個人が作ったアプリで、Adobe とは関係がなく、Adobe が承認・支援しているものでもありません。Lightroom の名前は、操作や機能を説明するためだけに使っています。Adobe のロゴ・アイコン・フォントなどは使っていません。

Adobe and Lightroom are either registered trademarks or trademarks of Adobe in the United States and/or other countries. Lightbox is an independent project and is not affiliated with, endorsed by, or sponsored by Adobe.
