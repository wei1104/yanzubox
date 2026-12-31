export const api = window.yanzubox;

/** 去掉 Electron IPC 包装的前缀，只留下真正的错误信息。 */
export function cleanError(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error);
  message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '');
  message = message.replace(/^Error:\s*/i, '');
  return message || '未知错误';
}

export function formatTime(seconds?: number): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function sourceId(siteKey: string, vodId: string): string {
  return `${siteKey}:${vodId}`;
}
