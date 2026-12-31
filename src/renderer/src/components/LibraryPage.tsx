import { useCallback, useEffect, useState } from 'react';
import { History, Loader2, Play, Star, Trash2 } from 'lucide-react';
import type { FavoriteItem, HistoryItem, PlayRequest, VideoItem } from '@shared/types';
import { api, cleanError, formatDate, formatTime } from '../api';
import Poster from './Poster';
import VideoCard from './VideoCard';

interface LibraryPageProps {
  mode: 'favorites' | 'history';
  onOpenDetail: (
    siteKey: string,
    item: VideoItem,
    sources?: Array<{ siteKey: string; siteName: string; item: VideoItem }>,
  ) => void;
  showToast: (text: string, kind?: 'info' | 'error') => void;
}

function clampIndex(value: number | undefined, length: number): number {
  const n = Number.isFinite(value) ? Number(value) : 0;
  return Math.max(0, Math.min(length - 1, Math.floor(n)));
}

function ClampProgress({ position, duration }: { position: number; duration: number }): React.JSX.Element {
  const percent = duration > 0 ? Math.min(100, Math.max(0, Math.round((position / duration) * 100))) : 0;
  return (
    <div className="progress-line" title={duration > 0 ? `已看 ${percent}%` : `已看 ${formatTime(position)}`}>
      <div className="progress-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

export default function LibraryPage({ mode, onOpenDetail, showToast }: LibraryPageProps): React.JSX.Element {
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (mode === 'favorites') setFavorites(await api.favoritesList());
      else setHistory(await api.historyList());
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    void load();
  }, [load]);

  const openFavorite = (f: FavoriteItem): void => {
    onOpenDetail(f.siteKey, {
      vod_id: f.vodId,
      vod_name: f.vodName,
      vod_pic: f.vodPic,
      vod_remarks: f.remarks,
      type_name: f.typeName,
      sourceKey: f.siteKey,
      sourceName: f.siteName,
    });
  };

  const openHistory = (h: HistoryItem): void => {
    onOpenDetail(h.siteKey, {
      vod_id: h.vodId,
      vod_name: h.vodName,
      vod_pic: h.vodPic,
      vod_remarks: h.remarks,
      sourceKey: h.siteKey,
      sourceName: h.siteName,
    });
  };

  const removeFavorite = async (f: FavoriteItem): Promise<void> => {
    try {
      const res = await api.favoritesToggle(f);
      setFavorites(res.items);
      showToast(res.favorited ? '已收藏' : '已取消收藏');
    } catch (e) {
      showToast(`操作失败：${cleanError(e)}`, 'error');
    }
  };

  const removeHistory = async (h: HistoryItem): Promise<void> => {
    try {
      setHistory(await api.historyRemove(h.id));
    } catch (e) {
      showToast(`删除记录失败：${cleanError(e)}`, 'error');
    }
  };

  const clearHistory = async (): Promise<void> => {
    try {
      setHistory(await api.historyClear());
      showToast('已清空播放历史');
    } catch (e) {
      showToast(`清空失败：${cleanError(e)}`, 'error');
    }
  };

  const resume = async (h: HistoryItem): Promise<void> => {
    setBusyId(h.id);
    try {
      const d = await api.detail(h.siteKey, h.vodId);
      if (!d.routes.length) throw new Error('该影片当前没有可播放的线路');
      const ri = clampIndex(h.routeIndex, d.routes.length);
      const route = d.routes[ri];
      if (!route.episodes.length) throw new Error('该线路没有剧集');
      const ei = clampIndex(h.episodeIndex, route.episodes.length);
      const ep = route.episodes[ei];
      const req: PlayRequest = {
        siteKey: h.siteKey,
        flag: route.name,
        episodeUrl: ep.url,
        startAt: h.position > 5 ? h.position : undefined,
        meta: {
          vodId: h.vodId,
          vodName: d.vod_name || h.vodName,
          vodPic: d.vod_pic || h.vodPic,
          remarks: d.vod_remarks || h.remarks,
          routeName: route.name,
          routeIndex: ri,
          episodeName: ep.name,
          episodeIndex: ei,
        },
      };
      const resolved = await api.play(req);
      const resumeNote = resolved.startAt && resolved.startAt > 20 ? `，从 ${formatTime(resolved.startAt)} 继续` : '';
      showToast(`已在独立播放窗口打开：${req.meta.vodName} · ${ep.name}${resumeNote}`);
    } catch (e) {
      showToast(`继续播放失败：${cleanError(e)}`, 'error');
    } finally {
      setBusyId('');
    }
  };

  if (loading) {
    return (
      <div className="lib-loading">
        <Loader2 size={20} className="spin" /> 正在加载…
      </div>
    );
  }

  if (error) {
    return (
      <div className="empty-state">
        <div className="empty-title">加载失败</div>
        <div className="empty-desc">{error}</div>
        <div className="empty-actions">
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (mode === 'favorites') {
    if (!favorites.length) {
      return (
        <div className="empty-state">
          <Star size={40} />
          <div className="empty-title">还没有收藏</div>
          <div className="empty-desc">在影视详情页点击「收藏」，喜欢的影片就会出现在这里。</div>
        </div>
      );
    }
    return (
      <div className="library">
        <div className="library-head">
          <span className="library-count">共 {favorites.length} 部收藏</span>
        </div>
        <div className="video-grid">
          {favorites.map((f) => {
            const item: VideoItem = {
              vod_id: f.vodId,
              vod_name: f.vodName,
              vod_pic: f.vodPic,
              vod_remarks: f.remarks,
              type_name: f.typeName,
              sourceKey: f.siteKey,
              sourceName: f.siteName,
            };
            return (
              <div className="lib-card" key={f.id}>
                <VideoCard item={item} onClick={() => openFavorite(f)} />
                <button type="button" className="card-remove" onClick={() => void removeFavorite(f)} title="取消收藏">
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (!history.length) {
    return (
      <div className="empty-state">
        <History size={40} />
        <div className="empty-title">还没有播放记录</div>
        <div className="empty-desc">播放过的影片会自动记录观看进度，下次可以一键从上次的位置继续观看。</div>
      </div>
    );
  }

  return (
    <div className="library">
      <div className="library-head">
        <span className="library-count">共 {history.length} 条播放记录</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void clearHistory()}>
          <Trash2 size={14} /> 清空历史
        </button>
      </div>
      <div className="lib-list">
        {history.map((h) => {
          const percent = h.duration > 0 ? Math.min(100, Math.round((h.position / h.duration) * 100)) : 0;
          return (
            <div className="lib-row" key={h.id}>
              <button type="button" className="lib-row-poster" onClick={() => openHistory(h)} title="查看详情">
                <Poster pic={h.vodPic} name={h.vodName} />
              </button>
              <div className="lib-row-info">
                <button type="button" className="lib-row-title" onClick={() => openHistory(h)} title={h.vodName}>
                  {h.vodName}
                </button>
                <div className="lib-row-meta">
                  <span className="tag tag-dim">{h.siteName || h.siteKey}</span>
                  {h.routeName && <span className="tag">{h.routeName}</span>}
                  <span className="lib-episode">{h.episodeName}</span>
                </div>
                <ClampProgress position={h.position} duration={h.duration} />
                <div className="lib-row-progress">
                  <span>
                    看到 {formatTime(h.position)}
                    {h.duration > 0 ? ` / ${formatTime(h.duration)}` : ''}
                    {percent > 0 ? ` · ${percent}%` : ''}
                  </span>
                  <span>{formatDate(h.updatedAt)}</span>
                </div>
              </div>
              <div className="lib-row-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void resume(h)}
                  disabled={busyId === h.id}
                  title="从上次的进度继续播放"
                >
                  {busyId === h.id ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
                  继续播放
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => void removeHistory(h)} title="删除记录">
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
