// 書き出しのファイル名（{name} {seq:3} {date:YYYYMMDD} {w} {h}）
import { FORMAT_EXT, type ExportOptions } from './exportOptions';

export interface NameContext {
  /** 元のファイル名（拡張子付き） */
  name: string;
  takenAt?: string;
  /** 1 から始まる連番 */
  seq: number;
  total: number;
  w: number;
  h: number;
}

const pad = (n: number, d: number) => String(n).padStart(d, '0');

function formatDate(fmt: string, takenAt?: string): string {
  const d = takenAt ? new Date(takenAt) : new Date();
  const ok = !Number.isNaN(d.getTime()) ? d : new Date();
  return fmt
    .replace(/YYYY/g, String(ok.getFullYear()))
    .replace(/MM/g, pad(ok.getMonth() + 1, 2))
    .replace(/DD/g, pad(ok.getDate(), 2))
    .replace(/hh/g, pad(ok.getHours(), 2))
    .replace(/mm/g, pad(ok.getMinutes(), 2))
    .replace(/ss/g, pad(ok.getSeconds(), 2));
}

export function applyTemplate(template: string, c: NameContext): string {
  const base = c.name.replace(/\.[^.]+$/, '');
  return template.replace(/\{(\w+)(?::([^}]*))?\}/g, (all, key: string, arg: string | undefined) => {
    switch (key) {
      case 'name':
        return base;
      case 'seq':
        return pad(c.seq, arg ? Number(arg) || 1 : Math.max(3, String(c.total).length));
      case 'date':
        return formatDate(arg || 'YYYYMMDD', c.takenAt);
      case 'w':
        return String(c.w);
      case 'h':
        return String(c.h);
      default:
        return all;
    }
  });
}

export function outputFileName(o: ExportOptions, c: NameContext): string {
  const base = c.name.replace(/\.[^.]+$/, '');
  let stem: string;
  switch (o.nameMode) {
    case 'custom':
      stem = `${o.customName || '写真'}-${pad(c.seq, Math.max(3, String(c.total).length))}`;
      break;
    case 'date':
      stem = `${formatDate('YYYYMMDD', c.takenAt)}_${base}`;
      break;
    case 'template':
      stem = applyTemplate(o.template || '{name}', c);
      break;
    default:
      stem = base;
  }
  stem = stem.replace(/[\\/:*?"<>|]/g, '_').trim() || base;
  return `${stem}.${FORMAT_EXT[o.format]}`;
}
