import { execSync } from 'node:child_process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// 画面に出す版（ビルドした日時とコミット）。どの PC で古い版が動いているかを見分けるため
const stamp = (() => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  let hash = '';
  try {
    hash = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    hash = 'dev';
  }
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} ${hash}`;
})();

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(stamp) },
  plugins: [
    react(),
    // アプリとしてインストールでき、一度開けばオフラインでも動く
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['favicon.svg', 'icons/*.png'],
      manifest: {
        name: 'Lightbox',
        short_name: 'Lightbox',
        description: 'ブラウザで動く写真補正アプリ。写真は外部へ送られず、この PC の中だけで処理します。',
        lang: 'ja',
        theme_color: '#252525',
        background_color: '#1d1d1d',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,txt}'],
        // AVIF の WASM が大きいので上限を上げる
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
      },
    }),
  ],
  // jSquash・LibRaw は WASM（LibRaw は Worker も）を import.meta.url から読むため、事前バンドルの対象外にする
  optimizeDeps: {
    exclude: ['@jsquash/jpeg', '@jsquash/webp', '@jsquash/avif', '@jsquash/oxipng', 'libraw-wasm'],
  },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4096 },
});
