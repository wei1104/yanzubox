import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Loader2, Play, Search, Star, X } from 'lucide-react';
import type { HistoryItem, PlayQueueContext, PlayRequest, VideoDetail, VideoItem } from '@shared/types';
import { api, cleanError, formatTime, sourceId } from '../api';
import Poster from './Poster';

export interface DetailTarget {
  siteKey: string;
  vodId: string;
  name: string;
  autoPlay?: boolean;
  sources?: Array<{ siteKey: string; siteName: string; item: VideoItem }>;
}

export function buildRequestFor(detail: VideoDetail, siteKey: string, ri: number, ei: number, startAt?: number): PlayRequest | null {
  const r = detail.routes[ri];
  const ep = r?.episodes[ei];
  if (!r || !ep) return null;
  return {
    siteKey,
    flag: r.name,
    episodeUrl: ep.url,
    startAt,
    meta: {
      vodId: String(detail.vod_id),
      vodName: detail.vod_name,
      vodPic: detail.vod_pic,
      remarks: detail.vod_remarks,
      routeName: r.name,
      routeIndex: ri,
      episodeName: ep.name,
      episodeIndex: ei,
    },
  };
}

interface DetailModalProps {
  target: DetailTarget;
  onClose: () => void;
  onPlay: (req: PlayRequest, queue?: PlayQueueContext) => Promise<boolean>;
  onSearchKeyword?: (keyword: string) => void;
  showToast: (text: string, kind?: 'info' | 'error') => void;
}

export default function DetailModal({
  target,
  onClose,
  onPlay,
  onSearchKeyword,
  showToast,
}: DetailModalProps): React.JSX.Element {
  const [activeSite, setActiveSite] = useState(target.siteKey);
  const [activeVod, setActiveVod] = useState(target.vodId);
  const [detail, setDetail] = useState<VideoDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [routeIndex, setRouteIndex] = useState(0);
  const [playingKey, setPlayingKey] = useState('');
  const [favorited, setFavorited] = useState(false);
  const [resume, setResume] = useState<HistoryItem | null>(null);
  const seq = useRef(0);
  const autoPlayedRef = useRef(false);
  const modalRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    autoPlayedRef.current = false;
    setActiveSite(target.siteKey);
    setActiveVod(target.vodId);
  }, [target]);

  const load = useCallback(async () => {
    const ticket = ++seq.current;
    setLoading(true);
    setError('');
    setDetail(null);
    setRouteIndex(0);
    setResume(null);
    try {
      const [d, fav, history] = await Promise.all([
        api.detail(activeSite, activeVod),
        api.favoritesIs(sourceId(activeSite, activeVod)).catch(() => false),
        api.historyList().catch(() => [] as HistoryItem[]),
      ]);
      if (ticket !== seq.current) return;
      setDetail(d);
      setFavorited(fav);
      const prev = history.find((h) => h.siteKey === activeSite && h.vodId === String(activeVod)) ?? null;
      setResume(prev);
      // 有观看记录时默认定位到上次的线路，方便继续观看
      if (prev && d.routes.length) {
        const ri = Math.min(d.routes.length - 1, Math.max(0, Number(prev.routeIndex) || 0));
        setRouteIndex(ri);
      }
      // Hero「立即播放」：详情就绪后直接起播（有历史则续播上次位置）
      if (target.autoPlay && !autoPlayedRef.current && d.routes.length) {
        autoPlayedRef.current = true;
        const ri = prev ? Math.min(d.routes.length - 1, Math.max(0, Number(prev.routeIndex) || 0)) : 0;
        const eps = d.routes[ri]?.episodes ?? [];
        let ei = prev ? Math.min(eps.length - 1, Math.max(0, Number(prev.episodeIndex) || 0)) : 0;
        if (prev && eps.length) {
          const byName = eps.findIndex((e) => e.name === prev.episodeName);
          if (byName >= 0) ei = byName;
        }
        const candidates: Array<[number, number, number | undefined]> = [];
        if (eps.length) candidates.push([ri, ei, prev && prev.position > 5 ? prev.position : undefined]);
        for (let rIdx = 0; rIdx < Math.min(3, d.routes.length); rIdx++) {
          const key = `${rIdx}-0`;
          if (!candidates.some(([a, b]) => `${a}-${b}` === key) && d.routes[rIdx].episodes.length) {
            candidates.push([rIdx, 0, undefined]);
          }
        }
        void (async () => {
          for (const [cRi, cEi, cPos] of candidates) {
            if (ticket !== seq.current) return;
            const ok = await playAtWithData(d, cRi, cEi, cPos);
            if (ok) break;
          }
        })();
      }
    } catch (e) {
      if (ticket === seq.current) setError(cleanError(e));
    } finally {
      if (ticket === seq.current) setLoading(false);
    }
  }, [activeSite, activeVod, target.autoPlay]);

  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const routes = detail?.routes ?? [];
  const route = routes[Math.min(routeIndex, Math.max(0, routes.length - 1))] ?? null;

  const playAtWithData = async (
    targetDetail: VideoDetail,
    ri: number,
    ei: number,
    startAt?: number,
  ): Promise<boolean> => {
    const req = buildRequestFor(targetDetail, activeSite, ri, ei, startAt);
    if (!req) return false;
    const key = `${ri}-${ei}`;
    setPlayingKey(key);
    try {
      const ok = await onPlay(req, { detail: targetDetail, siteKey: activeSite, routeIndex: ri, episodeIndex: ei });
      if (ok) {
        setResume({
          id: sourceId(activeSite, activeVod),
          siteKey: activeSite,
          siteName: targetDetail.sourceName ?? '',
          vodId: String(activeVod),
          vodName: targetDetail.vod_name ?? '',
          routeName: req.meta.routeName,
          routeIndex: ri,
          episodeName: req.meta.episodeName,
          episodeIndex: ei,
          position: startAt ?? 0,
          duration: 0,
          updatedAt: Date.now(),
        });
      }
      return ok;
    } finally {
      setPlayingKey('');
    }
  };

  const playAt = async (ri: number, ei: number, startAt?: number): Promise<boolean> => {
    if (!detail) return false;
    return playAtWithData(detail, ri, ei, startAt);
  };

  const resumePlay = async (): Promise<void> => {
    if (!detail || !resume || !detail.routes.length) return;
    const ri = Math.min(detail.routes.length - 1, Math.max(0, Number(resume.routeIndex) || 0));
    const eps = detail.routes[ri]?.episodes ?? [];
    if (!eps.length) return;
    let ei = Math.min(eps.length - 1, Math.max(0, Number(resume.episodeIndex) || 0));
    const byName = eps.findIndex((e) => e.name === resume.episodeName);
    if (byName >= 0) ei = byName;
    await playAt(ri, ei, resume.position > 5 ? resume.position : undefined);
  };

  const toggleFavorite = async (): Promise<void> => {
    if (!detail) return;
    try {
      const res = await api.favoritesToggle({
        id: sourceId(activeSite, String(detail.vod_id)),
        siteKey: activeSite,
        siteName: detail.sourceName ?? '',
        vodId: String(detail.vod_id),
        vodName: detail.vod_name,
        vodPic: detail.vod_pic,
        remarks: detail.vod_remarks,
        typeName: detail.type_name,
        addedAt: Date.now(),
      });
      setFavorited(res.favorited);
      showToast(res.favorited ? '已加入收藏' : '已取消收藏');
    } catch (e) {
      showToast(`收藏操作失败：${cleanError(e)}`, 'error');
    }
  };

  const sources = target.sources && target.sources.length > 1 ? target.sources : null;
  const resumePercent = resume && resume.duration > 0 ? Math.min(100, Math.round((resume.position / resume.duration) * 100)) : 0;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" ref={modalRef} role="dialog" aria-modal="true">
        <button type="button" className="modal-close" onClick={onClose} title="关闭（Esc）">
          <X size={20} />
        </button>

        {loading ? (
          <div className="modal-loading">
            <Loader2 size={26} className="spin" />
            <span>正在获取剧集列表与播放线路…</span>
          </div>
        ) : error ? (
          <div className="modal-error">
            <AlertTriangle size={34} />
            <div className="error-box-text">{error}</div>
            <div className="empty-actions">
              {target.name && onSearchKeyword && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    const kw = target.name.trim();
                    onClose();
                    if (kw) onSearchKeyword(kw);
                  }}
                >
                  <Search size={15} /> 在可播放源中搜索同名影片
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={() => void load()}>
                重试
              </button>
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                返回
              </button>
            </div>
          </div>
        ) : detail ? (
          <div className="detail">
            <div className="detail-head">
              <div className="detail-poster">
                <Poster pic={detail.vod_pic} name={detail.vod_name} />
              </div>
              <div className="detail-info">
                <h2 className="detail-title">{detail.vod_name}</h2>
                <div className="detail-tags">
                  {detail.vod_remarks && <span className="tag tag-accent">{detail.vod_remarks}</span>}
                  {detail.vod_year && <span className="tag">{detail.vod_year}</span>}
                  {detail.vod_area && <span className="tag">{detail.vod_area}</span>}
                  {detail.type_name && <span className="tag">{detail.type_name}</span>}
                  {detail.sourceName && <span className="tag tag-dim">来源：{detail.sourceName}</span>}
                </div>
                {(detail.vod_director || detail.vod_actor) && (
                  <div className="detail-credits">
                    {detail.vod_director && (
                      <div>
                        <span className="credit-label">导演</span>
                        {detail.vod_director.replace(/\[[^\]]*\]/g, '')}
                      </div>
                    )}
                    {detail.vod_actor && (
                      <div>
                        <span className="credit-label">主演</span>
                        {detail.vod_actor.replace(/\[[^\]]*\]/g, '')}
                      </div>
                    )}
                  </div>
                )}
                {detail.vod_content && <p className="detail-desc">{detail.vod_content}</p>}
                <div className="detail-actions">
                  {resume && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void resumePlay()}
                      disabled={Boolean(playingKey)}
                    >
                      {playingKey === 'resume' ? <Loader2 size={15} className="spin" /> : <Play size={15} />}
                      继续播放 · {resume.episodeName}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn ${favorited ? 'btn-accent-outline' : 'btn-ghost'}`}
                    onClick={() => void toggleFavorite()}
                  >
                    <Star size={15} fill={favorited ? 'currentColor' : 'none'} />
                    {favorited ? '已收藏' : '收藏'}
                  </button>
                </div>
                {resume && (
                  <div className="resume-line">
                    上次看到 <b>{resume.routeName ? `${resume.routeName} · ` : ''}{resume.episodeName}</b>，进度{' '}
                    {formatTime(resume.position)}
                    {resume.duration > 0 ? ` / ${formatTime(resume.duration)}` : ''}
                    {resumePercent > 0 ? `（${resumePercent}%）` : ''}
                  </div>
                )}
              </div>
            </div>

            {sources && (
              <div className="detail-section">
                <div className="section-label">切换来源</div>
                <div className="source-tabs">
                  {sources.map((s) => {
                    const active = s.siteKey === activeSite && String(s.item.vod_id) === String(activeVod);
                    return (
                      <button
                        key={`${s.siteKey}-${s.item.vod_id}`}
                        type="button"
                        className={`source-tab ${active ? 'active' : ''}`}
                        onClick={() => {
                          setActiveSite(s.siteKey);
                          setActiveVod(s.item.vod_id);
                        }}
                      >
                        {s.siteName}
                        {s.item.vod_remarks ? ` · ${s.item.vod_remarks}` : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {routes.length === 0 ? (
              <div className="detail-section">
                <div className="error-box">
                  <AlertTriangle size={18} />
                  <div className="error-box-text">该影片在详情接口里没有返回可播放的线路。</div>
                </div>
              </div>
            ) : (
              <>
                <div className="detail-section">
                  <div className="section-label">播放线路（{routes.length}）</div>
                  <div className="route-tabs">
                    {routes.map((r, i) => (
                      <button
                        key={`${r.name}-${i}`}
                        type="button"
                        className={`route-tab ${i === routeIndex ? 'active' : ''}`}
                        onClick={() => setRouteIndex(i)}
                        title={r.note ? `${r.name} · ${r.note}` : r.name}
                      >
                        {r.name}
                        <span className="route-tab-count">{r.episodes.length}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {route && (
                  <div className="detail-section">
                    <div className="section-label">
                      选集（{route.episodes.length} 集）
                      {route.note && <span className="section-note">{route.note}</span>}
                    </div>
                    <div className="episode-grid">
                      {route.episodes.map((ep, i) => {
                        const key = `${routeIndex}-${i}`;
                        const isResumeEp =
                          resume && resume.episodeName === ep.name && (Number(resume.routeIndex) || 0) === routeIndex;
                        const isPlaying = playingKey === key;
                        return (
                          <button
                            key={`${ep.name}-${i}`}
                            type="button"
                            className={`episode-btn ${isResumeEp ? 'resume' : ''}`}
                            disabled={Boolean(playingKey)}
                            onClick={() => void playAt(routeIndex, i)}
                            title={ep.name}
                          >
                            {isPlaying && <Loader2 size={13} className="spin" />}
                            <span>{ep.name}</span>
                            {isResumeEp && <Play size={12} />}
                          </button>
                        );
                      })}
                    </div>
                    {playingKey && (
                      <div className="detail-playing-tip">
                        <Loader2 size={14} className="spin" /> 正在解析播放地址并打开独立播放窗口…
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            <div className="detail-foot">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                <ArrowLeft size={15} /> 返回
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
