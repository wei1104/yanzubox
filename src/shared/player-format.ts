import type { PlayerTrack } from './types';

/** 码率（bps）转可读字符串，例如 12.5 Mbps / 576 Kbps */
export type BufferPresetKey = 'fast' | 'balanced' | 'stable' | 'deep';

export interface BufferProfile {
  label: string;
  /** 卡顿恢复所需缓冲秒数（cache-pause-wait） */
  wait: number;
  /** 起播是否先缓冲再播（cache-pause-initial） */
  initial: boolean;
  /** 解复用预读时长（demuxer-readahead-secs） */
  readahead: number;
  /** 前向缓存上限 MiB */
  maxBytesMiB: number;
}

export const BUFFER_PRESETS: Record<BufferPresetKey, BufferProfile> = {
  fast: { label: '极速起播', wait: 0.5, initial: false, readahead: 8, maxBytesMiB: 96 },
  balanced: { label: '均衡', wait: 2, initial: false, readahead: 25, maxBytesMiB: 160 },
  stable: { label: '稳定防卡', wait: 5, initial: true, readahead: 60, maxBytesMiB: 280 },
  deep: { label: '深度缓冲', wait: 10, initial: true, readahead: 120, maxBytesMiB: 400 },
};

export interface ResolvedBufferConfig extends BufferProfile {
  preset: BufferPresetKey | 'custom';
}

export function resolveBufferConfig(preset?: string, customWaitSec?: number): ResolvedBufferConfig {
  if (preset === 'custom') {
    const w = Math.max(0.5, Math.min(20, Number(customWaitSec) || 5));
    const base = BUFFER_PRESETS.stable;
    return { ...base, preset: 'custom', wait: w, initial: w >= 3, readahead: Math.max(15, w * 12), maxBytesMiB: Math.min(500, Math.max(160, Math.round(w * 35))) };
  }
  const key: BufferPresetKey =
    preset === 'fast' || preset === 'balanced' || preset === 'stable' || preset === 'deep' ? preset : 'balanced';
  return { ...BUFFER_PRESETS[key], preset: key };
}

export function formatBitrate(bps?: number): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1_000_000) return `${trimOneDecimal(bps / 1_000_000)} Mbps`;
  return `${Math.round(bps / 1000)} Kbps`;
}

/** 下载速度（bytes/s）转 MB/s 或 KB/s */
export function formatNetworkSpeed(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1048576) return `${trimOneDecimal(bytes / 1048576)} MB/s`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB/s`;
}

function trimOneDecimal(n: number): string {
  return n.toFixed(1).replace(/\.0$/, '');
}

/** 分辨率短标签：4K / 2K / 1080P / 720P / 480P */
export function formatResolutionShort(w?: number, h?: number): string {
  const width = Number(w) || 0;
  const height = Number(h) || 0;
  const shortSide = Math.min(width, height);
  const longSide = Math.max(width, height);
  if (!shortSide) return '';
  if (shortSide >= 2100 || longSide >= 3800) return '4K';
  if (shortSide >= 1400 || longSide >= 2500) return '2K';
  if (shortSide >= 1000 || longSide >= 1800) return '1080P';
  if (shortSide >= 680 || longSide >= 1200) return '720P';
  return `${Math.round(shortSide)}P`;
}

/** 视频编码短名：hevc/h265 → HEVC，h264 → H.264 */
export function formatVideoCodec(raw?: string): string {
  const c = String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!c) return '';
  if (c.includes('hevc') || c.includes('h265')) return 'HEVC';
  if (c.includes('h264') || c === 'avc1' || c === 'avc') return 'H.264';
  if (c.includes('av1')) return 'AV1';
  if (c.includes('vp9')) return 'VP9';
  if (c.includes('vp8')) return 'VP8';
  if (c.includes('mpeg4') || c === 'mpeg4part2') return 'MPEG4';
  return c.toUpperCase().slice(0, 8);
}

export function formatHdrLabel(gamma?: string, primaries?: string): string {
  const g = String(gamma || '').toLowerCase();
  if (g === 'pq' || g === 'smpte2084') return 'HDR10';
  if (g === 'hlg') return 'HLG';
  return 'SDR';
}

export function formatChannelLabel(channels?: number, demuxChannels?: string): string {
  const dc = String(demuxChannels || '').replace(/\s*\([^)]*\)/g, '');
  if (channels === 1 || dc === 'mono') return '1.0';
  if (channels === 2 || dc === 'stereo') return '2.0';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  if (dc.includes('.')) return dc;
  return '';
}

export function formatAudioCodecLabel(
  codec?: string,
  channels?: number,
  demuxChannels?: string,
  extraDesc?: string,
): string {
  const c = String(codec || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const desc = `${extraDesc || ''}`.toLowerCase();
  let name = '';
  if (desc.includes('atmos')) name = 'Atmos';
  else if (c === 'eac3') name = 'DD+';
  else if (c === 'ac3') name = 'AC3';
  else if (c === 'truehd' || c === 'mlp') name = 'TrueHD';
  else if (c.includes('dts') || c === 'dca') name = 'DTS';
  else if (c === 'aac' || c.startsWith('aac')) name = 'AAC';
  else if (c === 'flac') name = 'FLAC';
  else if (c === 'opus') name = 'Opus';
  else if (c === 'mp3') name = 'MP3';
  else if (c) name = c.toUpperCase().slice(0, 6);
  if (!name) return '';
  const ch = formatChannelLabel(channels, demuxChannels);
  return ch ? `${name} ${ch}` : name;
}

/** 把 mpv 原生 track-list 数组转成渲染层可用的轨道列表与显示名 */
export function normalizeTracks(raw: unknown): PlayerTrack[] {
  if (!Array.isArray(raw)) return [];
  const counters: Record<string, number> = { video: 0, audio: 0, sub: 0 };
  const result: PlayerTrack[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    if (t.albumart === true || t.image === true) continue;
    const type = t.type === 'audio' || t.type === 'sub' || t.type === 'video' ? t.type : null;
    if (!type || typeof t.id !== 'number') continue;
    counters[type] = (counters[type] || 0) + 1;
    const n = counters[type];
    const title = typeof t.title === 'string' && t.title.trim() ? t.title.trim() : '';
    const lang = typeof t.lang === 'string' && t.lang.trim() ? t.lang.trim() : '';
    const codec = typeof t.codec === 'string' ? t.codec : '';
    let label: string;
    if (type === 'audio') {
      const fmt = formatAudioCodecLabel(
        codec,
        typeof t['audio-channels'] === 'number' ? (t['audio-channels'] as number) : undefined,
        typeof t['demux-channels'] === 'string' ? (t['demux-channels'] as string) : undefined,
        `${t['codec-desc'] || ''} ${title}`,
      );
      const base = title || lang || `音轨 ${n}`;
      label = fmt && !base.includes(fmt.split(' ')[0]) ? `${base} · ${fmt}` : base;
    } else if (type === 'sub') {
      const suffix = lang ? ` (${lang})` : '';
      label = `${title || `字幕 ${n}`}${title ? suffix : ''}${t.external ? ' · 外挂' : ''}`;
    } else {
      label = title || `${formatVideoCodec(codec) || '视频'} ${n}`;
    }
    result.push({
      id: t.id as number,
      type,
      label,
      title: title || undefined,
      lang: lang || undefined,
      codec,
      selected: Boolean(t.selected),
      external: Boolean(t.external),
    });
  }
  return result;
}

/**
 * 把用户自定义的播放器参数模板拆成 spawn 参数数组。
 * 支持 {url} / {title} / {episode} 占位符；含空格的参数用双引号或单引号包裹。
 * 模板为空或没有包含 {url} 时自动补上 {url}（默认行为）。
 */
export function buildCustomPlayerArgs(
  template: string | undefined,
  vars: { url: string; title?: string; episode?: string },
): string[] {
  const raw = String(template ?? '').trim() || '{url}';
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      quoted = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0 || quoted) {
        tokens.push(cur);
        cur = '';
        quoted = false;
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0 || quoted) tokens.push(cur);
  const varsMap: Record<string, string> = {
    url: vars.url || '',
    title: vars.title || '',
    episode: vars.episode || '',
  };
  const out = tokens.map((tok) => tok.replace(/\{(url|title|episode)\}/gi, (_m, k: string) => varsMap[k.toLowerCase()] ?? ''));
  if (!out.some((a) => a === vars.url || a.includes(vars.url))) out.unshift(vars.url);
  return out;
}

/** 解析画面比例（支持 '16:9' 或 mpv 归一化后的 '1.777778'），原始比例返回 null */
export function parseAspectRatio(value?: string | number | null): number | null {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s || s === 'no' || s === 'auto') return null;
  if (s.includes(':')) {
    const [a, b] = s.split(':').map(Number);
    return a > 0 && b > 0 ? a / b : null;
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 当前播放的剧集在路线中的位置计算下一集/上一集索引 */
export function neighborEpisode(
  routes: Array<{ episodes: Array<{ name: string; url: string }> }> | undefined,
  routeIndex: number,
  episodeIndex: number,
  delta: number,
): { routeIndex: number; episodeIndex: number } | null {
  if (!Array.isArray(routes) || !routes.length || delta === 0) return null;
  const r = routes[routeIndex];
  if (!r) return null;
  // 优先在当前线路内前后切集；当前线路到头后顺延到相邻有剧集的线路
  const step = delta > 0 ? 1 : -1;
  let remaining = Math.abs(Math.trunc(delta));
  let ri = routeIndex;
  let ei = episodeIndex + step;
  while (remaining > 0) {
    if (ei >= 0 && ei < (routes[ri]?.episodes.length || 0)) {
      remaining--;
      if (remaining === 0) return { routeIndex: ri, episodeIndex: ei };
      ei += step;
      continue;
    }
    const nextRi = ri + step;
    if (nextRi < 0 || nextRi >= routes.length) return null;
    ri = nextRi;
    const eps = routes[ri]?.episodes || [];
    if (!eps.length) continue;
    ei = step > 0 ? 0 : eps.length - 1;
  }
  if (ei >= 0 && ei < (routes[ri]?.episodes.length || 0)) return { routeIndex: ri, episodeIndex: ei };
  return null;
}
