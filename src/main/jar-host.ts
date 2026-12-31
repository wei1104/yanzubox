import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import { app } from 'electron';
import { dex2jarDir, javaPath, libJars, spiderHostDir, stdConvertedJar, stdJar, wex4kJar } from './paths';
import { logger } from './logger';

const CLASS_PREFIX = 'com.github.catvod.spider.';

export function classOfApi(api: string): string {
  return CLASS_PREFIX + api.replace(/^csp_/, '');
}

// ---------------------------------------------------------------- compilation

let compilePromise: Promise<string> | null = null;

function listJava(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.java')) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

function ensureHostCompiled(): Promise<string> {
  if (compilePromise) return compilePromise;
  compilePromise = (async () => {
    const hostDir = spiderHostDir();
    const buildDir = path.join(hostDir, 'build');
    const marker = path.join(buildDir, 'SpiderRunner.class');
    const files = [...listJava(path.join(hostDir, 'stubs')), path.join(hostDir, 'SpiderRunner.java')];
    // 用相对路径做哈希：预编译产物随包分发到任意安装目录都能命中缓存（内置精简 JRE 不含 javac）。
    const stamp = createHash('sha256')
      .update(files.map((f) => path.relative(hostDir, f).replace(/\\/g, '/') + ':' + readFileSync(f, 'utf8')).join('\n'))
      .digest('hex');
    const stampFile = path.join(buildDir, '.host-sources-stamp');
    const oldStamp = existsSync(stampFile) ? readFileSync(stampFile, 'utf8').trim() : '';
    if (
      existsSync(marker) &&
      oldStamp === stamp &&
      existsSync(path.join(buildDir, 'com', 'github', 'catvod', 'crawler', 'Spider.class'))
    ) {
      return buildDir;
    }
    const java = javaPath().path;
    const javac = java.replace(/java(\.exe)?$/i, (m) => (m.toLowerCase().startsWith('java.') ? 'javac.exe' : 'javac'));
    if (!files.length) throw new Error('spider-host 资产缺失');
    mkdirSync(buildDir, { recursive: true });
    const cp = libJars().join(path.delimiter);
    logger.info('jar-host', `编译 Android/CatVod 桩：${files.length} 个源文件`);
    const r = spawnSync(
      javac,
      ['-J-Duser.language=en', '-encoding', 'UTF-8', '-nowarn', ...(cp ? ['-cp', cp] : []), '-d', buildDir, ...files],
      {
        encoding: 'utf8',
        timeout: 120_000,
        windowsHide: true,
      },
    );
    if (r.status !== 0) {
      throw new Error(`编译 spider-host 失败：${(r.stderr || r.stdout || '').slice(0, 1200)}`);
    }
    writeFileSync(stampFile, stamp, 'utf8');
    return buildDir;
  })().catch((e) => {
    compilePromise = null;
    throw e;
  });
  return compilePromise;
}

// ---------------------------------------------------------------- dex2jar

function jarCacheDir(): string {
  const dir = path.join(app.getPath('userData'), 'data', 'jar-cache');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function convertDexJar(sourceJar: string, cacheName?: string): string {
  const src = readFileSync(sourceJar);
  const key = cacheName ?? createHash('sha256').update(src).digest('hex').slice(0, 20);
  const out = path.join(jarCacheDir(), `${key}.converted.jar`);
  if (existsSync(out) && statSync(out).size > 1000) return out;
  const toolLib = path.join(dex2jarDir(), 'lib', '*');
  if (!existsSync(dex2jarDir())) throw new Error('缺少 dex2jar 工具');
  const java = javaPath().path;
  logger.info('dex2jar', `转换 ${path.basename(sourceJar)}`);
  const r = spawnSync(
    java,
    ['-Dfile.encoding=UTF-8', '-cp', toolLib, 'com.googlecode.dex2jar.tools.Dex2jarCmd', '-f', '-o', out, sourceJar],
    { encoding: 'utf8', timeout: 180_000, windowsHide: true },
  );
  if (r.status !== 0 || !existsSync(out) || statSync(out).size < 1000) {
    throw new Error(`dex2jar 转换失败：${(r.stderr || r.stdout || '').slice(-600)}`);
  }
  return out;
}

// ---------------------------------------------------------------- host process

interface HostResponse {
  id?: string;
  ok?: boolean;
  data?: string;
}

interface PendingOnHost {
  resolve: (data: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class HostProcess {
  private proc: ChildProcessWithoutNullStreams;
  private pending = new Map<string, PendingOnHost>();
  private seq = 0;
  private stderrTail = '';
  private exited = false;
  private onDead: (host: HostProcess) => void;
  alive = true;

  constructor(classpath: string, convertedJar: string, onDead: (host: HostProcess) => void) {
    this.onDead = onDead;
    const java = javaPath().path;
    const env = { ...process.env, SPIDER_DEBUG: process.env.YANZU_SPIDER_DEBUG ?? '1' };
    // -noverify: dex2jar output sometimes has stale stackmap frames (e.g. Douban's merge.c.c),
    // which makes the strict verifier throw VerifyError. The jars are local converted assets.
    this.proc = spawn(java, ['-noverify', '-Dfile.encoding=UTF-8', '-cp', classpath, 'SpiderRunner', '--serve', convertedJar], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      windowsHide: true,
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => this.handleLine(line));
    const onExit = (reason: string) => {
      if (this.exited) return;
      this.exited = true;
      this.alive = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`${reason}${this.stderrTail ? `：${this.stderrTail.slice(-500)}` : ''}`));
      }
      this.pending.clear();
      this.onDead(this);
    };
    this.proc.on('exit', (code, signal) => onExit(`爬虫宿主退出（code=${code}, signal=${signal}）`));
    this.proc.on('error', (err) => onExit(`爬虫宿主启动失败：${err.message}`));
  }

  private handleLine(line: string): void {
    let res: HostResponse;
    try {
      res = JSON.parse(line) as HostResponse;
    } catch {
      // A spider may print junk to stdout; keep it in stderr tail for diagnostics.
      this.stderrTail = (this.stderrTail + '\n' + line).slice(-4000);
      return;
    }
    const id = String(res.id ?? '');
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (res.ok) p.resolve(String(res.data ?? ''));
    else p.reject(new Error(String(res.data ?? '爬虫调用失败')));
  }

  call(className: string, method: string, args: unknown[], extend: string, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (!this.alive) {
        reject(new Error('爬虫宿主不可用'));
        return;
      }
      const id = String(++this.seq);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`爬虫调用超时（${method}，${Math.round(timeoutMs / 1000)}s）`));
        this.kill();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({
        id,
        className,
        method,
        args,
        extend,
        ...(Object.keys(currentPanCookies).length ? { panCookies: currentPanCookies } : {}),
      });
      try {
        this.proc.stdin.write(payload + '\n');
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`写入爬虫宿主失败：${(e as Error).message}`));
      }
    });
  }

  kill(): void {
    this.alive = false;
    try {
      this.proc.stdin.write('quit\n');
    } catch {
      // ignore
    }
    const proc = this.proc;
    setTimeout(() => {
      try {
        if (proc.exitCode === null) proc.kill();
      } catch {
        // ignore
      }
    }, 150).unref();
  }
}

export class JarHostPool {
  private classpath: string;
  private convertedJar: string;
  private max: number;
  private idle: HostProcess[] = [];
  private live = new Set<HostProcess>();
  private waiters: Array<{ resolve: (host: HostProcess) => void; reject: (e: Error) => void }> = [];

  constructor(convertedJar: string, max = 3) {
    this.convertedJar = convertedJar;
    this.max = max;
    const buildDir = path.join(spiderHostDir(), 'build');
    this.classpath = [buildDir, ...libJars(), convertedJar].join(path.delimiter);
  }

  private spawnHost(): HostProcess {
    const host = new HostProcess(this.classpath, this.convertedJar, (dead) => {
      this.live.delete(host);
      this.idle = this.idle.filter((h) => h !== host);
      this.pump();
    });
    this.live.add(host);
    return host;
  }

  /** 提前启动一个空闲 JVM，把冷启动开销藏到用户浏览/搜索期间；实际调用前不加载爬虫类。 */
  warmup(): void {
    if (this.idle.length > 0 || this.live.size >= this.max) return;
    this.idle.push(this.spawnHost());
  }

  private pump(): void {
    while (this.waiters.length > 0) {
      const idle = this.idle.pop();
      if (idle) {
        const waiter = this.waiters.shift()!;
        waiter.resolve(idle);
        continue;
      }
      if (this.live.size < this.max) {
        const host = this.spawnHost();
        const waiter = this.waiters.shift()!;
        waiter.resolve(host);
        continue;
      }
      break;
    }
  }

  private acquire(timeoutMs: number): Promise<HostProcess> {
    const idle = this.idle.pop();
    if (idle) return Promise.resolve(idle);
    if (this.live.size < this.max) return Promise.resolve(this.spawnHost());
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (host: HostProcess) => {
          clearTimeout(timer);
          resolve(host);
        },
        reject,
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error('爬虫宿主繁忙，请稍后重试'));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  private release(host: HostProcess, healthy: boolean): void {
    if (healthy && host.alive) {
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter.resolve(host);
      } else {
        this.idle.push(host);
      }
    } else {
      host.kill();
      this.live.delete(host);
      this.pump();
    }
  }

  async call(api: string, method: string, args: unknown[], extend: string, timeoutMs: number): Promise<string> {
    const host = await this.acquire(timeoutMs);
    let healthy = true;
    try {
      return await host.call(classOfApi(api), method, args, extend, timeoutMs);
    } catch (e) {
      // Protocol level failure (timeout / crash) poisons the process; a spider exception does not.
      if (/超时|退出|启动失败|不可用/.test((e as Error).message)) healthy = false;
      throw e;
    } finally {
      this.release(host, healthy);
    }
  }

  dispose(): void {
    for (const h of this.live) h.kill();
    this.live.clear();
    this.idle = [];
    for (const w of this.waiters) w.reject(new Error('应用正在退出'));
    this.waiters = [];
  }
}

// ---------------------------------------------------------------- pan cookies & singleton

/** 网盘 Cookie（quark / uc / baidu），由 SpiderRunner 写入爬虫读取的 TVBox/*.txt 文件。 */
let currentPanCookies: Record<string, string> = {};

export function setPanCookies(cookies: Record<string, string>): void {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(cookies ?? {})) {
    const val = String(v ?? '').trim();
    if (val) clean[k] = val;
  }
  const changed = JSON.stringify(clean) !== JSON.stringify(currentPanCookies);
  currentPanCookies = clean;
  if (changed) disposeJarHosts();
}

let stdPool: JarHostPool | null = null;
let wex4kPool: JarHostPool | null = null;
const customPools = new Map<string, JarHostPool>();
/** 用户点击详情/起播专用的短任务池：与静默聚合搜索隔离，避免被搜索任务占满后排队十几秒。 */
const interactivePools = new Map<string, JarHostPool>();

function getInteractivePool(converted: string): JarHostPool {
  let pool = interactivePools.get(converted);
  if (!pool) {
    pool = new JarHostPool(converted, 1);
    interactivePools.set(converted, pool);
  }
  return pool;
}

export function getStdInteractivePool(): JarHostPool {
  const converted = existsSync(stdConvertedJar()) ? stdConvertedJar() : convertDexJar(stdJar(), 'std-spider');
  return getInteractivePool(converted);
}

export function getWex4kInteractivePool(): JarHostPool {
  const jar = wex4kJar();
  if (!existsSync(jar)) throw new Error('缺少内置 4K 爬虫包 wex4k-spider.jar');
  return getInteractivePool(jar);
}

export function getCustomInteractivePool(sourceJar: string): JarHostPool {
  const key = createHash('sha256').update(readFileSync(sourceJar)).digest('hex').slice(0, 16);
  return getInteractivePool(convertDexJar(sourceJar, key));
}

export function getStdPool(): JarHostPool {
  if (!stdPool) {
    const converted = existsSync(stdConvertedJar()) ? stdConvertedJar() : convertDexJar(stdJar(), 'std-spider');
    // 2 个搜索宿主 + 1 个交互宿主（详情/起播），保持总宿主数不变，避免搜索占满后详情排队。
    stdPool = new JarHostPool(converted, 2);
  }
  return stdPool;
}

/**
 * 解包后的 wexguard 4K 爬虫专用池：直接加载已是 JVM class 的预转换 JAR（不走 dex2jar、不拉远端加固包）。
 * 多进程常驻：playerContent 在某一 JVM 内启动的 /chunk 分块服务端口只存在于该进程内，mpv 直连对应端口即可。
 */
export function getWex4kPool(): JarHostPool {
  if (!wex4kPool) {
    const jar = wex4kJar();
    if (!existsSync(jar)) throw new Error('缺少内置 4K 爬虫包 wex4k-spider.jar');
    wex4kPool = new JarHostPool(jar, 2);
  }
  return wex4kPool;
}

export function getCustomPool(sourceJar: string): JarHostPool {
  const key = createHash('sha256').update(readFileSync(sourceJar)).digest('hex').slice(0, 16);
  let pool = customPools.get(key);
  if (!pool) {
    pool = new JarHostPool(convertDexJar(sourceJar, key), 1);
    customPools.set(key, pool);
  }
  return pool;
}

// 网盘本地代理流播放专用池：与浏览/搜索隔离，避免 mpv 并发拉分片占满浏览宿主
const proxyPools = new Map<string, JarHostPool>();

export function getStdProxyPool(): JarHostPool {
  const converted = existsSync(stdConvertedJar()) ? stdConvertedJar() : convertDexJar(stdJar(), 'std-spider');
  return getPoolByConverted(converted, 4);
}

export function getCustomProxyPool(sourceJar: string): JarHostPool {
  const key = createHash('sha256').update(readFileSync(sourceJar)).digest('hex').slice(0, 16);
  return getPoolByConverted(convertDexJar(sourceJar, key), 3);
}

function getPoolByConverted(converted: string, max: number): JarHostPool {
  let pool = proxyPools.get(converted);
  if (!pool) {
    pool = new JarHostPool(converted, max);
    proxyPools.set(converted, pool);
  }
  return pool;
}

export function disposeJarHosts(): void {
  stdPool?.dispose();
  stdPool = null;
  wex4kPool?.dispose();
  wex4kPool = null;
  for (const p of customPools.values()) p.dispose();
  customPools.clear();
  for (const p of proxyPools.values()) p.dispose();
  proxyPools.clear();
  for (const p of interactivePools.values()) p.dispose();
  interactivePools.clear();
}
