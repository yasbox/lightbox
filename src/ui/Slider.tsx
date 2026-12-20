// スライダーの共通操作
import { useLayoutEffect, useRef, useState } from 'react';
import type { ClipMode } from '../engine/Renderer';
import { newTxn } from '../state/editing';
import { setState } from '../state/store';

export interface SliderSpec {
  label: string;
  min: number;
  max: number;
  step: number;
  decimals: number;
  track?: 'temp' | 'tint' | 'sat' | 'plain';
  /** Alt を押しながらドラッグしたときの表示（白飛び 2 ／ 黒つぶれ 3） */
  clip?: ClipMode;
  defaultValue?: number;
  /** 値と目盛りの位置が比例しないとき（RAW の色温度など）：値 → 位置、位置 → 値 */
  scale?: { toPos: (v: number) => number; fromPos: (p: number) => number; posMin: number; posMax: number };
}

interface Props {
  spec: SliderSpec;
  value: number;
  disabled?: boolean;
  /** txn が同じ変更は1件の履歴にまとめる */
  onChange: (v: number, txn: string | undefined) => void;
}

/** 0 を中心に左右へ動かすスライダーだけ、正の値に + を付ける */
function format(v: number, decimals: number, signed: boolean): string {
  const s = v.toFixed(decimals);
  if (Number(s) === 0) return (0).toFixed(decimals);
  return v > 0 && signed ? `+${s}` : s;
}

/** 入力された数値を読む（全角の数字・全角のマイナス記号も受け付ける） */
function parseNumber(text: string): number {
  return parseFloat(text.normalize('NFKC').replace(/[−‐‑–—ー]/g, '-').replace('+', '').trim());
}

export function Slider({ spec, value, disabled, onChange }: Props) {
  const [text, setText] = useState<string | null>(null);
  // 入力中の文字と、入力を始めたときの文字（Esc や、何も変えずに離れたときは何もしないため）。
  // blur() の中から呼ぶ commit が古い値を見ないよう ref でも持つ
  const textRef = useRef<string | null>(null);
  const startText = useRef<string | null>(null);
  const txn = useRef<string | undefined>(undefined);
  // フォーカスしたら全体を選ぶ。表示が入力用の文字に替わった直後（描画の後）に選ぶ。次のフレームまで待つと、すぐ打った1文字目が選択で消えるため
  const inputRef = useRef<HTMLInputElement>(null);
  const selectPending = useRef(false);
  const justFocused = useRef(false);
  useLayoutEffect(() => {
    if (selectPending.current && document.activeElement === inputRef.current) inputRef.current?.select();
    selectPending.current = false;
  });
  const def = spec.defaultValue ?? 0;
  const clamp = (v: number) => Math.min(spec.max, Math.max(spec.min, v));
  const setBoth = (t: string | null) => {
    textRef.current = t;
    setText(t);
  };

  const commit = () => {
    const t = textRef.current;
    setBoth(null);
    if (t === null || t === startText.current) return;
    const v = parseNumber(t);
    if (!Number.isNaN(v)) onChange(clamp(Number(v.toFixed(spec.decimals))), undefined);
  };

  const endDrag = () => {
    txn.current = undefined;
    setState({ clipPreview: 0 });
  };

  return (
    <div className={`slider${disabled ? ' is-disabled' : ''}`}>
      <div className="slider-head">
        <label onDoubleClick={() => !disabled && onChange(def, undefined)} title="ダブルクリックで既定値に戻す">
          {spec.label}
        </label>
        <input
          ref={inputRef}
          className="slider-num"
          value={text ?? format(value, spec.decimals, spec.min < 0)}
          disabled={disabled}
          onFocus={() => {
            startText.current = value.toFixed(spec.decimals);
            selectPending.current = true;
            justFocused.current = true;
            setBoth(startText.current);
          }}
          onMouseUp={(e) => {
            // クリックで入ったとき、マウスを離した位置にカーソルが移って選択が外れないようにする
            if (justFocused.current) e.preventDefault();
            justFocused.current = false;
          }}
          onChange={(e) => setBoth(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') {
              setBoth(null);
              (e.target as HTMLInputElement).blur();
            }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const step = spec.step * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
              const v = clamp(Number((value + step).toFixed(spec.decimals)));
              onChange(v, undefined);
              startText.current = v.toFixed(spec.decimals);
              setBoth(startText.current);
            }
          }}
        />
      </div>
      <input
        type="range"
        className={`range track-${spec.track ?? 'plain'}`}
        min={spec.scale ? spec.scale.posMin : spec.min}
        max={spec.scale ? spec.scale.posMax : spec.max}
        step={spec.scale ? 1 : spec.step}
        value={spec.scale ? spec.scale.toPos(value) : value}
        disabled={disabled}
        onPointerDown={(e) => {
          txn.current = newTxn();
          if (e.altKey && spec.clip) setState({ clipPreview: spec.clip });
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onChange={(e) => onChange(spec.scale ? clamp(spec.scale.fromPos(Number(e.target.value))) : Number(e.target.value), txn.current)}
        onDoubleClick={() => onChange(def, undefined)}
      />
    </div>
  );
}
