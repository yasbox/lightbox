// サービスワーカーの登録と、新しい版の通知（作業中に勝手に再読み込みしない）
import { registerSW } from 'virtual:pwa-register';
import { setState, toast } from './state/store';

let update: ((reload?: boolean) => Promise<void>) | null = null;

export function setupPwa() {
  if (import.meta.env.DEV) return;
  update = registerSW({
    onNeedRefresh() {
      setState({ updateReady: true });
    },
    onOfflineReady() {
      toast('オフラインでも使えるようになりました');
    },
    // インストールしたアプリは開いたままのことが多いので、1時間ごとと、ウィンドウに戻ってきたときにも新しい版を確かめる
    onRegisteredSW(_url, reg) {
      if (!reg) return;
      const check = () => void reg.update().catch(() => {});
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
    },
  });
  console.info(`Lightbox ${__APP_VERSION__}`);
}

export function applyUpdate() {
  void update?.(true);
}
