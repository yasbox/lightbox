// スマートフォン・タブレット・狭いウィンドウでの案内。この幅より狭いと画面が崩れて使えないため、アプリの上に重ねて出す
import { useEffect, useState } from 'react';

/** これより狭いと、左右のパネルと写真が並ばず画面が崩れる（px） */
export const MIN_APP_WIDTH = 900;

/** タッチ操作だけの端末（スマートフォン・タブレット）。マウスやタッチパッドのあるパソコンは含めない */
function touchOnly(): boolean {
  return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;
}

export function SmallScreenNotice() {
  const [screen, setScreen] = useState(() => ({ width: window.innerWidth, touch: touchOnly() }));
  const show = screen.touch || screen.width < MIN_APP_WIDTH;

  useEffect(() => {
    const update = () => setScreen({ width: window.innerWidth, touch: touchOnly() });
    const fine = window.matchMedia('(any-pointer: fine)');
    window.addEventListener('resize', update);
    fine.addEventListener('change', update);
    return () => {
      window.removeEventListener('resize', update);
      fine.removeEventListener('change', update);
    };
  }, []);

  // 案内を出している間は、見えていないアプリにキー操作が届かないようにする（ブラウザのショートカットはそのまま使える）
  useEffect(() => {
    if (!show) return;
    const stop = (e: KeyboardEvent) => e.stopPropagation();
    window.addEventListener('keydown', stop, true);
    return () => window.removeEventListener('keydown', stop, true);
  }, [show]);

  if (!show) return null;
  return (
    <div className="small-screen" role="alert">
      <div className="small-screen-box">
        <img src="/icons/icon-192.png" alt="" width={64} height={64} />
        <h1>Lightbox はパソコンでお使いください</h1>
        {screen.touch ? (
          <p>スマートフォンやタブレットでは使えません。パソコンの Chrome または Edge で開いてください。</p>
        ) : (
          <p>
            画面の横幅が足りません。ウィンドウを横幅 {MIN_APP_WIDTH}px 以上に広げると使えます（いまは {screen.width}px）。
          </p>
        )}
      </div>
    </div>
  );
}
