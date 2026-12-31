/**
 * 播放地址相关的纯函数工具（不依赖 Electron，可在 Node 里单独单测）。
 */

/** 宽松的 query 解析：即使 URL 不规范（如 `http://127.0.0.1:-1/proxy?do=bili&aid=..`）也能取到参数。 */
export function looseQuery(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  const q = url.indexOf('?');
  if (q < 0) return out;
  for (const pair of url.slice(q + 1).split('#')[0].split('&')) {
    const i = pair.indexOf('=');
    if (i <= 0) continue;
    try {
      out[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
    } catch {
      out[pair.slice(0, i)] = pair.slice(i + 1);
    }
  }
  return out;
}

/** 解析爬虫返回的 header 字段：JSON 对象 / JSON 字符串 / 原始 `K: V` 行。 */
export function parseHeader(input: unknown): Record<string, string> {
  if (!input) return {};
  let obj: unknown = input;
  if (typeof input === 'string') {
    const s = input.trim();
    if (!s) return {};
    try {
      obj = JSON.parse(s);
    } catch {
      const out: Record<string, string> = {};
      for (const line of s.split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
      return out;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k && v != null) out[k] = String(v);
  }
  return out;
}

function isDirectUrl(s: string): boolean {
  return /^(https?|rtmp|rtsp|rtp|udp):\/\//i.test(s);
}

/** 从 spider 的 playerContent.url 里挑出真正的播放地址（兼容 ["标签", "URL", ...] 数组）。 */
export function pickPlayUrl(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') {
    const s = value.trim();
    return isDirectUrl(s) ? s : '';
  }
  if (Array.isArray(value)) {
    for (const v of value) {
      const u = pickPlayUrl(v);
      if (u) return u;
    }
    return '';
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return pickPlayUrl(o.url ?? o.playUrl ?? o.src);
  }
  return '';
}

/** 是否是 TVBox 安卓端本地代理地址（如 `http://127.0.0.1:-1/proxy?do=bili&aid=..`）。 */
export function isLocalProxyUrl(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)[:\/]/i.test(url) && /[?&]do=/i.test(url);
}

/** 从解析接口的响应（JSON / HTML / 纯文本）里提取直链和可选请求头。 */
export function extractParseUrl(text: string): { url: string; headers?: Record<string, string> } | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const isUrl = (u: string): boolean => /^(https?|rtmp|rtsp):\/\//i.test(u);
  try {
    const data = JSON.parse(t) as Record<string, unknown>;
    const candidates: unknown[] = [
      data.url,
      data.playUrl,
      typeof data.data === 'string' ? data.data : null,
      data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>).url : null,
      data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>).playUrl : null,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && isUrl(c.trim())) {
        let obj: unknown = data;
        if (data.data && typeof data.data === 'object') obj = data.data;
        return { url: c.trim(), headers: parseHeader((obj as Record<string, unknown>).header) };
      }
    }
  } catch {
    // 不是 JSON：从 HTML/纯文本里捞第一条直链
    const m = /(https?:\/\/[^\s"'<>\\]+)/i.exec(t);
    if (m && isUrl(m[1])) return { url: m[1] };
  }
  return null;
}
