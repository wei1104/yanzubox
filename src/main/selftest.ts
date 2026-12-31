import { writeFileSync } from 'node:fs';
import { loadLive } from './live';
import { logger } from './logger';
import type { MpvPlayer } from './player';
import type { SourceRuntime } from './runtime';
import type { Store } from './store';
import type { LiveChannel, PlayerState } from '../shared/types';

/**
 * 真机自检：在 Electron 主进程里用真实配置/真实爬虫宿主/真实 mpv 跑一遍核心链路，
 * 结果写入 JSON 文件。通过 `electron . --selftest`（可加 YANZU_SELFTEST_MPV=1）触发。
 */

export interface SelftestResult {
  startedAt: string;
  finishedAt: string;
  config: unknown;
  homes: unknown[];
  category: unknown;
  search: unknown;
  play: unknown;
  mappedPlays: unknown;
  live: unknown[];
  mpv: unknown;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function channelLabel(c: { group?: string; channel?: LiveChannel }): string {
  return `${c.group ?? c.channel?.group ?? ''}/${c.channel?.name ?? ''}`;
}

/** 直播源里混有大量失效线路；用一次真实 HTTP 探测（读取首段确认是 m3u8/ts）挑出可达线路再交给 mpv。 */
async function probeStream(url: string, ua?: string): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 7000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': ua && ua.trim() ? ua.trim() : 'Mozilla/5.0' },
      signal: ctl.signal,
      redirect: 'follow',
    });
    const type = res.headers.get('content-type') || '';
    let headText = '';
    try {
      const reader = res.body?.getReader();
      if (reader) {
        const first = await reader.read();
        if (first.value) headText = Buffer.from(first.value).toString('utf8');
        await reader.cancel().catch(() => undefined);
      }
    } catch {
      // 只取首段做探测，读取异常时退回 content-type 判断。
    }
    if (!res.ok) return false;
    if (headText.includes('#EXTM3U')) return true;
    return /video\/mp2t/i.test(type);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function waitFor(
  player: MpvPlayer,
  predicate: (s: PlayerState) => boolean,
  timeoutMs: number,
): Promise<PlayerState> {
  const deadline = Date.now() + timeoutMs;
  let state = player.getState();
  while (Date.now() < deadline) {
    state = player.getState();
    if (predicate(state)) return state;
    await sleep(400);
  }
  return player.getState();
}

export async function runSelfTest(
  deps: { runtime: SourceRuntime; store: Store; player: MpvPlayer },
  outPath: string,
  withMpv: boolean,
): Promise<SelftestResult> {
  const { runtime, store, player } = deps;
  const result: SelftestResult = {
    startedAt: new Date().toISOString(),
    finishedAt: '',
    config: null,
    homes: [],
    category: null,
    search: null,
    play: null,
    mappedPlays: null,
    live: [],
    mpv: null,
  };

  const summary = runtime.summary;
  result.config = {
    url: summary.url,
    error: summary.error,
    stats: summary.stats,
    lives: summary.lives.length,
    parses: summary.parses.length,
    supported: summary.sites
      .filter((s) => s.support.supported)
      .map((s) => ({ key: s.key, name: s.name, kind: s.support.kind, api: s.support.resolvedApi, from: s.support.mappedFrom })),
  };
  logger.info('selftest', `配置：${JSON.stringify(summary.stats)}`);

  // 1) 每个可用站点的 homeContent
  for (const site of summary.sites.filter((s) => s.enabled !== false && s.support.supported)) {
    const started = Date.now();
    try {
      const home = await runtime.home(site.key);
      const row = {
        key: site.key,
        name: site.name,
        ok: true,
        ms: Date.now() - started,
        categories: home.categories.length,
        filters: Object.keys(home.filters).length,
        list: home.list.length,
        sample: home.list.slice(0, 2).map((v) => v.vod_name),
      };
      result.homes.push(row);
      logger.info('selftest', `home ${site.key}: ${row.categories} 分类 / ${row.list} 条 (${row.ms}ms)`);
    } catch (e) {
      const row = { key: site.key, name: site.name, ok: false, ms: Date.now() - started, error: (e as Error).message };
      result.homes.push(row);
      logger.warn('selftest', `home ${site.key} 失败：${row.error}`);
    }
  }

  // 2) 分类页：每个返回了分类的可用站点都试第一个分类（B 站优先），并把默认筛选项一起传给爬虫（与 UI 行为一致）
  const categoryRows: unknown[] = [];
  const order = [
    'bilibili',
    ...summary.sites.filter((s) => s.enabled !== false && s.support.supported && s.key !== 'bilibili').map((s) => s.key),
  ];
  for (const key of order) {
    const siteObj = summary.sites.find((s) => s.key === key);
    if (siteObj?.support.categoryUnsupported) continue;
    const homeRow = result.homes.find((h) => (h as { key: string }).key === key) as
      | { ok: boolean; categories: number }
      | undefined;
    if (!homeRow?.ok || !homeRow.categories) continue;
    try {
      const home = await runtime.home(key);
      const cat = home.categories[0];
      const defaults: Record<string, string> = {};
      for (const group of home.filters[cat.type_id] ?? []) {
        const first = group.value[0];
        if (first) defaults[group.key] = String(first.v ?? '');
      }
      const started = Date.now();
      const res = await runtime.category(key, cat.type_id, 1, defaults);
      const row = {
        siteKey: key,
        tid: cat.type_id,
        typeName: cat.type_name,
        ok: res.list.length > 0,
        ms: Date.now() - started,
        page: res.page,
        pageCount: res.pageCount,
        total: res.total,
        filtersPassed: Object.keys(defaults).length,
        list: res.list.length,
        sample: res.list.slice(0, 2).map((v) => v.vod_name),
      };
      categoryRows.push(row);
      logger.info('selftest', `category ${key}/${cat.type_name}: ${res.list.length} 条 (${row.ms}ms)`);
      // B 站顺便验证第二页能取到数据（分页游标由爬虫内部计数）
      if (key === 'bilibili' && res.list.length > 0) {
        try {
          const p2 = await runtime.category(key, cat.type_id, 2, defaults);
          categoryRows.push({
            siteKey: key,
            tid: cat.type_id,
            typeName: cat.type_name,
            page: 2,
            ok: p2.list.length > 0,
            list: p2.list.length,
            first: p2.list[0]?.vod_name,
          });
          logger.info('selftest', `category ${key}/${cat.type_name} 第2页: ${p2.list.length} 条`);
        } catch (e) {
          categoryRows.push({ siteKey: key, page: 2, ok: false, error: (e as Error).message });
        }
      }
    } catch (e) {
      categoryRows.push({ siteKey: key, ok: false, error: (e as Error).message });
      logger.warn('selftest', `category ${key} 失败：${(e as Error).message}`);
    }
  }
  result.category = categoryRows;

  // 3) 聚合搜索
  const keyword = '\u6597\u7f57';
  const searchStarted = Date.now();
  try {
    const sr = await runtime.search(keyword);
    result.search = {
      keyword,
      ok: sr.groups.length > 0,
      ms: Date.now() - searchStarted,
      groups: sr.groups.length,
      errors: sr.errors,
      top: sr.groups.slice(0, 5).map((g) => ({
        title: g.title,
        sources: g.sources.map((s) => ({ siteKey: s.siteKey, siteName: s.siteName, vodId: s.item.vod_id })),
      })),
    };
    logger.info('selftest', `search ${keyword}: ${sr.groups.length} 组 / ${sr.errors.length} 个站点报错 (${Date.now() - searchStarted}ms)`);
  } catch (e) {
    result.search = { keyword, ok: false, error: (e as Error).message };
  }

  // 4) 详情 + 取播放地址（不启动 mpv），优先 B 站
  let resolvedPlay: { url: string; headers: Record<string, string>; vodName: string; episodeName: string; vodPic?: string; vodId: string } | null = null;
  const searchData = result.search as { top?: Array<{ title: string; sources: Array<{ siteKey: string; vodId: string }> }> } | null;
  const candidate = searchData?.top
    ?.flatMap((g) => g.sources.map((s) => ({ ...s, title: g.title })))
    .sort((a, b) => Number(b.siteKey === 'bilibili') - Number(a.siteKey === 'bilibili'))[0];
  if (candidate) {
    const started = Date.now();
    try {
      const detail = await runtime.detail(candidate.siteKey, candidate.vodId);
      const route = detail.routes[0];
      const ep = route?.episodes[0];
      if (!route || !ep) throw new Error('详情没有返回剧集');
      const resolved = await runtime.resolvePlay({
        siteKey: candidate.siteKey,
        flag: route.name,
        episodeUrl: ep.url,
        meta: { vodId: String(detail.vod_id), vodName: detail.vod_name, episodeName: ep.name },
      });
      resolvedPlay = {
        url: resolved.url,
        headers: resolved.headers,
        vodName: detail.vod_name,
        episodeName: ep.name,
        vodPic: detail.vod_pic,
        vodId: String(detail.vod_id),
      };
      let host = '';
      try {
        host = new URL(resolved.url).host;
      } catch {
        host = '(invalid url)';
      }
      result.play = {
        ok: /^https?:\/\//i.test(resolved.url) && !/127\.0\.0\.1|localhost/i.test(resolved.url),
        siteKey: candidate.siteKey,
        vodName: detail.vod_name,
        routes: detail.routes.length,
        routeName: route.name,
        episodes: route.episodes.length,
        episodeName: ep.name,
        ms: Date.now() - started,
        urlHost: host,
        urlScheme: resolved.url.split(':')[0],
        headerKeys: Object.keys(resolved.headers),
        parse: resolved.parse,
        parseName: resolved.parseName,
      };
      logger.info('selftest', `play resolve ${candidate.siteKey}: host=${host} headers=${Object.keys(resolved.headers).join(',')}`);
    } catch (e) {
      result.play = { ok: false, siteKey: candidate.siteKey, error: (e as Error).message, ms: Date.now() - started };
      logger.warn('selftest', `play resolve 失败：${(e as Error).message}`);
    }
  } else {
    result.play = { ok: false, error: '搜索无结果，无法验证详情与播放地址' };
  }

  // 4b) 新增的标准替代站点逐个验证「分类/首页列表 → detail → resolvePlay」
  const mappedRows: unknown[] = [];
  let firstMappedVod: {
    siteKey: string;
    url: string;
    headers: Record<string, string>;
    vodName: string;
    episodeName: string;
    vodPic?: string;
    vodId: string;
  } | null = null;
  for (const site of summary.sites.filter(
    (s) =>
      s.enabled !== false &&
      s.support.supported &&
      s.support.mappedFrom &&
      s.support.mappedFrom !== 'csp_BiliGuard' &&
      !s.support.browseOnly,
  )) {
    const started = Date.now();
    try {
      const home = await runtime.home(site.key);
      let items = home.list;
      if (!items.length) {
        for (const c of home.categories.slice(0, 4)) {
          const cat = await runtime.category(site.key, c.type_id, 1, {});
          if (cat.list.length) {
            items = cat.list;
            break;
          }
        }
      }
      if (!items.length) throw new Error('首页与分类均未取到列表');
      let lastErr: Error | null = null;
      let done = false;
      for (const it of items.slice(0, 3)) {
        try {
          const detail = await runtime.detail(site.key, it.vod_id);
          for (let ri = 0; ri < Math.min(2, detail.routes.length); ri++) {
            const route = detail.routes[ri];
            const ep = route.episodes[0];
            if (!ep) continue;
            try {
              const r = await runtime.resolvePlay({
                siteKey: site.key,
                flag: route.name,
                episodeUrl: ep.url,
                meta: { vodId: String(detail.vod_id), vodName: detail.vod_name, episodeName: ep.name },
              });
              if (!r.url || r.parse === 1) throw new Error('需要外部解析接口，未直接返回流');
              mappedRows.push({
                siteKey: site.key,
                resolvedApi: site.support.resolvedApi,
                ok: true,
                ms: Date.now() - started,
                vodName: detail.vod_name,
                routeName: route.name,
                urlHost: new URL(r.url).host,
                headerKeys: Object.keys(r.headers),
              });
              if (!firstMappedVod && !/\.mp3(?:$|\?)/i.test(r.url) && !/\.mp3/i.test(new URL(r.url).pathname)) {
                firstMappedVod = {
                  siteKey: site.key,
                  url: r.url,
                  headers: r.headers,
                  vodName: detail.vod_name,
                  episodeName: ep.name,
                  vodPic: detail.vod_pic,
                  vodId: String(detail.vod_id),
                };
              }
              done = true;
              break;
            } catch (e) {
              lastErr = e as Error;
            }
          }
          if (done) break;
        } catch (e) {
          lastErr = e as Error;
        }
      }
      if (!done) {
        mappedRows.push({ siteKey: site.key, ok: false, ms: Date.now() - started, error: lastErr?.message ?? '未解析到播放地址' });
      }
      logger.info('selftest', `mapped play ${site.key}: ${done ? 'OK' : 'FAIL'}`);
    } catch (e) {
      mappedRows.push({ siteKey: site.key, ok: false, ms: Date.now() - started, error: (e as Error).message });
      logger.warn('selftest', `mapped play ${site.key} 失败：${(e as Error).message}`);
    }
  }
  result.mappedPlays = mappedRows;

  // 5) 直播列表
  let firstLiveChannel: { channel: LiveChannel; sourceIndex: number; url: string; probeOk: boolean } | null = null;
  const liveCandidates: Array<{ channel: LiveChannel; sourceIndex: number; url: string }> = [];
  for (let i = 0; i < summary.lives.length; i++) {
    const started = Date.now();
    try {
      const res = await loadLive(
        summary.lives,
        i,
        { timeoutMs: 25000 },
        { get: (idx) => store.getLiveCache(idx), set: (idx, v) => store.setLiveCache(idx, v) },
        true,
      );
      const row = {
        index: i,
        name: res.name,
        ok: !res.error && res.channels.length > 0,
        ms: Date.now() - started,
        channels: res.channels.length,
        groups: res.groups.length,
        groupSample: res.groups.slice(0, 8),
        channelSample: res.channels.slice(0, 5).map((c) => `${c.group}/${c.name}(${c.urls.length})`),
        error: res.error,
      };
      result.live.push(row);
      logger.info('selftest', `live[${i}] ${res.name}: ${row.channels} 频道 / ${row.groups} 分组 (${row.ms}ms)`);
      for (const ch of res.channels) {
        const u = ch.urls.find((x) => /^https?:\/\//i.test(x));
        if (u) liveCandidates.push({ channel: ch, sourceIndex: i, url: u });
      }
    } catch (e) {
      result.live.push({ index: i, name: summary.lives[i]?.name, ok: false, error: (e as Error).message });
    }
  }
  const liveShortlist: Array<{ channel: LiveChannel; sourceIndex: number; url: string; probeOk: boolean }> = [];
  if (liveCandidates.length) {
    // 优先直连 .m3u8（带时效签名的 live.php 中转容易给过期链接），并给足候选做 mpv 实测回退。
    const directM3u8 = liveCandidates.filter((c) => /\.m3u8(?:$|\?)/i.test(c.url) && !/\.php/i.test(c.url));
    const others = liveCandidates.filter((c) => !directM3u8.includes(c));
    const pool = [...directM3u8, ...others].slice(0, 80);
    for (const c of pool) {
      const ok = await probeStream(c.url, c.channel.ua);
      if (ok) {
        liveShortlist.push({ ...c, probeOk: true });
        logger.info('selftest', `live shortlist ${channelLabel(c)}: ${c.url.slice(0, 80)}`);
        if (liveShortlist.length >= 6) break;
      }
    }
    firstLiveChannel = liveShortlist[0] ?? { ...liveCandidates[0], probeOk: false };
  }

  // 6) 独立 mpv 窗口真播（可选，设 YANZU_SELFTEST_MPV=1）
  if (withMpv) {
    const mpv: Record<string, unknown> = {};
    if (resolvedPlay) {
      try {
        const started = Date.now();
        await player.play({
          url: resolvedPlay.url,
          headers: resolvedPlay.headers,
          siteKey: candidate?.siteKey,
          meta: {
            vodId: resolvedPlay.vodId,
            vodName: resolvedPlay.vodName,
            vodPic: resolvedPlay.vodPic,
            episodeName: resolvedPlay.episodeName,
          },
          volume: 30,
        });
        const state = await waitFor(player, (s) => (s.playing && s.position > 0.5) || Boolean(s.error), 30000);
        mpv.vod = {
          ok: state.playing && state.position > 0.5,
          ms: Date.now() - started,
          state: {
            active: state.active,
            playing: state.playing,
            paused: state.paused,
            buffering: state.buffering,
            position: state.position,
            duration: state.duration,
            error: state.error,
            title: state.title,
          },
        };
        logger.info('selftest', `mpv vod: playing=${state.playing} pos=${state.position} dur=${state.duration} err=${state.error ?? ''}`);
        player.stop();
        await sleep(1500);
      } catch (e) {
        mpv.vod = { ok: false, error: (e as Error).message };
        logger.warn('selftest', `mpv vod 失败：${(e as Error).message}`);
      }
    }
    if (firstMappedVod) {
      try {
        const started = Date.now();
        await player.play({
          url: firstMappedVod.url,
          headers: firstMappedVod.headers,
          siteKey: firstMappedVod.siteKey,
          meta: {
            vodId: firstMappedVod.vodId,
            vodName: firstMappedVod.vodName,
            vodPic: firstMappedVod.vodPic,
            episodeName: firstMappedVod.episodeName,
          },
          volume: 20,
        });
        const state = await waitFor(player, (s) => (s.playing && s.position > 0.5) || Boolean(s.error), 35000);
        mpv.mappedVod = {
          ok: state.playing && state.position > 0.5,
          siteKey: firstMappedVod.siteKey,
          vodName: firstMappedVod.vodName,
          position: state.position,
          duration: state.duration,
          error: state.error ?? '',
          ms: Date.now() - started,
        };
        logger.info(
          'selftest',
          `mpv mapped vod (${firstMappedVod.siteKey}): playing=${state.playing} pos=${state.position} err=${state.error ?? ''}`,
        );
        player.stop();
        await sleep(1500);
      } catch (e) {
        mpv.mappedVod = { ok: false, siteKey: firstMappedVod.siteKey, error: (e as Error).message };
        logger.warn('selftest', `mpv mapped vod 失败：${(e as Error).message}`);
      }
    }
    const liveTries = (liveShortlist.length ? liveShortlist : firstLiveChannel ? [firstLiveChannel] : []).slice(0, 4);
    const liveAttempts: unknown[] = [];
    let livePassed = false;
    for (const item of liveTries) {
      const { channel, sourceIndex, url: liveUrl, probeOk } = item;
      try {
        const started = Date.now();
        const ua = channel.ua && channel.ua.trim() ? channel.ua.trim() : undefined;
        await player.play({
          url: liveUrl,
          headers: ua ? { 'User-Agent': ua } : undefined,
          siteKey: `live:${sourceIndex}`,
          meta: {
            vodId: `live:${sourceIndex}:${channel.name}`,
            vodName: `${channel.group} · ${channel.name}`,
            episodeName: '线路 1',
            episodeIndex: 0,
          },
          volume: 20,
        });
        const state = await waitFor(player, (s) => (s.playing && s.position > 0.5) || Boolean(s.error), 18000);
        const ok = state.playing && (state.position > 0.5 || state.duration === 0) && !state.error;
        liveAttempts.push({
          name: channel.name,
          group: channel.group,
          url: liveUrl,
          probeOk,
          ok,
          ms: Date.now() - started,
          position: state.position,
          error: state.error ?? '',
        });
        logger.info('selftest', `mpv live ${channel.name}: playing=${state.playing} pos=${state.position} err=${state.error ?? ''}`);
        player.stop();
        await sleep(1200);
        mpv.live = { ok, name: channel.name, group: channel.group, url: liveUrl, position: state.position };
        if (ok) {
          livePassed = true;
          break;
        }
      } catch (e) {
        liveAttempts.push({ name: channel.name, url: liveUrl, ok: false, error: (e as Error).message });
      }
    }
    if (!livePassed) {
      mpv.live = { ok: false, attempts: liveAttempts, error: liveAttempts.length ? '多条候选直播流均未在 mpv 中出流' : '无直播候选流' };
    } else {
      (mpv.live as Record<string, unknown>).attempts = liveAttempts;
    }
    result.mpv = mpv;
  }

  result.finishedAt = new Date().toISOString();
  writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
  logger.info('selftest', `自检结果已写入 ${outPath}`);
  return result;
}
