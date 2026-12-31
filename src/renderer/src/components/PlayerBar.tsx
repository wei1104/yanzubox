import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AudioLines,
  Camera,
  Check,
  ListVideo,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Pin,
  Play,
  RotateCcw,
  ShieldCheck,
  RotateCw,
  SkipBack,
  SkipForward,
  Subtitles,
  Tv,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { PlayerState, PlayQueueContext } from '@shared/types';
import {
  BUFFER_PRESETS,
  formatBitrate,
  formatNetworkSpeed,
  formatResolutionShort,
  parseAspectRatio,
  type BufferPresetKey,
} from '@shared/player-format';
import { api, cleanError, formatTime } from '../api';

export interface PlayerBarProps {
  player: PlayerState;
  queue?: PlayQueueContext | null;
  autoNext?: boolean;
  onAutoNextChange?: (value: boolean) => void;
  onSelectEpisode?: (routeIndex: number, episodeIndex: number) => void;
  onStepEpisode?: (delta: number) => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  /** 内嵌播放时主窗口是否处于全屏（覆盖任务栏） */
  fullscreen?: boolean;
  /** 内嵌播放时切换主窗口全屏 */
  onToggleFullscreen?: () => void;
  showToast: (text: string, kind?: 'info' | 'error') => void;
}

type PopKey = 'episodes' | 'speed' | 'audio' | 'sub' | 'aspect' | 'smart' | null;

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const ASPECTS: Array<{ value: string; label: string }> = [
  { value: 'no', label: '原始比例' },
  { value: '16:9', label: '16:9 宽屏' },
  { value: '4:3', label: '4:3 标屏' },
  { value: '2.35:1', label: '2.35:1 电影宽幅' },
  { value: '1.85:1', label: '1.85:1' },
];

export default function PlayerBar({
  player,
  queue,
  autoNext = true,
  onAutoNextChange,
  onSelectEpisode,
  onStepEpisode,
  hasPrev = false,
  hasNext = false,
  fullscreen = false,
  onToggleFullscreen,
  showToast,
}: PlayerBarProps): React.JSX.Element {
  const [volume, setVolume] = useState(player.volume);
  const [seekDrag, setSeekDrag] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState(0);
  const [showRemain, setShowRemain] = useState(false);
  const [pop, setPop] = useState<PopKey>(null);
  const [epTab, setEpTab] = useState<number>(queue?.routeIndex ?? 0);
  const [posterOk, setPosterOk] = useState(true);
  const [bufPreset, setBufPreset] = useState<string>('balanced');
  const [bufCustom, setBufCustom] = useState(2);
  const seekRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [barHidden, setBarHidden] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  // 内嵌播放时控制栏自动隐藏：鼠标静止数秒后收起，移动鼠标 / 点击 / 按键立即唤醒。
  // 隐藏只改透明度与交互（不位移），保证视频宿主窗口的区域矩形保持稳定、不反复缩放画面。
  const embedded = Boolean(player.embedded);
  const autoHideEnabled =
    embedded && player.playing && !player.paused && !player.error && pop === null && seekDrag === null;

  useEffect(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (!autoHideEnabled) {
      setBarHidden(false);
      return;
    }
    let disposed = false;
    let lastWake = 0;
    const arm = (delay = 3000): void => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = window.setTimeout(() => {
        if (disposed) return;
        // 鼠标停在控制栏上时暂不隐藏
        if (barRef.current && barRef.current.matches(':hover')) {
          arm(1200);
          return;
        }
        setBarHidden(true);
      }, delay);
    };
    const wake = (): void => {
      if (disposed) return;
      const now = Date.now();
      if (now - lastWake < 80) return;
      lastWake = now;
      setBarHidden(false);
      arm();
    };
    arm();
    window.addEventListener('mousemove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    // 鼠标落在 mpv 视频子窗口上时由主进程轮询光标位置后转发活动事件
    const offActivity = api.onPlayerActivity(wake);
    return () => {
      disposed = true;
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      window.removeEventListener('mousemove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
      offActivity();
    };
  }, [autoHideEnabled]);

  useEffect(() => {
    setVolume(player.volume);
  }, [player.volume]);

  useEffect(() => {
    setSeekDrag(null);
    setEpTab(queue?.routeIndex ?? 0);
  }, [player.vodId, player.episodeName, queue?.routeIndex]);

  useEffect(() => {
    setPosterOk(true);
  }, [player.vodPic]);

  useEffect(() => {
    if (pop !== 'smart') return;
    api.getSettings().then((s) => {
      setBufPreset(s.bufferPreset || 'balanced');
      setBufCustom(Number(s.bufferWaitSecs) || 2);
    }).catch(() => undefined);
  }, [pop]);

  useEffect(() => {
    if (!pop) return;
    const onDown = (e: MouseEvent): void => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setPop(null);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPop(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [pop]);

  // 拖动自定义进度条
  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      if (!draggingRef.current || !seekRef.current) return;
      const dur = player.duration;
      if (dur <= 0) return;
      const rect = seekRef.current.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      setSeekDrag(ratio * dur);
    };
    const onUp = (e: PointerEvent): void => {
      if (!draggingRef.current || !seekRef.current) return;
      draggingRef.current = false;
      const dur = player.duration;
      const rect = seekRef.current.getBoundingClientRect();
      const ratio = dur > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0;
      if (dur > 0) run({ type: 'seek', value: Math.round(ratio * dur) });
      setSeekDrag(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.duration]);

  const run = (cmd: { type: string; value?: number | boolean | string | null }): void => {
    api.playerCommand(cmd).catch((e) => showToast(cleanError(e), 'error'));
  };

  const togglePop = (key: Exclude<PopKey, null>): void => {
    if (key === 'episodes') setEpTab(queue?.routeIndex ?? 0);
    setPop((prev) => (prev === key ? null : key));
  };

  const tracks = player.tracks ?? [];
  const audioTracks = useMemo(() => tracks.filter((t) => t.type === 'audio'), [tracks]);
  const subTracks = useMemo(() => tracks.filter((t) => t.type === 'sub'), [tracks]);
  const hasSubSelected = subTracks.some((t) => t.selected);

  const title = player.vodName
    ? `${player.vodName}${player.episodeName ? ` · ${player.episodeName}` : ''}`
    : player.title || '未命名视频';
  const duration = player.duration > 0 ? player.duration : 0;
  const displayPos = seekDrag ?? player.position;
  const percent = duration > 0 ? Math.min(100, Math.max(0, (displayPos / duration) * 100)) : 0;
  const bufferedPct =
    duration > 0 && player.bufferedEnd ? Math.min(100, Math.max(percent, (player.bufferedEnd / duration) * 100)) : percent;

  const status = player.error
    ? '播放异常'
    : player.buffering
      ? '缓冲中…'
      : player.paused
        ? '已暂停'
        : player.playing
          ? '播放中'
          : '准备中';

  const hwActive = Boolean(player.hwdec && player.hwdec !== 'no');
  const resBadge = formatResolutionShort(player.width, player.height);
  const netSpeed = formatNetworkSpeed(player.networkSpeed);
  const bitrate = formatBitrate(player.videoBitrate);
  const codecText = [player.videoCodec, player.fps && player.fps >= 10 ? `${Math.round(player.fps)}FPS` : '']
    .filter(Boolean)
    .join(' ');
  const routes = queue?.detail.routes ?? [];
  const activeRouteIndex = Math.min(Math.max(0, epTab), Math.max(0, routes.length - 1));
  const activeRoute = routes[activeRouteIndex];

  return (
    <div ref={barRef} className={`player-bar pb-bar ${player.error ? 'has-error' : ''}${barHidden && autoHideEnabled ? ' auto-hidden' : ''}`}>
      {/* 进度条 */}
      <div className="pb-seek-row">
        <span className="pb-time">{formatTime(displayPos)}</span>
        <div
          ref={seekRef}
          className={`pb-seek ${seekDrag != null ? 'dragging' : ''} ${duration ? '' : 'disabled'}`}
          onPointerDown={(e) => {
            if (duration <= 0 || e.button !== 0) return;
            e.preventDefault();
            draggingRef.current = true;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setSeekDrag(ratio * duration);
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setHoverTime(ratio * (duration || 0));
            setHoverX(ratio * 100);
          }}
          onPointerLeave={() => setHoverTime(null)}
          role="slider"
          aria-label="播放进度"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(displayPos)}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') run({ type: 'seekRelative', value: 5 });
            else if (e.key === 'ArrowLeft') run({ type: 'seekRelative', value: -5 });
          }}
        >
          <div className="pb-seek-track">
            <div className="pb-seek-cache" style={{ width: `${bufferedPct}%` }} />
            <div className="pb-seek-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="pb-seek-thumb" style={{ left: `${percent}%` }} />
          {hoverTime != null && duration > 0 && seekDrag == null && (
            <div className="pb-seek-tip" style={{ left: `${hoverX}%` }}>
              {formatTime(hoverTime)}
            </div>
          )}
        </div>
        <button
          type="button"
          className="pb-time pb-time-toggle"
          onClick={() => setShowRemain((v) => !v)}
          title="点击切换 总时长 / 剩余时间"
        >
          {showRemain && duration > 0 ? `-${formatTime(Math.max(0, duration - displayPos))}` : formatTime(duration)}
        </button>
      </div>

      <div className="pb-main">
        {/* 左：封面 + 标题 + 实时画质徽标 */}
        <div className="pb-info">
          {player.vodPic && posterOk ? (
            <img className="pb-poster" src={player.vodPic} alt="" onError={() => setPosterOk(false)} />
          ) : (
            <div className="pb-poster pb-poster-fallback">
              <Tv size={18} />
            </div>
          )}
          <div className="pb-info-text">
            <div className="player-title" title={title}>
              {title}
            </div>
            {player.error ? (
              <div className="player-status error" title={player.error}>
                <AlertTriangle size={12} /> <span className="pb-err-text">{player.error}</span>
              </div>
            ) : (
              <div className="pb-badges">
                <span className={`pb-badge ${player.playing ? 'is-ok' : ''}`}>
                  <i className={`pb-dot ${player.playing ? 'on' : ''}`} />
                  {status}
                </span>
                {player.width && (
                  <span className="pb-badge hw">{hwActive ? '硬解' : '软解'}</span>
                )}
                {resBadge && <span className="pb-badge res">{resBadge}</span>}
                {player.hdrType && player.hdrType !== 'SDR' && (
                  <span className="pb-badge hdr">{player.hdrType}</span>
                )}
                {codecText && <span className="pb-badge muted">{codecText}</span>}
                {player.audioCodec && <span className="pb-badge muted">{player.audioCodec}</span>}
                {bitrate && <span className="pb-badge dim">码率 {bitrate}</span>}
                {netSpeed && <span className="pb-badge net">网络 {netSpeed}</span>}
                {player.cdnProxied && (
                  <span className="pb-badge net" title="已通过本地 CDN/DNS 优选加速">CDN加速</span>
                )}
                {player.adScanning && (
                  <span className="pb-badge muted" title="后台正在离线识别剧集画面中是否有博彩或卖货推广广告">
                    <Loader2 size={10} className="spin" style={{ marginRight: 3 }} /> 去广告检测
                  </span>
                )}
                {player.adSkip && (
                  <button
                    type="button"
                    className="pb-badge pb-badge-action ad-skip"
                    title={`已从 ${Math.round(player.adSkip.from)}s 跳到 ${Math.round(player.adSkip.to)}s，点击撤销`}
                    onClick={() => api.adSkipUndo().catch(() => undefined)}
                  >
                    已跳过广告 · 撤销
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 中：选集 + 上下集 + 快退/播放/快进 */}
        <div className="pb-center">
          <div className="pb-tool-wrap">
            <button
              type="button"
              className={`pb-pill-btn ${pop === 'episodes' ? 'active' : ''} ${queue ? 'has-queue' : ''}`}
              onClick={() => togglePop('episodes')}
              title="选集与切换线路"
            >
              <ListVideo size={16} />
              <span>选集</span>
            </button>
            {pop === 'episodes' && (
              <div className="pb-pop pb-pop-episodes">
                <div className="pb-pop-head">
                  <span>选集{queue ? ` · 共 ${routes.reduce((s, r) => s + r.episodes.length, 0)} 集` : ''}</span>
                  <label className="pb-switch-label">
                    <input
                      type="checkbox"
                      checked={autoNext}
                      onChange={(e) => onAutoNextChange?.(e.target.checked)}
                    />
                    <span>自动连播</span>
                  </label>
                </div>
                {queue && routes.length ? (
                  <>
                    {routes.length > 1 && (
                      <div className="pb-route-tabs">
                        {routes.map((r, i) => (
                          <button
                            key={`${r.name}-${i}`}
                            type="button"
                            className={`pb-route-tab ${i === activeRouteIndex ? 'active' : ''}`}
                            onClick={() => setEpTab(i)}
                          >
                            {r.name || `线路 ${i + 1}`}
                            {i === queue.routeIndex && <span className="pb-route-dot" />}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="pb-ep-grid">
                      {(activeRoute?.episodes ?? []).map((ep, ei) => {
                        const isCurrent =
                          activeRouteIndex === queue.routeIndex && ei === queue.episodeIndex;
                        return (
                          <button
                            key={`${ep.url}-${ei}`}
                            type="button"
                            className={`pb-ep-btn ${isCurrent ? 'active' : ''}`}
                            onClick={() => {
                              onSelectEpisode?.(activeRouteIndex, ei);
                              setPop(null);
                            }}
                            title={ep.name}
                          >
                            {ep.name}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="pb-pop-empty">
                    当前为单集、直播或未关联剧集详情。
                    <br />
                    从影片详情页播放后可在此选集与切换线路。
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            className="pb-icon-btn"
            disabled={!hasPrev}
            onClick={() => onStepEpisode?.(-1)}
            title="上一集 (PgUp)"
          >
            <SkipBack size={17} />
          </button>
          <button
            type="button"
            className="pb-icon-btn"
            onClick={() => run({ type: 'seekRelative', value: -10 })}
            title="后退 10 秒"
          >
            <RotateCcw size={17} />
          </button>
          <button
            type="button"
            className="pb-play-btn"
            onClick={() => run({ type: 'togglePause' })}
            title={player.paused ? '继续播放' : '暂停'}
          >
            {player.buffering ? (
              <Loader2 size={21} className="spin" />
            ) : player.paused ? (
              <Play size={20} fill="currentColor" />
            ) : (
              <Pause size={20} fill="currentColor" />
            )}
          </button>
          <button
            type="button"
            className="pb-icon-btn"
            onClick={() => run({ type: 'seekRelative', value: 10 })}
            title="前进 10 秒"
          >
            <RotateCw size={17} />
          </button>
          <button
            type="button"
            className="pb-icon-btn"
            disabled={!hasNext}
            onClick={() => onStepEpisode?.(1)}
            title="下一集 (PgDn)"
          >
            <SkipForward size={17} />
          </button>
        </div>

        {/* 右：音量、倍速、音轨、字幕、画面、截图、置顶、全屏、关闭 */}
        <div className="pb-right">
          <div className="pb-vol-group">
            <button
              type="button"
              className="pb-icon-btn"
              onClick={() => run({ type: 'mute' })}
              title={player.muted ? '取消静音' : '静音'}
            >
              {player.muted || volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
            </button>
            <input
              className="pb-vol-range"
              type="range"
              min={0}
              max={100}
              step={1}
              value={player.muted ? 0 : volume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                if (player.muted && v > 0) run({ type: 'mute' });
                run({ type: 'volume', value: v });
              }}
              aria-label="音量"
            />
          </div>

          <div className="pb-tool-wrap">
            <button
              type="button"
              className={`pb-text-btn ${pop === 'speed' || Math.abs(player.speed - 1) > 0.01 ? 'active' : ''}`}
              onClick={() => togglePop('speed')}
              title="播放速度"
            >
              {Number(player.speed.toFixed(2))}x
            </button>
            {pop === 'speed' && (
              <div className="pb-pop pb-pop-small">
                <div className="pb-pop-title">播放速度</div>
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`pb-menu-item ${Math.abs(player.speed - s) < 0.01 ? 'active' : ''}`}
                    onClick={() => {
                      run({ type: 'speed', value: s });
                      setPop(null);
                    }}
                  >
                    <span>{s === 1 ? '1.0x 原速' : `${s}x`}</span>
                    {Math.abs(player.speed - s) < 0.01 && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {audioTracks.length > 0 && (
            <div className="pb-tool-wrap">
              <button
                type="button"
                className={`pb-icon-btn ${pop === 'audio' ? 'active' : ''}`}
                onClick={() => togglePop('audio')}
                title="音轨选择"
              >
                <AudioLines size={17} />
              </button>
              {pop === 'audio' && (
                <div className="pb-pop pb-pop-menu">
                  <div className="pb-pop-title">音轨</div>
                  {audioTracks.map((t, idx) => (
                    <button
                      key={`${t.id}-${idx}`}
                      type="button"
                      className={`pb-menu-item ${t.selected ? 'active' : ''}`}
                      onClick={() => {
                        run({ type: 'audioTrack', value: t.id });
                        setPop(null);
                      }}
                    >
                      <span>{t.label}</span>
                      {t.selected && <Check size={14} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="pb-tool-wrap">
            <button
              type="button"
              className={`pb-icon-btn ${pop === 'sub' ? 'active' : ''} ${hasSubSelected ? 'has-dot' : ''}`}
              onClick={() => togglePop('sub')}
              title="字幕与字幕延迟"
            >
              <Subtitles size={17} />
            </button>
            {pop === 'sub' && (
              <div className="pb-pop pb-pop-menu">
                <div className="pb-pop-title">字幕</div>
                <button
                  type="button"
                  className={`pb-menu-item ${!hasSubSelected ? 'active' : ''}`}
                  onClick={() => run({ type: 'subTrack', value: 'off' })}
                >
                  <span>关闭字幕</span>
                  {!hasSubSelected && <Check size={14} />}
                </button>
                {subTracks.map((t, idx) => (
                  <button
                    key={`${t.id}-${idx}`}
                    type="button"
                    className={`pb-menu-item ${t.selected ? 'active' : ''}`}
                    onClick={() => run({ type: 'subTrack', value: t.id })}
                  >
                    <span>{t.label}</span>
                    {t.selected && <Check size={14} />}
                  </button>
                ))}
                <div className="pb-pop-divider" />
                <div className="pb-subdelay-row">
                  <span>字幕延迟</span>
                  <div className="pb-stepper">
                    <button type="button" onClick={() => run({ type: 'subDelayOffset', value: -0.1 })}>
                      -
                    </button>
                    <span>{(player.subDelay ?? 0).toFixed(1)}s</span>
                    <button type="button" onClick={() => run({ type: 'subDelayOffset', value: 0.1 })}>
                      +
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="pb-tool-wrap">
            <button
              type="button"
              className={`pb-icon-btn ${pop === 'aspect' ? 'active' : ''}`}
              onClick={() => togglePop('aspect')}
              title="画面比例与循环"
            >
              <Monitor size={16} />
            </button>
            {pop === 'aspect' && (
              <div className="pb-pop pb-pop-menu">
                <div className="pb-pop-title">画面比例</div>
                {ASPECTS.map((a) => {
                  const curNum = parseAspectRatio(player.aspectOverride);
                  const aNum = parseAspectRatio(a.value);
                  const active =
                    curNum == null && aNum == null ? true : curNum != null && aNum != null && Math.abs(curNum - aNum) < 0.01;
                  return (
                    <button
                      key={a.value}
                      type="button"
                      className={`pb-menu-item ${active ? 'active' : ''}`}
                      onClick={() => run({ type: 'aspect', value: a.value })}
                    >
                      <span>{a.label}</span>
                      {active && <Check size={14} />}
                    </button>
                  );
                })}
                <div className="pb-pop-divider" />
                <button
                  type="button"
                  className={`pb-menu-item ${player.loopFile ? 'active' : ''}`}
                  onClick={() => run({ type: 'loopFile', value: !player.loopFile })}
                >
                  <span>单集循环播放</span>
                  {player.loopFile && <Check size={14} />}
                </button>
              </div>
            )}
          </div>

          <div className="pb-tool-wrap">
            <button
              type="button"
              className={`pb-icon-btn ${pop === 'smart' || Boolean(player.adSkip) ? 'active' : ''}`}
              onClick={() => togglePop('smart')}
              title="缓冲调节 / 广告跳过撤销"
            >
              <ShieldCheck size={16} />
            </button>
            {pop === 'smart' && (
              <div className="pb-pop pb-pop-menu" style={{ width: 290 }}>
                <div className="pb-pop-title">播放增强 · 缓冲调节</div>
                {player.adSkip && (
                  <>
                    <button
                      type="button"
                      className="pb-menu-item"
                      onClick={() => { api.adSkipUndo().catch(() => undefined); }}
                    >
                      <span>撤销上次广告跳过（回到 {Math.round(player.adSkip.from)}s）</span>
                    </button>
                    <div className="pb-pop-divider" />
                  </>
                )}
                <div className="pb-pop-title">卡顿缓冲时间（立即生效）</div>
                <div className="pb-buf-grid">
                  {(Object.keys(BUFFER_PRESETS) as BufferPresetKey[]).map((k) => {
                    const p = BUFFER_PRESETS[k];
                    const active = bufPreset !== 'custom' && bufPreset === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        className={`pb-buf-btn ${active ? 'active' : ''}`}
                        onClick={() => {
                          setBufPreset(k);
                          api.updateSettings({ bufferPreset: k, bufferWaitSecs: p.wait })
                            .then(() => showToast(`缓冲已切换为「${p.label}」${p.wait}s`))
                            .catch(() => undefined);
                        }}
                      >
                        <span>{p.label}</span>
                        <small>{p.wait}s</small>
                      </button>
                    );
                  })}
                </div>
                <div className="pb-subdelay-row">
                  <span>自定义 {bufCustom}s</span>
                  <input
                    type="range"
                    min={0.5}
                    max={20}
                    step={0.5}
                    className="pb-vol-range"
                    value={bufCustom}
                    onChange={(e) => setBufCustom(Number(e.target.value))}
                    onMouseUp={() => {
                      api.updateSettings({ bufferPreset: 'custom', bufferWaitSecs: bufCustom }).catch(() => undefined);
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="pb-icon-btn"
            title="保存当前画面截图"
            onClick={() => {
              api
                .playerScreenshot()
                .then((p) => showToast(`截图已保存：${p}`))
                .catch((e) => showToast(`截图失败：${cleanError(e)}`, 'error'));
            }}
          >
            <Camera size={16} />
          </button>
          {!player.embedded && (
            <>
              <button
                type="button"
                className={`pb-icon-btn ${player.ontop ? 'active' : ''}`}
                title={player.ontop ? '取消播放窗口置顶' : '播放窗口置顶'}
                onClick={() => run({ type: 'ontop', value: !player.ontop })}
              >
                <Pin size={16} />
              </button>
              <button
                type="button"
                className="pb-icon-btn"
                onClick={() => run({ type: 'fullscreen', value: !player.fullscreen })}
                title={player.fullscreen ? '退出全屏' : '全屏播放'}
              >
                {player.fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>
            </>
          )}
          {player.embedded && (
            <button
              type="button"
              className={`pb-icon-btn ${fullscreen ? 'active' : ''}`}
              onClick={() => {
                setPop(null);
                onToggleFullscreen?.();
              }}
              title={fullscreen ? '退出全屏（Esc）' : '全屏播放（覆盖任务栏）'}
            >
              {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          )}
          <button
            type="button"
            className="pb-icon-btn close"
            onClick={() => {
              setPop(null);
              run({ type: 'stop' });
            }}
            title={player.embedded ? '停止内嵌播放' : '停止并关闭播放窗口'}
          >
            <X size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}
