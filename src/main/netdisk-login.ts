import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, randomUUID, publicEncrypt, constants as CRYPTO_C } from 'node:crypto';
import QRCode from 'qrcode';
import type { PanQrProvider } from '../shared/types';
import { PAN_PROVIDERS } from '../shared/pan';

export type { PanQrProvider } from '../shared/types';
export type QrLoginStatus = 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';

/** 扫码成功后需要在主进程落盘的凭据（通过 IPC 返回渲染层前必须剥离）。 */
export interface PanCredentialBlob {
  label: string;
  /** 若有对应 Settings Cookie 字段则写入 settings，并由 SpiderRunner panCookies 自动铺文件。 */
  settingsKey?: 'quarkCookie' | 'ucCookie' | 'baiduCookie' | 'pan115Cookie' | 'mcloudToken';
  cookieString?: string;
  /** 直接写入爬虫读取目录 <tmpdir>/tvbox-ext/TVBox/<filename> 的精确文件内容。 */
  files: Record<string, string>;
  preview?: string;
}

export interface QrStartResult {
  sessionId: string;
  provider: PanQrProvider;
  qrDataUrl: string;
  tip: string;
  expiresInSec: number;
}

export interface QrPollResult {
  status: QrLoginStatus;
  message: string;
  provider?: PanQrProvider;
  accountName?: string;
  cookiePreview?: string;
  _credential?: PanCredentialBlob;
}

export const PAN_PROVIDER_LIST = PAN_PROVIDERS;

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const UC_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch';
const QUARK_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 QuarkPC/6.0.8.649';
const XL_UA =
  'ANDROID-com.xunlei.downloadprovider/25.0.6.30 netWorkType/WIFI appid/40 deviceName/Android_Android deviceModel/Android OSVersion/10 protocolVersion/301 platformVersion/10 sdkVersion/513006 Oauth2Client/0.9 (Linux 4_14_186-g844fd19c60e0) (JAVA 0)';

export function isPanQrProvider(v: unknown): v is PanQrProvider {
  return PAN_PROVIDER_LIST.some((p) => p.id === v);
}

// ---------------------------------------------------------------- CookieJar & HTTP

export class CookieJar {
  private map = new Map<string, string>();

  absorbSetCookies(list: string[]): void {
    for (const raw of list) {
      if (!raw) continue;
      const firstPair = raw.split(';')[0];
      const eq = firstPair.indexOf('=');
      if (eq <= 0) continue;
      const name = firstPair.slice(0, eq).trim();
      let value = firstPair.slice(eq + 1).trim();
      if (!name) continue;
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
      this.map.set(name, value);
    }
  }

  /** 将 Set-Cookie 列表转成 `k=v; k2=v2;` 形式（与爬虫工具类 C0485b.o 一致）。 */
  static pairsFromSetCookies(list: string[]): string {
    const out: string[] = [];
    for (const raw of list) {
      const p = raw.split(';')[0]?.trim();
      if (p && p.includes('=')) out.push(p);
    }
    return out.join('; ');
  }

  header(): string {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  get(name: string): string {
    return this.map.get(name) ?? '';
  }

  keys(): string[] {
    return [...this.map.keys()];
  }
}

export function buildBaiduCookieHeader(jar: CookieJar): string {
  const bduss = jar.get('BDUSS');
  if (!bduss) throw new Error(`未获取到 BDUSS Cookie（返回键：${jar.keys().join(', ') || '无'}）`);
  const pairs = [`BDUSS=${bduss}`];
  if (jar.get('STOKEN')) pairs.push(`STOKEN=${jar.get('STOKEN')}`);
  if (jar.get('BDUSS_BFESS')) pairs.push(`BDUSS_BFESS=${jar.get('BDUSS_BFESS')}`);
  return pairs.join('; ');
}

export function buildQuarkCookieHeader(jar: CookieJar): string {
  const out: string[] = [];
  for (const k of jar.keys()) {
    const v = jar.get(k);
    if (v) out.push(`${k}=${v}`);
  }
  if (!jar.get('__pus') && !jar.get('kps')) {
    throw new Error(`夸克登录 Cookie 缺少会话标记 __pus（已获取键：${jar.keys().join(', ') || '无'}）`);
  }
  return out.join('; ');
}

export function parseJsonp(text: string): Record<string, unknown> {
  const s = String(text ?? '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const slice = s.slice(start, end + 1);
    try {
      return JSON.parse(slice) as Record<string, unknown>;
    } catch {
      const cleaned = slice.replace(/\\&/g, '&').replace(/\\"/g, '"');
      return JSON.parse(cleaned) as Record<string, unknown>;
    }
  }
  return JSON.parse(s) as Record<string, unknown>;
}

export function parseChannelV(input: unknown): Record<string, unknown> {
  if (!input) return {};
  if (typeof input === 'object') return input as Record<string, unknown>;
  try {
    return JSON.parse(String(input)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

interface JarResponse {
  status: number;
  url: string;
  location: string | null;
  contentType: string;
  setCookies: string[];
  buf: Buffer;
  text(): string;
}

/** 手动跟随重定向并逐跳收集 Set-Cookie；maxRedirects=0 时返回 3xx 原响应不跟随。 */
async function fetchJar(
  jar: CookieJar,
  rawUrl: string,
  opts: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxRedirects?: number;
  } = {},
): Promise<JarResponse> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxRedirects = opts.maxRedirects ?? 6;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let current = rawUrl;
    let method = opts.method ?? 'GET';
    let body: string | undefined = opts.body;
    for (let hop = 0; ; hop++) {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      if (!headers.Cookie && jar.header()) headers.Cookie = jar.header();
      const res = await fetch(current, { method, headers, body, redirect: 'manual', signal: ctl.signal });
      const setCookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie')!]
            : [];
      jar.absorbSetCookies(setCookies);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc && hop < maxRedirects) {
        current = new URL(loc.replace(/&amp;/g, '&'), current).href;
        if (method === 'POST' && (res.status === 301 || res.status === 302 || res.status === 303)) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      return {
        status: res.status,
        url: current,
        location: loc,
        contentType: res.headers.get('content-type') || '',
        setCookies,
        buf,
        text: () => buf.toString('utf8'),
      };
    }
  } finally {
    clearTimeout(timer);
  }
}

function md5Hex(s: string): string {
  return createHash('md5').update(s, 'utf8').digest('hex');
}

function maskCookiePreview(text: string): string {
  if (!text) return '';
  return text.length > 28 ? `${text.slice(0, 18)}…（共 ${text.length} 字符）` : `${text.slice(0, 10)}…`;
}

function maskPhone(s: string): string {
  return /^1\d{10}$/.test(s) ? `${s.slice(0, 3)}****${s.slice(7)}` : s;
}

// ---------------------------------------------------------------- 纯逻辑（可单测）

export function format115Cookie(input: unknown): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  return Object.entries(input as Record<string, unknown>)
    .filter(([, v]) => v != null && String(v) !== '')
    .map(([k, v]) => `${k}=${String(v)}`)
    .join('; ');
}

export function mapTianyiStatus(j: Record<string, unknown>): { kind: QrLoginStatus; redirectUrl?: string; message: string } {
  const st = Number(j.status);
  const res = Number(j.result);
  if (st === 0 && typeof j.redirectUrl === 'string' && j.redirectUrl.length > 0) {
    return { kind: 'confirmed', redirectUrl: j.redirectUrl, message: '登录成功' };
  }
  if (st === -11001 || res === -20099) return { kind: 'expired', message: '二维码已失效' };
  if (st === -11002) return { kind: 'scanned', message: '已扫码，请在手机上确认登录' };
  return { kind: 'waiting', message: '请使用天翼云盘 App 扫码并在手机上确认登录' };
}

export function shuffleXunleiDeviceId(): string {
  const arr = 'a0A0b1B2c1C3d2D1e3E2f4F3g5G7h4H6i5Ij4J9k5K6l6Lm7M7n8N8o9Op0PqQrRsStTuUv9VwWxXy8YzZ'.split('');
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr.join('').toLowerCase();
}

// ---------------------------------------------------------------- 移动云盘 139 协议编解码与签名

const M139_BODY_KEY = Buffer.from('UqEZkrjCKfa02pP6jntzFmkzOz86zHUC', 'utf8');
const M139_DATA_KEY = Buffer.from('qPqDw263XgFgL3u8', 'utf8');

export function m139Encode(payload: string): string {
  const iv = randomBytes(16);
  const c = createCipheriv('aes-256-cbc', M139_BODY_KEY, iv);
  const enc = Buffer.concat([c.update(payload, 'utf8'), c.final()]);
  return Buffer.concat([iv, enc]).toString('base64');
}

export function m139Decode(text: string, login: boolean): Record<string, unknown> {
  let res: Record<string, unknown>;
  if (text.trimStart().startsWith('{')) {
    res = JSON.parse(text) as Record<string, unknown>;
  } else {
    const raw = Buffer.from(text.trim(), 'base64');
    const d = createDecipheriv('aes-256-cbc', M139_BODY_KEY, raw.subarray(0, 16));
    res = JSON.parse(Buffer.concat([d.update(raw.subarray(16)), d.final()]).toString('utf8')) as Record<string, unknown>;
  }
  if (login && typeof res.data === 'string' && res.data.length > 0) {
    const d2 = createDecipheriv('aes-128-ecb', M139_DATA_KEY, null);
    res.data = JSON.parse(Buffer.concat([d2.update(Buffer.from(res.data, 'hex')), d2.final()]).toString('utf8'));
  }
  return res;
}

function uriEncodeComp(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
}

export function m139Sign(body: string, ts: string, nonce: string): string {
  const sorted = [...uriEncodeComp(body)].sort().join('');
  const b64 = Buffer.from(sorted, 'utf8').toString('base64');
  return md5Hex(md5Hex(b64) + md5Hex(`${ts}:${nonce}`)).toUpperCase();
}

export function m139Unwrap(json: Record<string, unknown>): { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string } {
  let success = json.success === true;
  const dataObj = (json.data && typeof json.data === 'object' ? json.data : {}) as Record<string, unknown>;
  const resObj = (dataObj.result && typeof dataObj.result === 'object' ? dataObj.result : {}) as Record<string, unknown>;
  const checks: Array<[unknown, string]> = [
    [json.statusCode, '200'],
    [json.mcsCode, '0'],
    [resObj.resultCode, '0'],
    [json.code, '0'],
    [json.resultCode, '0'],
  ];
  for (const [field, expected] of checks) {
    if (field === null || field === undefined) continue;
    const code = typeof field === 'number' || typeof field === 'string' ? String(field) : '__bad__';
    if (code !== expected && !(expected === '0' && code === '0000')) {
      return { ok: false, code: code === '__bad__' ? '' : code, message: String(json.message ?? json.msg ?? '登录响应异常') };
    }
    success = true;
  }
  if (!success || json.success === false) {
    return { ok: false, code: String(json.code ?? ''), message: String(json.message ?? '登录请求未成功') };
  }
  return { ok: true, data: (json.data ?? {}) as Record<string, unknown> };
}

async function m139Post(s: PanSession, path: string, bodyObj: Record<string, unknown>): Promise<Record<string, unknown>> {
  const mc = s.mcloud!;
  const isKey = path === '/orchestration/auth-rebuild/key/v1.0/getRsaPublicKey';
  const bodyStr = JSON.stringify(bodyObj);
  const now = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  const ts = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
  const nonce = randomBytes(8).toString('hex');
  const info = `||9|7.18.3|chrome|120.0.0.0|${mc.device}||windows 10||zh-CN|||`;
  const headers: Record<string, string> = {
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/json;charset=UTF-8',
    'mcloud-channel': '1000101',
    'mcloud-client': '10701',
    'mcloud-version': '7.18.3',
    origin: 'https://yun.139.com',
    referer: 'https://yun.139.com/w/',
    'x-deviceinfo': info,
    'x-huawei-channelsrc': '10000034',
    'x-inner-ntwk': '2',
    'x-m4c-caller': 'PC',
    'x-m4c-src': '10002',
    'inner-hcy-router-https': '1',
    caller: 'web',
    'cms-device': 'default',
    'mcloud-route': '001',
    'x-yun-api-version': 'v1',
    'x-yun-app-channel': '10000034',
    'x-yun-channel-source': '10000034',
    'x-yun-client-info': `${info}dW5kZWZpbmVk||`,
    'x-yun-module-type': '100',
    'x-yun-svc-type': '1',
    'x-svctype': '1',
    'mcloud-sign': `${ts},${nonce},${m139Sign(bodyStr, ts, nonce)}`,
    'mcloud-skey': mc.wrappedKey,
    'User-Agent': CHROME_UA,
  };
  if (!isKey) headers['hcy-cool-flag'] = '1';
  const origin = isKey ? 'https://yun.139.com' : 'https://user-njs.yun.139.com';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const res = await fetch(origin + path, { method: 'POST', headers, body: isKey ? bodyStr : m139Encode(bodyStr), signal: ctl.signal });
    const text = await res.text();
    return m139Decode(text, path === '/user/thirdlogin');
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- 会话结构

interface TianyiState {
  lt: string;
  paramId: string;
  uuid: string;
  encryuuid: string;
  reqId: string;
}

interface McloudState {
  device: string;
  wrappedKey: string;
  session: string;
}

interface PanSession {
  id: string;
  provider: PanQrProvider;
  createdAt: number;
  ttlMs: number;
  jar: CookieJar;
  token?: string; // CAS token / 115 uid / 123 无额外
  uidTime?: string | number;
  uidSign?: string;
  deviceCode?: string;
  sign?: string;
  gid?: string;
  tianyi?: TianyiState;
  mcloud?: McloudState;
  result?: QrPollResult;
}

const sessions = new Map<string, PanSession>();

function gcSessions(): void {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.createdAt > 20 * 60_000) sessions.delete(id);
  }
}

export function cancelQrSession(sessionId: string): void {
  sessions.delete(sessionId);
}

function makeQrResult(s: PanSession, data: Omit<QrPollResult, 'provider'>): QrPollResult {
  return { ...data, provider: s.provider };
}

// ---------------------------------------------------------------- 夸克 quark

async function startQuark(s: PanSession): Promise<QrStartResult> {
  const u = 'https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2&request_id=' + randomUUID();
  const res = await fetchJar(s.jar, u, { headers: { 'User-Agent': CHROME_UA, Origin: 'https://pan.quark.cn', Referer: 'https://pan.quark.cn/' }, timeoutMs: 15_000 });
  const data = JSON.parse(res.text()) as { status?: number; data?: { members?: { token?: string } } };
  const token = data.data?.members?.token;
  if (data.status !== 2000000 || !token) throw new Error(`获取夸克二维码失败（status=${data.status}）`);
  s.token = token;
  const qrText =
    'https://su.quark.cn/4_eMHBJ?' +
    new URLSearchParams({
      token,
      client_id: '532',
      ssb: 'weblogin',
      uc_param_str: '',
      uc_biz_str: 'S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0',
    }).toString();
  const qrDataUrl = await QRCode.toDataURL(qrText, { margin: 1, width: 320, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「夸克」App → 右上角扫一扫', expiresInSec: s.ttlMs / 1000 };
}

async function pollQuark(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const url =
    'https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?' +
    new URLSearchParams({ client_id: '532', v: '1.2', token: s.token!, request_id: randomUUID() }).toString();
  const res = await fetchJar(s.jar, url, { headers: { 'User-Agent': CHROME_UA, Origin: 'https://pan.quark.cn', Referer: 'https://pan.quark.cn/' }, timeoutMs: 15_000 });
  const data = JSON.parse(res.text()) as { status?: number; message?: string; data?: { members?: { service_ticket?: string } } };
  const st = Number(data.status);
  if (st === 50004001) return { status: 'waiting', message: '请使用夸克 App 扫码，并在手机上确认登录' };
  if (st === 50004002) return { status: 'expired', message: '二维码已过期' };
  if (st === 2000000 && data.data?.members?.service_ticket) {
    const stTicket = data.data.members.service_ticket;
    const infoRes = await fetchJar(s.jar, `https://pan.quark.cn/account/info?st=${encodeURIComponent(stTicket)}`, {
      headers: { 'User-Agent': CHROME_UA, Referer: 'https://pan.quark.cn/' },
      timeoutMs: 15_000,
    });
    const info = JSON.parse(infoRes.text()) as { success?: boolean; data?: { nickname?: string } };
    if (!info.success) return { status: 'error', message: '夸克登录票据已失效，请刷新二维码重试' };
    await fetchJar(s.jar, 'https://drive-pc.quark.cn/1/clouddrive/config?pr=ucpro&fr=pc', {
      headers: { 'User-Agent': QUARK_PC_UA, Referer: 'https://pan.quark.cn/' },
      timeoutMs: 15_000,
    });
    const cookie = s.jar.header();
    if (!s.jar.get('__pus') && !s.jar.get('kps')) return { status: 'error', message: '夸克 Cookie 缺少 __pus 会话标记' };
    return makeQrResult(s, {
      status: 'confirmed',
      message: '夸克网盘扫码登录成功，Cookie 已自动保存',
      accountName: info.data?.nickname,
      cookiePreview: maskCookiePreview(cookie),
      _credential: { label: '夸克网盘', settingsKey: 'quarkCookie', cookieString: cookie, files: {} },
    }) as Omit<QrPollResult, 'provider'>;
  }
  return { status: 'waiting', message: data.message || '等待扫码…' };
}

// ---------------------------------------------------------------- UC uc

async function startUc(s: PanSession): Promise<QrStartResult> {
  const u =
    'https://api.open.uc.cn/cas/ajax/getTokenForQrcodeLogin?pr=UCBrowser&fr=pc&sys=win32&client_id=529&v=1.2&request_id=' +
    String(Date.now());
  const res = await fetchJar(s.jar, u, { headers: { 'User-Agent': UC_PC_UA, Accept: 'application/json' }, timeoutMs: 15_000 });
  const data = JSON.parse(res.text()) as { status?: number; data?: { members?: { token?: string } } };
  const token = data.data?.members?.token;
  if (data.status !== 2000000 || !token) throw new Error(`获取 UC 二维码失败（status=${data.status}）`);
  s.token = token;
  const qrText = `https://su.uc.cn/4_fzMj2?uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt&token=${encodeURIComponent(token)}&client_id=529&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix`;
  const qrDataUrl = await QRCode.toDataURL(qrText, { margin: 1, width: 320, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「UC浏览器」App → 扫一扫', expiresInSec: s.ttlMs / 1000 };
}

async function pollUc(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const ts = String(Date.now());
  const form = new URLSearchParams({ client_id: '381', v: '1.2', request_id: ts, token: s.token! });
  const res = await fetchJar(s.jar, `https://api.open.uc.cn/cas/ajax/getServiceTicketByQrcodeToken?__dt=18884&__t=${ts}`, {
    method: 'POST',
    headers: { 'User-Agent': UA_UC_POLL, Referer: 'https://broccoli.uc.cn/', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    timeoutMs: 15_000,
  });
  const data = JSON.parse(res.text()) as { status?: number; message?: string; data?: { members?: { service_ticket?: string } } };
  const st = Number(data.status);
  if (st === 50004001) return { status: 'waiting', message: '请使用 UC 浏览器 App 扫码，并在手机上确认登录' };
  if (st === 50004002) return { status: 'expired', message: '二维码已过期' };
  const ticket = data.data?.members?.service_ticket;
  if ((data.message === 'ok' || st === 2000000) && ticket) {
    const infoRes = await fetchJar(s.jar, `https://drive.uc.cn/account/info?st=${encodeURIComponent(ticket)}`, {
      headers: { 'User-Agent': UA_UC_POLL, Referer: 'https://broccoli.uc.cn/' },
      timeoutMs: 15_000,
    });
    const pus = s.jar.get('__pus');
    const puus = s.jar.get('__puus');
    const cookie = [pus ? `__pus=${pus}` : '', puus ? `__puus=${puus}` : ''].filter(Boolean).join('; ');
    if (!cookie || !pus) {
      void infoRes;
      return { status: 'error', message: 'UC 登录未返回 __pus Cookie，请重试扫码' };
    }
    return makeQrResult(s, {
      status: 'confirmed',
      message: 'UC 网盘扫码登录成功，Cookie 已自动保存',
      cookiePreview: maskCookiePreview(cookie),
      _credential: { label: 'UC网盘', settingsKey: 'ucCookie', cookieString: cookie, files: {} },
    }) as Omit<QrPollResult, 'provider'>;
  }
  return { status: 'waiting', message: data.message || '等待扫码…' };
}
const UA_UC_POLL = CHROME_UA;

// ---------------------------------------------------------------- 百度 baidu

async function startBaidu(s: PanSession): Promise<QrStartResult> {
  await fetchJar(s.jar, 'https://passport.baidu.com/', { headers: { 'User-Agent': CHROME_UA }, timeoutMs: 15_000 }).catch(() => undefined);
  const gid = randomUUID().toUpperCase();
  const tt = Date.now();
  const qUrl =
    'https://passport.baidu.com/v2/api/getqrcode?' +
    new URLSearchParams({ lp: 'pc', qrloginfrom: 'pc', gid, apiver: 'v3', tt: String(tt), tpl: 'netdisk', callback: `tangram_guid_${tt}` }).toString();
  const qRes = await fetchJar(s.jar, qUrl, { headers: { 'User-Agent': CHROME_UA, Referer: 'https://www.baidu.com/' }, timeoutMs: 15_000 });
  const qData = parseJsonp(qRes.text()) as { sign?: string; imgurl?: string; errmsg?: string };
  if (!qData.sign) throw new Error(`获取百度网盘二维码失败：${qData.errmsg || qRes.text().slice(0, 100)}`);
  s.sign = qData.sign;
  s.gid = gid;
  const rawImg = String(qData.imgurl || '').replace(/\\/g, '');
  const imgUrl = /^https?:\/\//i.test(rawImg) ? rawImg : `https://${rawImg}`;
  const imgRes = await fetchJar(s.jar, imgUrl, { headers: { 'User-Agent': CHROME_UA, Referer: 'https://passport.baidu.com/' }, timeoutMs: 15_000 });
  if (imgRes.status !== 200 || imgRes.buf.length < 100) throw new Error(`下载百度二维码图片失败（HTTP ${imgRes.status}）`);
  const mime = imgRes.contentType.includes('jpeg') || imgRes.contentType.includes('jpg') ? 'image/jpeg' : 'image/png';
  const qrDataUrl = `data:${mime};base64,${imgRes.buf.toString('base64')}`;
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「百度网盘」App → 右上角扫一扫', expiresInSec: s.ttlMs / 1000 };
}

async function pollBaidu(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const tt = Date.now();
  const u = new URL('https://passport.baidu.com/channel/unicast');
  const params: Record<string, string> = {
    channel_id: s.sign!,
    tpl: 'netdisk',
    gid: s.gid!,
    callback: `tangram_guid_${tt}`,
    apiver: 'v3',
    tt: String(tt),
    _: String(tt + 2),
  };
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = await fetchJar(s.jar, u.toString(), { headers: { 'User-Agent': CHROME_UA, Referer: 'https://passport.baidu.com/' }, timeoutMs: 32_000 });
  const j = parseJsonp(res.text());
  if (Number(j.errno) !== 0) return { status: 'waiting', message: '请使用百度网盘 App 扫码登录' };
  const cv = parseChannelV(j.channel_v);
  if (Number(cv.status) !== 0) return { status: 'scanned', message: '已扫码，请在手机上点击「确认登录」' };
  const vParam = String(cv.v ?? '').trim();
  if (!vParam) return { status: 'error', message: '百度登录响应缺少票据参数 v' };

  const now = Date.now();
  const url = new URL('https://passport.baidu.com/v3/login/main/qrbdusslogin');
  const lp: Record<string, string> = {
    v: String(now), bduss: vParam, u: 'https://pan.baidu.com/disk/home', loginVersion: 'v4', qrcode: '1',
    tpl: 'netdisk', apiver: 'v3', tt: String(now), traceid: '', time: String(Math.floor(now / 1000)), alg: 'v3',
    callback: `tangram_guid_${now}`,
  };
  for (const [k, v] of Object.entries(lp)) url.searchParams.set(k, v);
  const ex = await fetchJar(s.jar, url.toString(), { headers: { 'User-Agent': CHROME_UA, Referer: 'https://passport.baidu.com/' }, timeoutMs: 20_000, maxRedirects: 8 });
  let bduss = s.jar.get('BDUSS');
  if (!bduss) {
    const m = /BDUSS=([A-Za-z0-9%_.~-]+)/.exec(ex.text());
    if (m) bduss = m[1];
  }
  if (!bduss) return { status: 'error', message: `未获取到百度 BDUSS Cookie（键：${s.jar.keys().join(', ') || '无'}）` };
  const pairs = [`BDUSS=${bduss}`];
  if (s.jar.get('STOKEN')) pairs.push(`STOKEN=${s.jar.get('STOKEN')}`);
  if (s.jar.get('BDUSS_BFESS')) pairs.push(`BDUSS_BFESS=${s.jar.get('BDUSS_BFESS')}`);
  const cookie = pairs.join('; ');
  return makeQrResult(s, {
    status: 'confirmed',
    message: '百度网盘扫码登录成功，Cookie 已自动保存',
    cookiePreview: maskCookiePreview(cookie),
    _credential: { label: '百度网盘', settingsKey: 'baiduCookie', cookieString: cookie, files: {} },
  }) as Omit<QrPollResult, 'provider'>;
}

// ---------------------------------------------------------------- 天翼云盘 tianyi

async function startTianyi(s: PanSession): Promise<QrStartResult> {
  const loginApi =
    'https://cloud.189.cn/api/portal/loginUrl.action?redirectURL=https%3A%2F%2Fcloud.189.cn%2Fweb%2Fredirect.html&defaultSaveName=3&defaultSaveNameCheck=uncheck&browserId=be49bf790869632e336aac2d9c7877b8';
  const r1 = await fetchJar(s.jar, loginApi, { headers: { 'user-agent': CHROME_UA, referer: 'https://cloud.189.cn/web/login.html' }, timeoutMs: 15_000, maxRedirects: 8 });
  const src = r1.url.includes('lt=') ? r1.url : r1.text();
  const getParam = (str: string, k: string): string => {
    const m = new RegExp('[?&]' + k + '=([^&]+)').exec(str) || new RegExp(k + '=["\']([^"\']+)["\']').exec(str);
    return m ? decodeURIComponent(m[1]) : '';
  };
  const lt = getParam(src, 'lt');
  const reqId0 = getParam(src, 'reqId');
  if (!lt || !reqId0) throw new Error('天翼登录跳转页未包含 lt/reqId 参数');
  const referer = src.startsWith('http') ? src : r1.url;
  const h = { 'user-agent': CHROME_UA, referer, 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' };
  const acRes = await fetchJar(s.jar, 'https://open.e.189.cn/api/logbox/oauth2/appConf.do', {
    method: 'POST',
    headers: { ...h, lt, reqId: reqId0 },
    body: 'appKey=cloud&version=2.0',
    timeoutMs: 15_000,
  });
  const acText = acRes.text();
  let reqId2 = (acText.match(/"reqId":"(.+?)"/) || [])[1] || reqId0;
  const paramId = (acText.match(/"paramId":"(.+?)"/) || [])[1] || '';
  try {
    const acj = JSON.parse(acText) as { data?: { reqId?: string; paramId?: string } };
    if (acj.data?.reqId) reqId2 = acj.data.reqId;
  } catch {
    // regex 已兜底
  }
  const guRes = await fetchJar(s.jar, 'https://open.e.189.cn/api/logbox/oauth2/getUUID.do', {
    method: 'POST',
    headers: { ...h, lt, reqId: reqId2 },
    body: 'appId=cloud',
    timeoutMs: 15_000,
  });
  const gj = JSON.parse(guRes.text()) as { result?: number; uuid?: string; encryuuid?: string; encodeuuid?: string };
  if (gj.result !== 0 || !gj.uuid || !gj.encryuuid || !gj.encodeuuid) throw new Error('天翼 getUUID 未返回有效二维码参数');

  let qrDataUrl = '';
  try {
    const imgUrl =
      'https://open.e.189.cn/api/logbox/oauth2/image.do?uuid=' +
      encodeURIComponent(gj.encodeuuid) +
      '&REQID=' +
      encodeURIComponent(reqId0);
    const img = await fetchJar(s.jar, imgUrl, { headers: { 'user-agent': CHROME_UA, referer: referer }, timeoutMs: 15_000 });
    if (img.status === 200 && img.buf.length > 100) {
      const mime = img.contentType.includes('png') || img.buf.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png' : 'image/jpeg';
      qrDataUrl = `data:${mime};base64,${img.buf.toString('base64')}`;
    }
  } catch {
    // 下方本地生成二维码兜底
  }
  if (!qrDataUrl) {
    qrDataUrl = await QRCode.toDataURL(decodeURIComponent(gj.encodeuuid), { margin: 1, width: 300 });
  }
  s.tianyi = { lt, paramId, uuid: gj.uuid, encryuuid: gj.encryuuid, reqId: reqId2 };
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「天翼云盘」App → 扫一扫', expiresInSec: s.ttlMs / 1000 };
}

async function pollTianyi(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const t = s.tianyi!;
  const pad = (n: number): string => String(n).padStart(2, '0');
  const now = new Date();
  const dateFmt = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}00`;
  const form = new URLSearchParams({
    appId: 'cloud',
    encryuuid: t.encryuuid,
    date: dateFmt,
    uuid: t.uuid,
    returnUrl: encodeURIComponent('https://cloud.189.cn/api/portal/callbackUnify.action?browserId=be49bf790869632e336aac2d9c7877b8&redirectURL=https%3A%2F%2Fcloud.189.cn%2Fweb%2Fredirect.html'),
    clientType: '1',
    timeStamp: String(Date.now()),
    cb_SaveName: '3',
    isOauth2: 'false',
    state: '',
    paramId: t.paramId,
  });
  const ps = await fetchJar(s.jar, 'https://open.e.189.cn/api/logbox/oauth2/qrcodeLoginState.do', {
    method: 'POST',
    headers: { 'user-agent': CHROME_UA, referer: 'https://open.e.189.cn/', REQID: t.reqId, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    timeoutMs: 12_000,
  });
  const pj = JSON.parse(ps.text()) as Record<string, unknown>;
  const mapped = mapTianyiStatus(pj);
  if (mapped.kind === 'waiting') return { status: 'waiting', message: mapped.message };
  if (mapped.kind === 'scanned') return { status: 'scanned', message: mapped.message };
  if (mapped.kind === 'expired') return { status: 'expired', message: mapped.message };

  // confirmed：单次不跟随请求 redirectUrl 取 Set-Cookie（与 C0485b.o 行为一致）
  const r = await fetchJar(s.jar, mapped.redirectUrl!, { headers: { 'user-agent': CHROME_UA, referer: 'https://open.e.189.cn' }, maxRedirects: 0, timeoutMs: 15_000 });
  let cookieStr = CookieJar.pairsFromSetCookies(r.setCookies);
  if (!cookieStr) cookieStr = s.jar.header();

  const briefRes = await fetchJar(s.jar, 'https://cloud.189.cn/api/portal/v2/getUserBriefInfo.action', {
    headers: { Accept: 'application/json;charset=UTF-8', 'User-Agent': CHROME_UA, Cookie: cookieStr },
    timeoutMs: 15_000,
  });
  let brief = JSON.parse(briefRes.text()) as { sessionKey?: string; nickname?: string; userAccount?: string };
  if (!brief.sessionKey) {
    cookieStr = s.jar.header();
    const retry = await fetchJar(s.jar, 'https://cloud.189.cn/api/portal/v2/getUserBriefInfo.action', {
      headers: { Accept: 'application/json;charset=UTF-8', 'User-Agent': CHROME_UA, Cookie: cookieStr },
      timeoutMs: 15_000,
    });
    brief = JSON.parse(retry.text()) as { sessionKey?: string; nickname?: string; userAccount?: string };
  }
  if (!brief.sessionKey) throw new Error('天翼登录后获取 sessionKey 失败');
  const sessionKey = brief.sessionKey;
  const ts = String(Date.now());
  const sig = md5Hex(`AppKey=600100422&Timestamp=${ts}&sessionKey=${sessionKey}`);
  const atRes = await fetchJar(s.jar, `https://api.cloud.189.cn/open/oauth2/getAccessTokenBySsKey.action?sessionKey=${encodeURIComponent(sessionKey)}`, {
    headers: {
      Accept: 'application/json;charset=UTF-8',
      appkey: '600100422',
      'User-Agent': CHROME_UA,
      Cookie: cookieStr,
      timestamp: ts,
      'sign-type': '1',
      signature: sig,
    },
    timeoutMs: 15_000,
  });
  const at = JSON.parse(atRes.text()) as { accessToken?: string; expiresIn?: number };
  if (!at.accessToken) return { status: 'error', message: '天翼换取 accessToken 失败，请重试扫码' };
  const rawExp = Number(at.expiresIn) || 86400;
  const expiresIn = rawExp > 1e12 ? rawExp : rawExp > 1e9 ? rawExp * 1000 : Date.now() + rawExp * 1000;

  const fileObj = {
    Cookie: cookieStr,
    sessionKey,
    nickName: brief.nickname || '',
    userAccount: brief.userAccount || '',
    accessToken: at.accessToken,
    expiresIn,
    userName: '',
    passWord: '',
  };
  return makeQrResult(s, {
    status: 'confirmed',
    message: '天翼云盘扫码登录成功，凭据已自动保存',
    accountName: brief.nickname || brief.userAccount,
    cookiePreview: `sessionKey ${sessionKey.slice(0, 8)}…`,
    _credential: {
      label: '天翼云盘',
      files: { 'cloud189.txt': JSON.stringify(fileObj) },
      preview: `sessionKey ${sessionKey.slice(0, 8)}…`,
    },
  }) as Omit<QrPollResult, 'provider'>;
}

// ---------------------------------------------------------------- 115 网盘

async function start115(s: PanSession): Promise<QrStartResult> {
  const app = 'tv'; // AList 推荐 tv 设备，避免把常用网页端踢下线
  const res = await fetchJar(s.jar, `https://qrcodeapi.115.com/api/1.0/${app}/1.0/token/`, { headers: { 'User-Agent': CHROME_UA }, timeoutMs: 15_000 });
  const j = JSON.parse(res.text()) as { data?: { uid?: string; time?: number | string; sign?: string; qrcode?: string } };
  const d = j.data;
  if (!d?.uid || d.time == null || !d.sign) throw new Error('获取 115 二维码 token 失败');
  s.token = d.uid;
  s.uidTime = d.time;
  s.uidSign = d.sign;
  const imgUrl = `https://qrcodeapi.115.com/api/1.0/${app}/1.0/qrcode?uid=${encodeURIComponent(d.uid)}`;
  const img = await fetchJar(s.jar, imgUrl, { headers: { 'User-Agent': CHROME_UA }, timeoutMs: 15_000 });
  let qrDataUrl = '';
  if (img.status === 200 && img.buf.length > 100 && img.buf.subarray(0, 4).toString('hex') === '89504e47') {
    qrDataUrl = `data:image/png;base64,${img.buf.toString('base64')}`;
  } else if (d.qrcode) {
    qrDataUrl = await QRCode.toDataURL(d.qrcode, { margin: 1, width: 300 });
  } else {
    throw new Error('下载 115 二维码图片失败');
  }
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「115网盘 / 115生活」App → 扫一扫（TV 端授权）', expiresInSec: s.ttlMs / 1000 };
}

async function poll115(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const u = new URL('https://qrcodeapi.115.com/get/status/');
  u.searchParams.set('uid', String(s.token));
  u.searchParams.set('time', String(s.uidTime));
  u.searchParams.set('sign', String(s.uidSign));
  let res: JarResponse;
  try {
    res = await fetchJar(s.jar, u.toString(), { headers: { 'User-Agent': CHROME_UA }, timeoutMs: 12_000 });
  } catch {
    return { status: 'waiting', message: '正在查询扫码状态（网络慢重试中）…' };
  }
  const j = JSON.parse(res.text()) as { data?: { status?: number; msg?: string } };
  const st = Number(j.data?.status);
  if (st === 0) return { status: 'waiting', message: '请使用 115 App 扫码登录' };
  if (st === 1) return { status: 'scanned', message: '已扫码，请在手机上点击确认' };
  if (st === -1) return { status: 'expired', message: '二维码已过期' };
  if (st === -2) return { status: 'expired', message: '已取消登录' };
  if (st === 2) {
    const ex = await fetchJar(s.jar, 'https://passportapi.115.com/app/1.0/tv/1.0/login/qrcode/', {
      method: 'POST',
      headers: { 'User-Agent': CHROME_UA, 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://115.com', Referer: 'https://115.com/' },
      body: new URLSearchParams({ app: 'tv', account: String(s.token) }).toString(),
      timeoutMs: 15_000,
    });
    const ej = JSON.parse(ex.text()) as { data?: { cookie?: Record<string, unknown> }; message?: string };
    const cookie = format115Cookie(ej.data?.cookie);
    if (!cookie || !cookie.includes('UID=')) return { status: 'error', message: `115 登录返回缺少 Cookie（${ej.message || ex.text().slice(0, 80)}）` };
    return makeQrResult(s, {
      status: 'confirmed',
      message: '115 网盘扫码登录成功，Cookie 已自动保存',
      cookiePreview: maskCookiePreview(cookie),
      _credential: { label: '115网盘', settingsKey: 'pan115Cookie', cookieString: cookie, files: { '115.txt': cookie, '115_cookie.txt': cookie } },
    }) as Omit<QrPollResult, 'provider'>;
  }
  return { status: 'waiting', message: j.data?.msg || '等待扫码…' };
}

// ---------------------------------------------------------------- 移动云盘 139

async function startMcloud(s: PanSession): Promise<QrStartResult> {
  const device = randomBytes(16).toString('hex');
  const secret = randomBytes(8).toString('hex'); // 16 字符会话密钥
  const wrappedKey = '';
  s.mcloud = { device, wrappedKey, session: '' };
  const kres = await m139Post(s, '/orchestration/auth-rebuild/key/v1.0/getRsaPublicKey', { clientCode: '10701', type: 1 });
  const dataObj = (kres.data ?? {}) as Record<string, unknown>;
  const rawPub = typeof kres.data === 'string' ? kres.data : String(dataObj.publicKey ?? '');
  if (!rawPub) throw new Error('移动云盘未返回 RSA 公钥');
  const keyParam = rawPub.includes('BEGIN')
    ? { key: rawPub, padding: CRYPTO_C.RSA_PKCS1_PADDING }
    : { key: Buffer.from(rawPub, 'base64'), format: 'der' as const, type: 'spki' as const, padding: CRYPTO_C.RSA_PKCS1_PADDING };
  const wrapped = publicEncrypt(keyParam, Buffer.from(secret, 'utf8')).toString('base64');
  const sessionCode = randomBytes(8).toString('hex');
  s.mcloud = { device, wrappedKey: wrapped, session: sessionCode };
  const qrUrl = `https://yun.139.com/w/#/qrcLogin?sID=${sessionCode}&dID=${device}&cType=9`;
  const qrDataUrl = await QRCode.toDataURL(qrUrl, { margin: 1, width: 320, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「中国移动云盘」App → 扫一扫', expiresInSec: s.ttlMs / 1000 };
}

async function pollMcloud(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const sessionCode = s.mcloud!.session;
  const secinfo = createHash('sha1').update('fetion.com.cn:', 'utf8').update(sessionCode, 'utf8').digest('hex').toUpperCase();
  const body = {
    msisdn: '', random: '', dycpwd: sessionCode, cpid: 292, clienttype: 670, version: 'mCloud_4.3.0_536',
    pintype: 21, secinfo, loginMode: '0', extInfo: {},
  };
  let raw: Record<string, unknown>;
  try {
    raw = await m139Post(s, '/user/thirdlogin', body);
  } catch {
    return { status: 'waiting', message: '网络波动，正在重试查询移动云扫码状态…' };
  }
  const u = m139Unwrap(raw);
  if (u.ok) {
    const data = u.data as { account?: unknown; token?: unknown };
    const account = typeof data.account === 'string' ? data.account : '';
    const token = typeof data.token === 'string' ? data.token : '';
    if (!account || !token) return { status: 'error', message: '移动云登录响应缺少账号或凭据' };
    const tokenB64 = Buffer.from(`pc:${account}:${token}`, 'utf8').toString('base64');
    return makeQrResult(s, {
      status: 'confirmed',
      message: '移动云盘扫码登录成功，凭据已自动保存',
      accountName: maskPhone(account),
      cookiePreview: `Basic ${tokenB64.slice(0, 14)}…`,
      _credential: {
        label: '移动云盘',
        settingsKey: 'mcloudToken',
        cookieString: tokenB64,
        files: { 'mcloud_token.txt': tokenB64, 'mcloud_authorization.txt': `Basic ${tokenB64}` },
      },
    }) as Omit<QrPollResult, 'provider'>;
  }
  const code = u.code;
  if (code === '200059541') return { status: 'waiting', message: '请使用中国移动云盘 App 扫码登录' };
  if (code === '200059548') return { status: 'scanned', message: '已扫码，请在手机上点击确认登录' };
  if (code === '200059542') return { status: 'expired', message: '二维码已失效' };
  if (code === '200059549') return { status: 'expired', message: '已取消扫码登录' };
  if (['200059554', '200059516', '200059526', '200059537', '200059540'].includes(code)) {
    return { status: 'error', message: '触发移动云安全验证，请先在浏览器登录 yun.139.com 完成验证后再扫码' };
  }
  return { status: 'waiting', message: u.message || '等待扫码…' };
}

// ---------------------------------------------------------------- 迅雷 xunlei

async function startXunlei(s: PanSession): Promise<QrStartResult> {
  const clientId = 'XW-G4v1H72tgfJym';
  const res = await fetchJar(s.jar, 'https://xluser-ssl.xunlei.com/v1/auth/device/code', {
    method: 'POST',
    headers: { 'User-Agent': XL_UA, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ client_id: clientId, scope: '' }),
    timeoutMs: 15_000,
  });
  const j = JSON.parse(res.text()) as { device_code?: string; verification_uri_complete?: string; expires_in?: number };
  if (!j.device_code || !j.verification_uri_complete) throw new Error('迅雷设备码接口未返回二维码参数');
  s.deviceCode = j.device_code;
  const ttlSec = Math.max(45, (Number(j.expires_in) || 120) - 5);
  s.ttlMs = ttlSec * 1000;
  const qrDataUrl = await QRCode.toDataURL(j.verification_uri_complete, { margin: 1, width: 320, errorCorrectionLevel: 'M' });
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「迅雷」App → 扫一扫确认登录', expiresInSec: ttlSec };
}

async function pollXunlei(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const clientId = 'XW-G4v1H72tgfJym';
  const res = await fetchJar(s.jar, 'https://xluser-ssl.xunlei.com/v1/auth/token', {
    method: 'POST',
    headers: { 'User-Agent': XL_UA, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ client_id: clientId, device_code: s.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    timeoutMs: 15_000,
  });
  const j = JSON.parse(res.text()) as {
    access_token?: string;
    token_type?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (j.access_token) {
    const tokenType = String(j.token_type || 'Bearer');
    let userSub = '';
    let userName = '';
    try {
      const me = await fetchJar(s.jar, 'https://xluser-ssl.xunlei.com/v1/user/me', {
        headers: { Authorization: `${tokenType} ${j.access_token}`, 'User-Agent': XL_UA },
        timeoutMs: 12_000,
      });
      const mj = JSON.parse(me.text()) as { sub?: string; name?: string };
      userSub = String(mj.sub || '');
      userName = String(mj.name || '');
    } catch {
      // user/me 失败不影响 token 落盘
    }
    const tokenResp = {
      token_type: tokenType,
      access_token: j.access_token,
      refresh_token: j.refresh_token || '',
      expires_in: Number(j.expires_in) || 7200,
      sub: userSub,
      expires_end: Math.floor(Date.now() / 1000) + 7200,
    };
    const fileObj = { token_resp: tokenResp, deviceid: shuffleXunleiDeviceId(), ...(userName ? { username: userName } : {}) };
    return makeQrResult(s, {
      status: 'confirmed',
      message: '迅雷云盘扫码登录成功，凭据已自动保存',
      accountName: userName || undefined,
      cookiePreview: `access_token ${j.access_token.slice(0, 8)}…`,
      _credential: { label: '迅雷云盘', files: { 'xunlei.txt': JSON.stringify(fileObj) } },
    }) as Omit<QrPollResult, 'provider'>;
  }
  const err = String(j.error || '');
  if (err === 'authorization_pending' || err === 'slow_down') return { status: 'waiting', message: '请使用迅雷 App 扫码并在手机上确认' };
  if (err === 'expired_token' || err === 'invalid_grant') return { status: 'expired', message: '设备码已过期' };
  if (err === 'access_denied') return { status: 'expired', message: '已取消扫码授权' };
  return { status: 'waiting', message: err ? `授权等待中（${err}）` : '请使用迅雷 App 扫码' };
}

// ---------------------------------------------------------------- 123 云盘

async function start123(s: PanSession): Promise<QrStartResult> {
  const base = 'https://user.123pan.cn/api';
  const headers = { 'User-Agent': CHROME_UA, platform: 'web', Origin: 'https://user.123pan.cn', Referer: 'https://user.123pan.cn/' };
  const res = await fetchJar(s.jar, `${base}/user/qr-code/generate`, { headers, timeoutMs: 15_000 });
  const j = JSON.parse(res.text()) as { code?: number; data?: { uniID?: string; url?: string } };
  const uniID = j.data?.uniID;
  if (j.code !== 0 || !uniID) throw new Error(`123 二维码生成失败（code=${j.code}）`);
  const baseUrl = (j.data?.url || 'https://yun.123pan.com/wx-app-login.html').replace(/\/+$/, '');
  const qrText = `${baseUrl}?env=production&uniID=${encodeURIComponent(uniID)}&source=123pan&type=login`;
  const qrDataUrl = await QRCode.toDataURL(qrText, { margin: 1, width: 320, errorCorrectionLevel: 'M' });
  s.token = uniID;
  return { sessionId: s.id, provider: s.provider, qrDataUrl, tip: '打开「123云盘」App → 首页「扫一扫」', expiresInSec: s.ttlMs / 1000 };
}

async function poll123(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  const u = `https://user.123pan.cn/api/user/qr-code/result?` + new URLSearchParams({ uniID: String(s.token), gray: 'true' }).toString();
  const res = await fetchJar(s.jar, u, {
    headers: { 'User-Agent': CHROME_UA, platform: 'web', Origin: 'https://user.123pan.cn', Referer: 'https://user.123pan.cn/' },
    timeoutMs: 15_000,
  });
  const j = JSON.parse(res.text()) as { code?: number; data?: { loginStatus?: number; token?: string; expire?: unknown; refresh_token_expire_time?: number } };
  if (j.code === 200 && j.data?.token) {
    const token = String(j.data.token);
    const nowSec = Math.floor(Date.now() / 1000);
    const refreshSec = Number(j.data.refresh_token_expire_time) > nowSec ? Number(j.data.refresh_token_expire_time) : nowSec + 25 * 86400;

    // 尽力拉取用户信息填充昵称（失败不阻塞凭据保存）
    let userData: Record<string, unknown> = {};
    try {
      const ui = await fetchJar(s.jar, 'https://open-api.123pan.com/api/v1/user/info', {
        headers: {
          referer: 'https://yun.123pan.com/',
          origin: 'https://yun.123pan.com',
          platform: 'android',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) openlist-client',
          'app-version': '3',
          Authorization: `Bearer ${token}`,
        },
        timeoutMs: 10_000,
      });
      const uj = JSON.parse(ui.text()) as { message?: string; code?: number; data?: Record<string, unknown> };
      if ((uj.message === 'ok' || uj.code === 0) && uj.data) userData = uj.data;
    } catch {
      // 忽略用户信息失败
    }
    const fileObj = {
      ...userData,
      AccessToken: token,
      userName: String(userData.username || userData.nickname || '123云盘扫码'),
      passWord: '',
      expire: j.data.expire ?? '',
      refresh_token_expire_time: refreshSec,
    };
    const accountName = String(userData.nickname || userData.username || '') || undefined;
    return makeQrResult(s, {
      status: 'confirmed',
      message: '123 云盘扫码登录成功，凭据已自动保存',
      accountName,
      cookiePreview: `AccessToken ${token.slice(0, 8)}…`,
      _credential: { label: '123云盘', files: { 'cloud123.txt': JSON.stringify(fileObj) }, preview: `AccessToken ${token.slice(0, 8)}…` },
    }) as Omit<QrPollResult, 'provider'>;
  }
  if (j.code === 0) {
    const st = Number(j.data?.loginStatus);
    if (st === 0) return { status: 'waiting', message: '请使用 123云盘 App 扫码登录' };
    if (st === 1) return { status: 'scanned', message: '已扫码，请在手机上确认登录' };
    if (st === 2) return { status: 'expired', message: '已拒绝或取消扫码' };
    if (st === 4) return { status: 'expired', message: '二维码已过期' };
  }
  return { status: 'waiting', message: '等待扫码…' };
}

// ---------------------------------------------------------------- 统一入口

async function dispatchStart(s: PanSession): Promise<QrStartResult> {
  switch (s.provider) {
    case 'quark':
      return startQuark(s);
    case 'uc':
      return startUc(s);
    case 'baidu':
      return startBaidu(s);
    case 'tianyi':
      return startTianyi(s);
    case '115':
      return start115(s);
    case 'mcloud':
      return startMcloud(s);
    case 'xunlei':
      return startXunlei(s);
    case '123':
      return start123(s);
  }
}

async function dispatchPoll(s: PanSession): Promise<Omit<QrPollResult, 'provider'>> {
  switch (s.provider) {
    case 'quark':
      return pollQuark(s);
    case 'uc':
      return pollUc(s);
    case 'baidu':
      return pollBaidu(s);
    case 'tianyi':
      return pollTianyi(s);
    case '115':
      return poll115(s);
    case 'mcloud':
      return pollMcloud(s);
    case 'xunlei':
      return pollXunlei(s);
    case '123':
      return poll123(s);
  }
}

export async function startQrSession(provider: PanQrProvider): Promise<QrStartResult> {
  gcSessions();
  const meta = PAN_PROVIDER_LIST.find((p) => p.id === provider);
  if (!meta) throw new Error(`不支持的网盘扫码类型：${String(provider)}`);
  const s: PanSession = {
    id: randomUUID(),
    provider,
    createdAt: Date.now(),
    ttlMs: meta.ttlSec * 1000,
    jar: new CookieJar(),
  };
  try {
    const res = await dispatchStart(s);
    // start 内部可能根据服务端 expires_in 调整 ttlMs，此时按最新 ttl 记录创建时间偏移
    sessions.set(res.sessionId, s);
    return res;
  } catch (e) {
    cancelQrSession(s.id);
    throw e;
  }
}

export async function pollQrSession(sessionId: string): Promise<QrPollResult> {
  const s = sessions.get(sessionId);
  if (!s) return { status: 'expired', provider: undefined, message: '登录会话不存在或已关闭，请刷新二维码' };
  if (s.result) {
    const { _credential, ...rest } = s.result;
    return { ...rest, provider: s.provider };
  }
  if (Date.now() - s.createdAt > s.ttlMs) {
    return { status: 'expired', provider: s.provider, message: '二维码已过期' };
  }
  try {
    const r = await dispatchPoll(s);
    if (r.status === 'confirmed') s.result = { ...r, provider: s.provider };
    return { ...r, provider: s.provider };
  } catch (e) {
    return { status: 'error', provider: s.provider, message: (e as Error).message || '扫码状态查询失败' };
  }
}
