import { useEffect, useState } from 'react';
import { AlertTriangle, Clock, Loader2, Play, Search as SearchIcon } from 'lucide-react';
import type { SearchResult, VideoItem } from '@shared/types';
import { api } from '../api';
import Poster from './Poster';

interface SearchPageProps {
  input: string;
  onInputChange: (value: string) => void;
  keyword: string;
  searching: boolean;
  result: SearchResult | null;
  error: string;
  progress?: { completed: number; total: number } | null;
  onSearch: (keyword: string) => void;
  onOpenDetail: (
    siteKey: string,
    item: VideoItem,
    sources?: Array<{ siteKey: string; siteName: string; item: VideoItem }>,
  ) => void;
  onOpenSettings?: () => void;
}

const HOT_KEYWORDS = ['斗罗大陆', '庆余年', '甄嬛传', '三体', '狂飙', '流浪地球', '周星驰'];
const HISTORY_KEY = 'yanzubox.search.history';

function loadSearchHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

export default function SearchPage({
  input,
  onInputChange,
  keyword,
  searching,
  result,
  error,
  progress,
  onSearch,
  onOpenDetail,
  onOpenSettings,
}: SearchPageProps): React.JSX.Element {
  const [history, setHistory] = useState<string[]>([]);

  useEffect(() => {
    setHistory(loadSearchHistory());
  }, []);

  // 首次拿到该关键词的搜索结果时记入本地历史（流式更新期间不重复写入、不重置筛选）。
  const hasResult = Boolean(result);
  useEffect(() => {
    if (!keyword || !hasResult) return;
    setHistory((prev) => {
      const next = [keyword, ...prev.filter((k) => k !== keyword)].slice(0, 12);
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {
        // localStorage 不可用时忽略
      }
      return next;
    });
  }, [keyword, hasResult]);

  const submit = (value: string): void => {
    const kw = value.trim();
    if (kw) onSearch(kw);
  };

  const groups = result?.groups ?? [];

  const sitesWithHits = new Map<string, { siteName: string; count: number }>();
  if (result) {
    for (const g of result.groups) {
      for (const s of g.sources) {
        const cur = sitesWithHits.get(s.siteKey);
        if (cur) cur.count += 1;
        else sitesWithHits.set(s.siteKey, { siteName: s.siteName, count: 1 });
      }
    }
  }
  const hitSiteLabel = sitesWithHits.size === 1 ? `「${[...sitesWithHits.values()][0].siteName}」` : '';

  return (
    <div className="search-page">
      <form
        className="search-hero"
        onSubmit={(e) => {
          e.preventDefault();
          submit(input);
        }}
      >
        <SearchIcon size={18} />
        <input
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          placeholder="输入片名、剧名或关键词，回车搜索当前订阅源"
          spellCheck={false}
          autoFocus
        />
        <button type="submit" className="btn btn-primary" disabled={searching || !input.trim()}>
          {searching ? <Loader2 size={15} className="spin" /> : <SearchIcon size={15} />} 搜索
        </button>
      </form>

      {!keyword && !searching && (
        <div className="search-suggest">
          {history.length > 0 && (
            <div className="suggest-block">
              <div className="suggest-title">
                <Clock size={14} /> 最近搜索
              </div>
              <div className="chips">
                {history.map((kw) => (
                  <button key={kw} type="button" className="chip" onClick={() => submit(kw)}>
                    {kw}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="suggest-block">
            <div className="suggest-title">热门搜索</div>
            <div className="chips">
              {HOT_KEYWORDS.map((kw) => (
                <button key={kw} type="button" className="chip" onClick={() => submit(kw)}>
                  {kw}
                </button>
              ))}
            </div>
          </div>
          <div className="search-tip">
            搜索使用当前启用订阅源下所有已开启且支持搜索的站点（和 TVBox 一样同一时间只启用一个订阅源），可在「设置与源」中随时切换；结果边搜边出。
          </div>
        </div>
      )}

      {searching && (
        <div className="search-status">
          <Loader2 size={18} className="spin" />
          <span>
            正在搜索「{keyword}」…
            {result ? ` 已实时找到 ${result.groups.length} 部` : ' 正在查询当前订阅源…'}
          </span>
        </div>
      )}

      {error && !searching && (
        <div className="error-box">
          <AlertTriangle size={18} />
          <div className="error-box-text">{error}</div>
        </div>
      )}

      {result && (
        <>
          {(result.groups.length > 0 || !searching) && (
            <div className="search-status line">
              <span>
                {searching ? (
                  <>
                    已实时找到 <b>{result.groups.length}</b> 部结果，正在搜索其它站点…
                  </>
                ) : (
                  <>
                    「{keyword}」在{hitSiteLabel}共找到 <b>{result.groups.length}</b> 部结果，耗时{' '}
                    {(result.elapsedMs / 1000).toFixed(1)} 秒
                  </>
                )}
                {onOpenSettings && (
                  <button type="button" className="link-btn" style={{ marginLeft: 10 }} onClick={onOpenSettings}>
                    切换订阅源
                  </button>
                )}
              </span>
            </div>
          )}

          {result.errors.length > 0 && (
            <details className="search-errors">
              <summary>
                <AlertTriangle size={14} /> {result.errors.length > 1 ? `${result.errors.length} 个站点搜索失败` : '搜索失败'}
                （点击查看详情）
              </summary>
              <ul>
                {result.errors.map((e, i) => (
                  <li key={`${e.siteKey}-${i}`}>
                    <b>{e.siteName || '搜索'}</b>：{e.message}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {groups.length === 0 ? (
            searching ? null : (
              <div className="empty-state small">
                <div className="empty-title">没有找到相关内容</div>
                <div className="empty-desc">
                  换一个关键词试试；也可以去「设置与源」切换到其它影视站点后再搜。
                </div>
                {result.groups.length === 0 && onOpenSettings && (
                  <div className="empty-actions" style={{ marginTop: 12 }}>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenSettings}>
                      切换订阅源
                    </button>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="search-groups">
              {groups.map((g) => {
                const first = g.sources[0];
                return (
                  <div className="search-group" key={g.key}>
                    <button
                      type="button"
                      className="search-group-poster"
                      onClick={() => onOpenDetail(first.siteKey, first.item, g.sources)}
                      title="查看详情"
                    >
                      <Poster pic={g.pic} name={g.title} />
                    </button>
                    <div className="search-group-info">
                      <button
                        type="button"
                        className="search-group-title"
                        onClick={() => onOpenDetail(first.siteKey, first.item, g.sources)}
                        title={g.title}
                      >
                        {g.title}
                      </button>
                      <div className="search-group-meta">
                        {[g.year, g.typeName, g.remarks].filter(Boolean).join(' · ') || '暂无简介信息'}
                      </div>
                      <div className="search-sources">
                        {g.sources.map((s) => (
                          <button
                            key={`${s.siteKey}-${s.item.vod_id}`}
                            type="button"
                            className="search-source"
                            onClick={() => onOpenDetail(s.siteKey, s.item, g.sources)}
                            title={`在「${s.siteName}」中打开${s.item.vod_remarks ? ` · ${s.item.vod_remarks}` : ''}`}
                          >
                            <Play size={12} />
                            <span className="search-source-name">{s.siteName}</span>
                            {s.item.vod_remarks && <span className="search-source-note">{s.item.vod_remarks}</span>}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

    </div>
  );
}
