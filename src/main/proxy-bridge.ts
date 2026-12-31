import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';

export interface ProxyBridgeResult {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export type ProxyBridgeHandler = (
  siteKey: string,
  params: Record<string, string>,
  range?: string,
) => Promise<ProxyBridgeResult>;

/**
 * PC 侧本地 HTTP 代理桥：
 * 安卓 TVBox 里网盘/部分爬虫会返回 `http://127.0.0.1:-1/proxy?do=xxx&...`（端口 -1 表示由 App 内置 WebServer 处理）。
 * PC 端用随机空闲端口启动 127.0.0.1 服务，把 URL 改写到这里，再把请求转发给对应 JAR 爬虫的 `proxy(HashMap)` 方法。
 */
export class LocalProxyBridge {
  private server: http.Server | null = null;
  private port = 0;
  private readonly token = randomBytes(16).toString('hex');
  private readonly handler: ProxyBridgeHandler;

  constructor(handler: ProxyBridgeHandler) {
    this.handler = handler;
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
  }

  rewrite(siteKey: string, rawUrl: string): string {
    if (!this.port) throw new Error('本地代理桥尚未启动');
    const idx = rawUrl.indexOf('?');
    const query = idx >= 0 ? rawUrl.slice(idx + 1) : '';
    const sep = query ? '&' : '';
    return `http://127.0.0.1:${this.port}/proxy?${query}${sep}__site=${encodeURIComponent(siteKey)}&__token=${this.token}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.searchParams.get('__token') !== this.token) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      const params: Record<string, string> = {};
      for (const [k, v] of u.searchParams.entries()) {
        if (k.startsWith('__')) continue;
        params[k] = v;
      }
      const siteKey = u.searchParams.get('__site') || '';
      if (!siteKey) {
        res.writeHead(400);
        res.end('missing __site');
        return;
      }
      const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const out = await this.handler(siteKey, params, range);

      const headers: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(out.headers || {})) {
        const lk = k.toLowerCase();
        // body 已是解码后的字节数组：去掉会影响 Node 写入的逐跳头与长度头
        if (
          lk === 'content-length' ||
          lk === 'transfer-encoding' ||
          lk === 'connection' ||
          lk === 'keep-alive' ||
          lk === 'content-encoding'
        ) {
          continue;
        }
        headers[k] = v;
      }
      const status = Number(out.status) || 200;
      const safeStatus = status >= 100 && status <= 599 ? status : 200;
      headers['Content-Length'] = out.body.length;
      res.writeHead(safeStatus, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(out.body);
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end(`proxy bridge error: ${(e as Error).message}`);
    }
  }

  dispose(): void {
    if (this.server) {
      this.server.closeAllConnections?.();
      this.server.close();
      this.server = null;
      this.port = 0;
    }
  }
}
