import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Play, Radio, RefreshCw, Search as SearchIcon } from 'lucide-react';
import type { ConfigSummary, LiveChannel, LiveListResult, LiveEntry, PlayerState } from '@shared/types';
import { api, cleanError } from '../api';

interface LivePageProps {
  config: ConfigSummary | null;
  player: PlayerState | null;
  loading: boolean;
  showToast: (text: string, kind?: 'info' | 'error') => void;
  onReloadConfig: () => void;
}

function entrySubtitle(entry: LiveEntry): string {
  const parts: string[] = [];
  if (entry.ua) parts.push('自定义 UA');
  if (entry.epg) parts.push('带 EPG');
  parts.push(entry.url ? entry.url.replace(/^https?:\/\//i, '').slice(0, 46) : '无地址');
  return parts.join(' · ');
}

export default function LivePage({
  config,
  player,
  loading,
  showToast,
  onReloadConfig,
}: LivePageProps): React.JSX.Element {
  const lives = config?.lives ?? [];
  const [sourceIndex, setSourceIndex] = useState(0);
  const [result, setResult] = useState<LiveListResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [group, setGroup] = useState('全部');
  const [keyword, setKeyword] = useState('');
  const [playingName, setPlayingName] = useState('');
  const [lineChoice, setLineChoice] = useState<Record<string, number>>({});
  const seq = useRef(0);
  const loadedOnce = useRef(false);

  useEffect(() => {
    if (sourceIndex >= lives.length && lives.length > 0) setSourceIndex(0);
  }, [lives.length, sourceIndex]);

  const fetchList = useCallback(
    async (index: number, refresh = false) => {
      const ticket = ++seq.current;
      setBusy(true);
      setError('');
      if (!refresh) {
        setResult(null);
        setGroup('全部');
        setKeyword('');
      }
      try {
        const res = await api.liveList(index, refresh);
        if (ticket !== seq.current) return;
        setResult(res);
        if (res.error && !res.channels.length) setError(res.error);
        else if (res.error) showToast(res.error, 'error');
      } catch (e) {
        if (ticket === seq.current) setError(cleanError(e));
      } finally {
        if (ticket === seq.current) setBusy(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    if (!lives.length) return;
    loadedOnce.current = true;
    void fetchList(sourceIndex, false);
    return () => {
      seq.current++;
    };
  }, [sourceIndex, lives.length, fetchList]);

  const channels = result?.channels ?? [];
  const groups = useMemo(() => ['全部', ...(result?.groups ?? [])], [result]);

  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return channels.filter((c) => {
      if (group !== '全部' && c.group !== group) return false;
      if (kw && !c.name.toLowerCase().includes(kw) && !c.group.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [channels, group, keyword]);

  const play = async (channel: LiveChannel, urlIndex: number): Promise<void> => {
    if (!channel.urls[urlIndex]) {
      showToast('该频道没有可用的直播线路', 'error');
      return;
    }
    setPlayingName(channel.name);
    try {
      await api.livePlay({ channel, sourceIndex, urlIndex });
      showToast(`已在独立播放窗口打开直播：${channel.name}${channel.urls.length > 1 ? `（线路 ${urlIndex + 1}/${channel.urls.length}）` : ''}`);
    } catch (e) {
      showToast(`直播播放失败：${cleanError(e)}`, 'error');
    }
  };

  if (!lives.length) {
    return (
      <div className="empty-state">
        <AlertTriangle size={40} />
        <div className="empty-title">当前配置里没有直播源</div>
        <div className="empty-desc">
          {loading || !config ? '正在加载影视源配置…' : '在「设置与源」里更换一个包含 lives 字段的配置地址后即可观看直播。'}
        </div>
        <div className="empty-actions">
          <button type="button" className="btn btn-primary" onClick={onReloadConfig}>
            <RefreshCw size={15} /> 重新加载配置
          </button>
        </div>
      </div>
    );
  }

  const activeEntry = lives[Math.min(sourceIndex, lives.length - 1)];

  return (
    <div className="live-page">
      <div className="live-toolbar">
        <div className="live-sources">
          {lives.map((entry, i) => (
            <button
              key={`${entry.name}-${i}`}
              type="button"
              className={`source-tab ${i === sourceIndex ? 'active' : ''}`}
              onClick={() => setSourceIndex(i)}
              title={entrySubtitle(entry)}
            >
              <Radio size={14} /> {entry.name}
            </button>
          ))}
        </div>
        <div className="live-actions">
          <div className="live-search">
            <SearchIcon size={15} />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="筛选频道…"
              spellCheck={false}
            />
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void fetchList(sourceIndex, true)}
            disabled={busy}
          >
            <RefreshCw size={15} className={busy ? 'spin' : ''} /> 刷新直播源
          </button>
        </div>
      </div>

      {activeEntry?.epg && (
        <div className="live-epg-tip">节目单（EPG）：{activeEntry.epg.replace(/,/g, '  |  ')}</div>
      )}

      {error && (
        <div className="error-box">
          <AlertTriangle size={18} />
          <div className="error-box-text">{error}</div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void fetchList(sourceIndex, true)}>
            重试
          </button>
        </div>
      )}

      {busy && !result ? (
        <div className="live-loading">
          <div className="spinner" />
          <span>正在拉取直播列表（{activeEntry?.name}）…</span>
        </div>
      ) : result ? (
        <div className="live-body">
          <aside className="live-groups">
            {groups.map((g) => {
              const count = g === '全部' ? channels.length : channels.filter((c) => c.group === g).length;
              return (
                <button
                  key={g}
                  type="button"
                  className={`live-group ${g === group ? 'active' : ''}`}
                  onClick={() => setGroup(g)}
                >
                  <span>{g}</span>
                  <span className="live-group-count">{count}</span>
                </button>
              );
            })}
          </aside>
          <div className="live-main">
            {visible.length === 0 ? (
              <div className="empty-state small">
                <div className="empty-title">{channels.length === 0 ? '这个直播源没有解析到频道' : '没有匹配的频道'}</div>
                <div className="empty-desc">
                  {channels.length === 0
                    ? '可能是直播源地址已失效或格式不受支持，可以点击「刷新直播源」重试。'
                    : '换一个分组或清空筛选关键词试试。'}
                </div>
              </div>
            ) : (
              <div className="live-grid">
                {visible.map((channel) => {
                  const chosen = Math.min(channel.urls.length - 1, lineChoice[channel.id] ?? 0);
                  const isCurrent = player?.active && playingName === channel.name && player?.episodeName?.startsWith(`线路 ${chosen + 1}`) && player?.siteKey === `live:${sourceIndex}`;
                  return (
                    <div className={`live-card ${isCurrent ? 'current' : ''}`} key={channel.id}>
                      <button type="button" className="live-card-main" onClick={() => void play(channel, chosen)} title={channel.urls[chosen]}>
                        <span className="live-card-icon">
                          {isCurrent ? <Play size={16} fill="currentColor" /> : <Radio size={16} />}
                        </span>
                        <span className="live-card-text">
                          <span className="live-card-name">{channel.name}</span>
                          <span className="live-card-meta">
                            {channel.group}
                            {channel.urls.length > 1 ? ` · ${channel.urls.length} 条线路` : ''}
                            {isCurrent ? ' · 正在播放' : ''}
                          </span>
                        </span>
                      </button>
                      {channel.urls.length > 1 && (
                        <select
                          className="select live-line-select"
                          value={chosen}
                          onChange={(e) => setLineChoice((prev) => ({ ...prev, [channel.id]: Number(e.target.value) }))}
                          title="选择线路"
                        >
                          {channel.urls.map((_, i) => (
                            <option key={i} value={i}>
                              线路 {i + 1}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
