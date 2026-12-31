import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { logger } from './logger';
import type { AcceleratorStats, DnsMode } from '../shared/types';

export type { AcceleratorStats, DnsMode };

interface CacheEntry {
  buf: Buffer;
  ts: number;
  hits: number;
  contentType: string;
}

interface UpstreamResponse {
  res: IncomingMessage;
  usedIp: string;
}

const MAX_CACHE_BYTES = 180 * 1024 * 1024; // 180 MiB 分片内存缓存上限
const SEGMENT_PREFETCH_COUNT = 10; // 预取当前播放位置前方的 10 个切片
const PREFETCH_CONCURRENCY = 4;

function base64url(input: string): string {
  return Buffer.from(input, 'utf8').toString('base64url');
}

function unbase64url(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export class CdnAccelerator {
  private server: http.Server | null = null;
  private port = 0;
  private readonly token = randomBytes(16).toString('hex');
  private enabled = true;
  private dnsMode: DnsMode = 'best';
  private dnsCache = new Map<string, { ips: string[]; expiresAt: number }>();
  private bestCache = new Map<string, { list: Array<{ ip: string; rttMs: number }>; expiresAt: number }>();
  private segmentCache = new Map<string, CacheEntry>();
  private cacheBytes = 0;
  private prefetchedQueue: string[] = [];
  private activePrefetch = new Set<string>();
  private pendingHeaders = new Map<string, Record<string, string> | undefined>();
  private stats = {
    proxyRequests: 0,
    segmentRequests: 0,
    prefetchHits: 0,
    prefetchedSegments: 0,
    lastBestNode: null as AcceleratorStats['lastBestNode'],
  };

  private httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });
  private httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });

  configure(opts: { enabled: boolean; dnsMode: DnsMode }): void {
    this.enabled = Boolean(opts.enabled);
    if (['best', 'aliyun', 'tencent', 'system'].includes(opts.dnsMode)) this.dnsMode = opts.dnsMode;
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      const srv = this.server!;
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
    logger.info('cdn-accel', `本地 CDN/DNS 加速代理已监听 127.0.0.1:${this.port}`);
  }

  getStats(): AcceleratorStats {
    return {
      enabled: this.enabled,
      running: Boolean(this.server),
      port: this.port,
      dnsMode: this.dnsMode,
      proxyRequests: this.stats.proxyRequests,
      segmentRequests: this.stats.segmentRequests,
      prefetchHits: this.stats.prefetchHits,
      prefetchedSegments: this.stats.prefetchedSegments,
      cacheBytes: this.cacheBytes,
      lastBestNode: this.stats.lastBestNode,
    };
  }

  private isLocalLoopback(rawUrl: string): boolean {
    try {
      const u = new URL(rawUrl);
      return (
        u.hostname === '127.0.0.1' ||
        u.hostname === 'localhost' ||
        u.hostname === '::1' ||
        u.hostname === '[::1]' ||
        rawUrl.includes('/chunk') // 网盘 4K 的 Java 分块代理流已是本地流，不再二次代理
      );
    } catch {
      return true;
    }
  }

  /** 把远端播放地址改写为本地加速代理地址；未开启、本地回环或已包装地址原样返回 */
  async wrapUrl(rawUrl: string, headers?: Record<string, string>, isLive = false): Promise<string> {
    if (!this.enabled || !/^https?:\/\//i.test(rawUrl) || this.isLocalLoopback(rawUrl)) return rawUrl;
    if (rawUrl.includes(`__yztoken=${this.token}`)) return rawUrl;
    if (!this.server) await this.start();
    const h = headers && Object.keys(headers).length ? `&h=${base64url(JSON.stringify(headers))}` : '';
    return `http://127.0.0.1:${this.port}/stream?u=${encodeURIComponent(rawUrl)}&__yztoken=${this.token}&live=${isLive ? 1 : 0}${h}`;
  }

  private buildLocalUrl(pathname: '/stream' | '/seg', target: string, headers?: Record<string, string>, isLive = false): string {
    const h = headers && Object.keys(headers).length ? `&h=${base64url(JSON.stringify(headers))}` : '';
    return `http://127.0.0.1:${this.port}${pathname}?u=${encodeURIComponent(target)}&__yztoken=${this.token}&live=${isLive ? 1 : 0}${h}`;
  }

  private decodeHeaders(h: string | null): Record<string, string> | undefined {
    if (!h) return undefined;
    try {
      const obj = JSON.parse(unbase64url(h));
      if (obj && typeof obj === 'object') return obj as Record<string, string>;
    } catch { /* ignore */ }
    return undefined;
  }

  private fetchJson(url: string, timeoutMs = 4000): Promise<any> {
    return new Promise((resolve, reject) => {
      const req = https.get(
        url,
        { timeout: timeoutMs, headers: { accept: 'application/dns-json', 'user-agent': 'yanzubox-dns/1.0' } },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > 512 * 1024) { req.destroy(); return; }
            chunks.push(c);
          });
          res.on('end', () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('DoH timeout')));
      req.on('error', reject);
    });
  }

  private async dohLookup(host: string, provider: 'aliyun' | 'tencent'): Promise<string[]> {
    const url =
      provider === 'aliyun'
        ? `https://dns.alidns.com/resolve?name=${encodeURIComponent(host)}&type=A`
        : `https://doh.pub/dns-query?name=${encodeURIComponent(host)}&type=A`;
    const j = await this.fetchJson(url);
    const out: string[] = [];
    if (Array.isArray(j?.Answer)) {
      for (const a of j.Answer) {
        if (a && a.type === 1 && typeof a.data === 'string' && net.isIPv4(a.data)) out.push(a.data);
      }
    }
    return out;
  }

  private async systemLookup(host: string): Promise<string[]> {
    const addrs = await dns.lookup(host, { all: true, family: 4 });
    return addrs.map((a) => a.address);
  }

  private tcpRtt(ip: string, port: number, timeoutMs = 1000): Promise<number> {
    return new Promise((resolve) => {
      const start = Date.now();
      const sock = net.createConnection({ host: ip, port });
      let done = false;
      const finish = (rtt: number) => {
        if (done) return;
        done = true;
        sock.destroy();
        resolve(rtt);
      };
      sock.once('connect', () => finish(Date.now() - start));
      sock.once('error', () => finish(Number.POSITIVE_INFINITY));
      sock.setTimeout(timeoutMs, () => finish(Number.POSITIVE_INFINITY));
    });
  }

  /** 解析目标域名的候选 IP 列表（按优选延迟或 DNS 返回顺序排序） */
  private async resolveCandidates(host: string, port: number): Promise<string[]> {
    const isIp = net.isIP(host) !== 0;
    if (isIp || this.dnsMode === 'system') {
      return isIp ? [host] : this.systemLookup(host);
    }
    const cacheKey = `${host}:${port}:${this.dnsMode}`;
    const cached = this.bestCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.list.map((x) => x.ip);

    let ips: string[] = [];
    let sysIps: string[] = [];
    try { sysIps = await this.systemLookup(host); } catch { /* ignore */ }
    if (this.dnsMode === 'aliyun' || this.dnsMode === 'tencent') {
      try { ips = await this.dohLookup(host, this.dnsMode); } catch (e) {
        logger.warn('cdn-accel', `DoH 查询失败，回退系统 DNS：${(e as Error).message}`);
      }
      ips = Array.from(new Set([...ips, ...sysIps]));
    } else {
      // best：阿里 DoH + 系统 DNS 合并，再 TCP 测速选最低延迟节点
      let dohIps: string[] = [];
      try { dohIps = await this.dohLookup(host, 'aliyun'); } catch { /* fallback */ }
      ips = Array.from(new Set([...sysIps, ...dohIps])).slice(0, 8);
      if (ips.length <= 1) {
        const list = ips.map((ip) => ({ ip, rttMs: 0 }));
        this.bestCache.set(cacheKey, { list, expiresAt: Date.now() + 4 * 60 * 1000 });
        return ips;
      }
      const measured = await Promise.all(ips.map(async (ip) => ({ ip, rttMs: await this.tcpRtt(ip, port, 900) })));
      const reachable = measured.filter((m) => Number.isFinite(m.rttMs)).sort((a, b) => a.rttMs - b.rttMs);
      const best = reachable[0];
      if (best) {
        this.stats.lastBestNode = { host, ip: best.ip, rttMs: best.rttMs };
        const rest = measured.filter((m) => m.ip !== best.ip).sort((a, b) => a.rttMs - b.rttMs);
        const list = [best, ...rest].map((m) => ({ ip: m.ip, rttMs: Number.isFinite(m.rttMs) ? m.rttMs : 9999 }));
        this.bestCache.set(cacheKey, { list, expiresAt: Date.now() + 4 * 60 * 1000 });
        return list.map((m) => m.ip);
      }
      return sysIps.length ? sysIps : ips;
    }
    if (!ips.length) ips = sysIps;
    this.bestCache.set(cacheKey, { list: ips.map((ip) => ({ ip, rttMs: 0 })), expiresAt: Date.now() + 4 * 60 * 1000 });
    return ips;
  }

  private cleanForwardHeaders(headers: Record<string, string> | undefined, host: string, range?: string): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(headers || {})) {
      if (!v) continue;
      if (/^(host|connection|content-length|transfer-encoding|accept-encoding)$/i.test(k)) continue;
      out[k] = v.startsWith('@') ? v.slice(1) : v;
    }
    out.Host = host;
    out['Accept-Encoding'] = 'identity'; // 避免 gzip/br 影响切片缓存与 Range 语义
    out['Accept'] = '*/*';
    if (range) out.Range = range;
    return out;
  }

  private singleUpstream(
    target: URL,
    connectIp: string,
    headers: Record<string, string> | undefined,
    range: string | undefined,
    method: string,
  ): Promise<IncomingMessage> {
    const isHttps = target.protocol === 'https:';
    const mod = isHttps ? https : http;
    const reqHeaders = this.cleanForwardHeaders(headers, target.host, range);
    const opts: https.RequestOptions = {
      protocol: target.protocol,
      hostname: connectIp,
      port: target.port || (isHttps ? 443 : 80),
      path: target.pathname + target.search,
      method,
      headers: reqHeaders,
      agent: isHttps ? this.httpsAgent : this.httpAgent,
      timeout: 20000,
    };
    if (isHttps) {
      opts.servername = target.hostname;
      opts.checkServerIdentity = (_h, cert) => tls.checkServerIdentity(target.hostname, cert);
    }
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = mod.request(opts, (res) => {
        clearTimeout(reqTimeout);
        resolve(res);
      });
      const reqTimeout = setTimeout(() => {
        req.destroy(new Error('upstream timeout'));
      }, 25000);
      req.on('timeout', () => req.destroy(new Error('upstream idle timeout')));
      req.on('error', (err) => {
        clearTimeout(reqTimeout);
        reject(err);
      });
      req.end();
    });
  }

  /** 按优选 IP 顺序尝试，失败自动回退系统 DNS IP，保证可播性优先 */
  private async openUpstream(
    target: URL,
    headers: Record<string, string> | undefined,
    range: string | undefined,
    method = 'GET',
  ): Promise<UpstreamResponse> {
    const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
    const preferred = await this.resolveCandidates(target.hostname, port);
    let sysIps: string[] = [];
    if (this.dnsMode !== 'system') {
      try { sysIps = await this.systemLookup(target.hostname); } catch { /* ignore */ }
    } else {
      sysIps = preferred;
    }
    const order = Array.from(new Set([...preferred.slice(0, 3), ...sysIps.slice(0, 3)]));
    if (!order.length) throw new Error(`域名解析失败：${target.hostname}`);

    let lastErr: Error | null = null;
    for (let i = 0; i < Math.min(order.length, 4); i++) {
      const ip = order[i];
      try {
        const res = await this.singleUpstream(target, ip, headers, range, method);
        // 优选节点返回 403/451 且还有系统 DNS IP 可试时，自动换系统 DNS 再试一次（部分 CDN 绑定特定调度节点）
        if (res.statusCode && res.statusCode >= 403 && res.statusCode !== 416 && i < Math.min(order.length, 4) - 1) {
          res.resume();
          continue;
        }
        return { res, usedIp: ip };
      } catch (e) {
        lastErr = e as Error;
      }
    }
    throw lastErr || new Error('所有候选 CDN 节点均连接失败');
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.searchParams.get('__yztoken') !== this.token) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      const rawTarget = u.searchParams.get('u') || '';
      if (!/^https?:\/\//i.test(rawTarget)) {
        res.writeHead(400);
        res.end('bad target');
        return;
      }
      const target = new URL(rawTarget);
      const headers = this.decodeHeaders(u.searchParams.get('h'));
      const isLive = u.searchParams.get('live') === '1';
      const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const isSeg = u.pathname === '/seg';

      if (isSeg) {
        this.stats.segmentRequests++;
        const cached = this.getCachedSegment(rawTarget, range);
        if (cached) {
          this.stats.prefetchHits++;
          res.writeHead(cached.status, cached.headers);
          if (req.method === 'HEAD') res.end();
          else res.end(cached.body);
          return;
        }
      } else {
        this.stats.proxyRequests++;
      }

      const up = await this.openUpstream(target, headers, range, req.method || 'GET');
      const upstream = up.res;
      res.on('close', () => {
        if (!upstream.complete) upstream.destroy();
      });
      const status = upstream.statusCode || 200;
      const rawCt = String(upstream.headers['content-type'] || '');
      const contentLength = Number(upstream.headers['content-length'] || 0);

      // 对 m3u8 文本内容做本地切片 URL 重写与预取
      const maybePlaylist = /\.m3u8($|\?)/i.test(target.pathname) || /mpegurl|m3u8/i.test(rawCt);
      const tooBigForPlaylist = contentLength > 4 * 1024 * 1024;
      if (req.method !== 'HEAD' && maybePlaylist && status === 200 && !tooBigForPlaylist && !range) {
        const body = await this.readBody(upstream, 4 * 1024 * 1024);
        const text = body.toString('utf8');
        if (text.trimStart().startsWith('#EXTM3U')) {
          const rewritten = this.rewritePlaylist(text, target.toString(), headers, isLive);
          const outHeaders: Record<string, string | number> = {
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Length': Buffer.byteLength(rewritten),
          };
          res.writeHead(200, outHeaders);
          res.end(rewritten);
          return;
        }
        // 内容其实是普通文本/子资源，原样回写
        res.writeHead(status, { 'Content-Type': rawCt || 'application/octet-stream', 'Content-Length': body.length });
        res.end(body);
        return;
      }

      // 切片完整 200 响应（小文件）直接收进缓存再完整吐出，以便下次命中
      const canCacheSegment =
        isSeg &&
        status === 200 &&
        !range &&
        contentLength > 0 &&
        contentLength < 32 * 1024 * 1024 &&
        !/mpegurl|m3u8/i.test(rawCt) &&
        !/\.m3u8($|\?)/i.test(target.pathname);
      if (canCacheSegment) {
        const body = await this.readBody(upstream, 32 * 1024 * 1024);
        this.putSegmentCache(rawTarget, body, rawCt || 'video/mp2t');
        const ct = rawCt || 'video/mp2t';
        res.writeHead(200, { 'Content-Type': ct, 'Content-Length': body.length, 'Accept-Ranges': 'bytes' });
        if (req.method === 'HEAD') res.end();
        else res.end(body);
        return;
      }

      const forwardHeaders: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(upstream.headers)) {
        if (v == null) continue;
        if (/^(connection|transfer-encoding|keep-alive|proxy-authenticate|upgrade)$/i.test(k)) continue;
        forwardHeaders[k] = v as string | number;
      }
      if (!forwardHeaders['accept-ranges'] && !forwardHeaders['Accept-Ranges']) forwardHeaders['Accept-Ranges'] = 'bytes';
      res.writeHead(status >= 100 && status <= 599 ? status : 200, forwardHeaders);
      upstream.pipe(res);
    } catch (e) {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`cdn accel error: ${(e as Error).message}`);
    }
  }

  private readBody(stream: IncomingMessage, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) {
          stream.destroy();
          reject(new Error('body exceeds limit'));
          return;
        }
        chunks.push(c);
      });
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  }

  private getCachedSegment(target: string, range?: string): { status: number; headers: Record<string, string | number>; body: Buffer } | null {
    const entry = this.segmentCache.get(target);
    if (!entry) return null;
    entry.ts = Date.now();
    entry.hits++;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)/i.exec(range);
      if (m) {
        const total = entry.buf.length;
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
        if (start < total && start <= end) {
          const slice = entry.buf.subarray(start, end + 1);
          return {
            status: 206,
            headers: {
              'Content-Type': entry.contentType,
              'Content-Length': slice.length,
              'Content-Range': `bytes ${start}-${end}/${total}`,
            },
            body: slice,
          };
        }
      }
    }
    return {
      status: 200,
      headers: { 'Content-Type': entry.contentType, 'Content-Length': entry.buf.length, 'Accept-Ranges': 'bytes' },
      body: entry.buf,
    };
  }

  private putSegmentCache(target: string, buf: Buffer, contentType = 'video/mp2t'): void {
    if (!buf.length || buf.length > 32 * 1024 * 1024) return;
    const old = this.segmentCache.get(target);
    if (old) this.cacheBytes -= old.buf.length;
    this.segmentCache.set(target, { buf, ts: Date.now(), hits: 0, contentType });
    this.cacheBytes += buf.length;
    // LRU 淘汰最久未访问切片
    while (this.cacheBytes > MAX_CACHE_BYTES && this.segmentCache.size > 0) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.segmentCache) {
        if (v.ts < oldestTs) { oldestTs = v.ts; oldestKey = k; }
      }
      if (!oldestKey) break;
      const evicted = this.segmentCache.get(oldestKey)!;
      this.cacheBytes -= evicted.buf.length;
      this.segmentCache.delete(oldestKey);
    }
  }

  private rewritePlaylist(text: string, baseUrl: string, headers: Record<string, string> | undefined, isLive: boolean): string {
    const lines = text.split(/\r?\n/);
    const segUrls: string[] = [];
    const out = lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // 重写 EXT-X-KEY / EXT-X-MAP 里的加密 key 或 init map 地址
        if (/^#EXT-X-(KEY|MAP):/i.test(trimmed) && trimmed.includes('URI="')) {
          return line.replace(/URI="([^"]+)"/g, (_full, uri: string) => {
            try {
              const abs = new URL(uri, baseUrl).href;
              return `URI="${this.buildLocalUrl('/seg', abs, headers, isLive)}"`;
            } catch { return `URI="${uri}"`; }
          });
        }
        return line;
      }
      try {
        const abs = new URL(trimmed, baseUrl).href;
        segUrls.push(abs);
        return this.buildLocalUrl('/seg', abs, headers, isLive);
      } catch {
        return line;
      }
    });
    // 仅对 VOD（有 ENDLIST）做点播切片并发预取，避免直播流缓存膨胀
    if (!isLive && text.includes('#EXT-X-ENDLIST') && segUrls.length) {
      this.schedulePrefetch(segUrls.slice(0, SEGMENT_PREFETCH_COUNT), headers);
    }
    return out.join('\n');
  }

  private schedulePrefetch(urls: string[], headers?: Record<string, string>): void {
    // 队列只保留当前播放列表的待预取切片：切集后不再排队下载上一集切片抢占带宽
    const next = urls.filter((u) => !this.segmentCache.has(u) && !this.activePrefetch.has(u));
    for (const prev of this.prefetchedQueue) {
      if (!next.includes(prev)) this.pendingHeaders.delete(prev);
    }
    this.prefetchedQueue = next;
    for (const u of next) this.pendingHeaders.set(u, headers);
    this.pumpPrefetch();
  }

  private pumpPrefetch(): void {
    while (this.activePrefetch.size < PREFETCH_CONCURRENCY && this.prefetchedQueue.length) {
      const url = this.prefetchedQueue.shift()!;
      if (this.segmentCache.has(url) || this.activePrefetch.has(url)) continue;
      const headers = this.pendingHeaders.get(url);
      this.pendingHeaders.delete(url);
      this.activePrefetch.add(url);
      void this.fetchSegmentForCache(url, headers).finally(() => {
        this.activePrefetch.delete(url);
        this.pumpPrefetch();
      });
    }
  }

  private async fetchSegmentForCache(url: string, headers?: Record<string, string>): Promise<void> {
    try {
      const target = new URL(url);
      if (this.isLocalLoopback(url)) return;
      const up = await this.openUpstream(target, headers, undefined, 'GET');
      if (up.res.statusCode !== 200) { up.res.resume(); return; }
      const len = Number(up.res.headers['content-length'] || 0);
      if (len > 32 * 1024 * 1024) { up.res.resume(); return; }
      const prefetchCt = String(up.res.headers['content-type'] || '');
      const body = await this.readBody(up.res, 32 * 1024 * 1024);
      if (body.subarray(0, 7).toString('utf8').trimStart().startsWith('#EXTM3U')) return;
      this.putSegmentCache(url, body, prefetchCt || 'video/mp2t');
      this.stats.prefetchedSegments++;
    } catch {
      // 预取失败静默忽略，mpv 真正请求时会走实时转发
    }
  }

  dispose(): void {
    if (this.server) {
      this.server.closeAllConnections?.();
      this.server.close();
      this.server = null;
      this.port = 0;
    }
    this.segmentCache.clear();
    this.cacheBytes = 0;
    this.prefetchedQueue = [];
    this.pendingHeaders.clear();
    this.dnsCache.clear();
    this.bestCache.clear();
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }
}
