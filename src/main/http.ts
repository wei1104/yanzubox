import iconv from 'iconv-lite';

export interface FetchTextOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  encoding?: string;
  userAgent?: string;
}

export interface FetchTextResult {
  text: string;
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  bytes: number;
  /** 原始响应字节（用于识别图片伪装 TVBox 配置等二进制格式）。 */
  raw: Buffer;
}

export const DEFAULT_UA = 'okhttp/3.15';

export function decodeBuffer(buf: Buffer, contentType?: string, forced?: string): string {
  if (forced) return iconv.decode(buf, forced);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return iconv.decode(buf.subarray(2), 'utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return iconv.decode(buf.subarray(2), 'utf16be');

  const head = buf.subarray(0, 4096).toString('latin1');
  const ctCharset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType ?? '')?.[1];
  const metaCharset =
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ??
    /<\?xml[^>]+encoding\s*=\s*["']([\w-]+)/i.exec(head)?.[1];
  const declared = (ctCharset ?? metaCharset ?? '').toLowerCase();
  if (declared && /gbk|gb2312|gb18030/.test(declared)) return iconv.decode(buf, 'gb18030');
  if (declared && declared !== 'utf-8' && declared !== 'utf8' && iconv.encodingExists(declared)) {
    try {
      return iconv.decode(buf, declared);
    } catch {
      // fall through to UTF-8
    }
  }

  const utf8 = buf.toString('utf8');
  const bad = (utf8.match(/\uFFFD/g) ?? []).length;
  if (bad > 2 && bad / Math.max(1, utf8.length) > 0.002) {
    try {
      return iconv.decode(buf, 'gb18030');
    } catch {
      return utf8;
    }
  }
  return utf8;
}

export async function fetchText(url: string, opts: FetchTextOptions = {}): Promise<FetchTextResult> {
  const headers: Record<string, string> = {
    'User-Agent': opts.userAgent ?? DEFAULT_UA,
    Accept: '*/*',
    ...(opts.headers ?? {}),
  };
  if (opts.userAgent) headers['User-Agent'] = opts.userAgent;
  const res = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20000),
  });
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  const outHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    outHeaders[k.toLowerCase()] = v;
  });
  const text = decodeBuffer(buf, res.headers.get('content-type') ?? undefined, opts.encoding);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText} (${url})`);
  }
  return { text, status: res.status, finalUrl: res.url, headers: outHeaders, bytes: buf.length, raw: buf };
}

export async function fetchJson<T = unknown>(url: string, opts: FetchTextOptions = {}): Promise<T> {
  const res = await fetchText(url, opts);
  const cleaned = res.text.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch (e) {
    throw new Error(`响应不是合法 JSON：${(e as Error).message}（前 80 字：${cleaned.slice(0, 80).replace(/\s+/g, ' ')}）`);
  }
}

export function unescapeHtml(value: unknown): string {
  const s = value == null ? '' : String(value);
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)));
}

export function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}
