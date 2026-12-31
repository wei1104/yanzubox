import { useCallback, useEffect, useState } from 'react';
import { FolderOpen, Gauge, Globe, Loader2, MonitorPlay, RefreshCw, ShieldCheck, Trash2, Zap } from 'lucide-react';
import type { AcceleratorStats, IntroOutroItem, PlayerMode, Settings } from '@shared/types';
import { BUFFER_PRESETS, resolveBufferConfig, type BufferPresetKey } from '@shared/player-format';
import { api, cleanError, formatDate, formatTime } from '../api';

const PRESET_KEYS = Object.keys(BUFFER_PRESETS) as BufferPresetKey[];
const PLAYER_MODES: Array<{ key: PlayerMode; name: string; desc: string }> = [
  { key: 'embed', name: '软件内嵌播放', desc: '视频画面嵌在主窗口中间，不弹独立窗口' },
  { key: 'window', name: '独立窗口播放', desc: '使用内置 mpv 独立窗口（默认）' },
  { key: 'custom', name: '自选外部播放器', desc: '调用 PotPlayer / VLC / 其他 exe' },
];

export default function SmartPlaybackPanel({
  showToast,
}: {
  showToast: (text: string, kind?: 'info' | 'error') => void;
}): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [introOutro, setIntroOutro] = useState<IntroOutroItem[]>([]);
  const [accel, setAccel] = useState<AcceleratorStats | null>(null);
  const [accelLoading, setAccelLoading] = useState(false);
  const [sliderVal, setSliderVal] = useState(2);
  const [customArgs, setCustomArgs] = useState('{url}');

  const loadAccel = useCallback(async () => {
    setAccelLoading(true);
    try {
      setAccel(await api.accelStats());
    } catch {
      // 状态展示失败不影响设置
    } finally {
      setAccelLoading(false);
    }
  }, []);

  useEffect(() => {
    api.getSettings().then((s) => {
      setSettings(s);
      setSliderVal(Number(s.bufferWaitSecs) || resolveBufferConfig(s.bufferPreset).wait);
      setCustomArgs(s.customPlayerArgs || '{url}');
    }).catch(() => undefined);
    api.introOutroList().then(setIntroOutro).catch(() => undefined);
    void loadAccel();
  }, [loadAccel]);

  const pickCustomPlayer = async (): Promise<void> => {
    try {
      const picked = await api.pickCustomPlayer();
      if (!picked) return;
      await patchSettings(
        { customPlayerPath: picked, playerMode: 'custom' },
        `已选择外部播放器并切换为「自选外部播放器」：${picked.split(/[\\/]/).pop() || picked}`,
      );
    } catch (e) {
      showToast(`选择播放器失败：${cleanError(e)}`, 'error');
    }
  };

  const patchSettings = async (patch: Partial<Settings>, toastMsg?: string): Promise<void> => {
    try {
      const next = await api.updateSettings(patch);
      setSettings(next);
      if (toastMsg) showToast(toastMsg);
    } catch (e) {
      showToast(`保存失败：${cleanError(e)}`, 'error');
    }
  };

  const clearIntroOutro = async (key?: string): Promise<void> => {
    try {
      setIntroOutro(await api.introOutroClear(key));
      showToast(key ? '已删除该剧的片头片尾设置' : '已清空全部片头片尾设置');
    } catch (e) {
      showToast(`操作失败：${cleanError(e)}`, 'error');
    }
  };

  const resolvedBuf = resolveBufferConfig(settings?.bufferPreset, settings?.bufferWaitSecs);

  return (
    <>
      <section className="panel" id="player-mode-panel">
        <div className="panel-title">
          <MonitorPlay size={17} /> 播放方式与播放器
        </div>
        <div className="sp-sub-label">选择点击播放后在哪里播放（保存后下一次播放立即按新方式执行）</div>
        <div className="sp-buffer-grid sp-mode-grid">
          {PLAYER_MODES.map((m) => {
            const active = (settings?.playerMode || 'window') === m.key;
            return (
              <button
                key={m.key}
                type="button"
                className={`sp-buf-card ${active ? 'active' : ''}`}
                disabled={!settings}
                onClick={() => {
                  if (m.key === 'custom' && !String(settings?.customPlayerPath || '').trim()) {
                    showToast('请先在下方选择外部播放器 exe 文件', 'error');
                    return;
                  }
                  void patchSettings({ playerMode: m.key }, `播放方式已切换为「${m.name}」`);
                }}
              >
                <span className="sp-buf-name">{m.name}</span>
                <span className="sp-buf-desc">{m.desc}</span>
              </button>
            );
          })}
        </div>
        <div className="panel-hint">
          软件内嵌播放会把视频画面直接嵌在主窗口内，由底部播放条控制，适合边看边用电脑；独立窗口播放会弹出 mpv
          窗口，支持顶栏、右键菜单与窗口快捷键；自选外部播放器则把解析出的播放地址交给你的播放器程序。
        </div>

        <div className="sp-divider" />
        <div className="sp-sub-label">自选外部播放器设置</div>
        <div className="pm-row">
          <input
            className="input pm-path-input mono"
            value={settings?.customPlayerPath || ''}
            readOnly
            placeholder="尚未选择，例如 C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe"
            title={settings?.customPlayerPath || ''}
          />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void pickCustomPlayer()}>
            <FolderOpen size={14} /> 选择 exe
          </button>
        </div>
        <div className="pm-row">
          <input
            className="input pm-args-input mono"
            value={customArgs}
            placeholder="{url}"
            spellCheck={false}
            onChange={(e) => setCustomArgs(e.target.value)}
            onBlur={() => {
              const val = customArgs.trim() || '{url}';
              if (val !== (settings?.customPlayerArgs || '{url}')) {
                void patchSettings({ customPlayerArgs: val }, '外部播放器启动参数已保存');
              }
            }}
          />
        </div>
        <div className="panel-hint">
          启动参数模板支持占位符：<code>{'{url}'}</code> 播放地址、<code>{'{title}'}</code> 影片名、
          <code>{'{episode}'}</code> 集名；含空格的参数请用双引号包裹，例如
          <code>"&#123;url&#125;" --title="&#123;title&#125;"</code>。留空时默认只传 <code>{'{url}'}</code>。
        </div>
      </section>

      <section className="panel" id="smart-ad-panel">
        <div className="panel-title">
          <ShieldCheck size={17} /> 智能去广告
        </div>

        <div className="kv-list">
          <div className="kv sp-toggle-row">
            <div>
              <div className="kv-key">剧集广告智能跳过（画面识别）</div>
              <div className="panel-hint sp-inline-hint">
                播放后后台离线 OCR 识别剧集画面里的「澳门新葡京/百家乐等博彩推广」与「加微信/扫码/卖货引流」广告，确认是广告后自动跳过（可点播放条上的「已跳过广告 · 撤销」退回），不弹窗。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.adSkipEnabled !== false}
              className={`switch ${settings?.adSkipEnabled !== false ? 'on' : ''}`}
              disabled={!settings}
              onClick={() => {
                const next = !(settings?.adSkipEnabled !== false);
                void patchSettings({ adSkipEnabled: next }, next ? '已开启剧集广告智能跳过' : '已关闭剧集广告智能跳过');
              }}
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div className="kv sp-toggle-row">
            <div>
              <div className="kv-key">字幕广告过滤</div>
              <div className="panel-hint sp-inline-hint">
                实时过滤内嵌与外挂字幕里的博彩词（新葡京/百家乐等）和微信/卖货广告词，命中即隐藏该行字幕。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.subAdFilter !== false}
              className={`switch ${settings?.subAdFilter !== false ? 'on' : ''}`}
              disabled={!settings}
              onClick={() => {
                const next = !(settings?.subAdFilter !== false);
                void patchSettings({ subAdFilter: next }, next ? '字幕广告过滤已开启（立即生效）' : '字幕广告过滤已关闭');
              }}
            >
              <span className="switch-knob" />
            </button>
          </div>
        </div>

        <div className="sp-memory-box">
          <div className="sp-memory-head">
            <span>片头片尾跳过（{introOutro.length}）</span>
            {introOutro.length > 0 && (
              <button type="button" className="db-text-btn" onClick={() => void clearIntroOutro()}>
                清空全部
              </button>
            )}
          </div>
          <div className="panel-hint">
            片头片尾跳过与去广告相互独立：在独立 mpv 播放窗口中，播放到片头结束处点击底部「片头」按钮（或右键菜单），播放到片尾开始处点击「片尾」按钮，自动记录当前播放时间；下一集起播会自动跳到片头时间，播到片尾时间自动切下一集。
          </div>
          {introOutro.length === 0 ? (
            <div className="panel-hint">暂无设置。在 mpv 播放器里点击「片头」「片尾」按钮即可按当前时间记录。</div>
          ) : (
            <div className="sp-memory-list">
              {introOutro.slice(0, 8).map((m) => (
                <div className="sp-memory-item" key={m.key}>
                  <div className="sp-memory-info">
                    <span className="sp-memory-title">{m.label}</span>
                    <span className="sp-memory-meta">
                      {m.introEnd ? `片头跳到 ${formatTime(m.introEnd)}` : '片头未设'}
                      {' · '}
                      {m.outroStart ? `片尾从 ${formatTime(m.outroStart)} 切入` : '片尾未设'}
                      {' · '}
                      {formatDate(m.updatedAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="pb-icon-btn"
                    title="删除此剧的片头片尾设置"
                    onClick={() => void clearIntroOutro(m.key)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="panel" id="buffer-accel-panel">
        <div className="panel-title">
          <Gauge size={17} /> 缓冲时间与 DNS / CDN 加速
        </div>

        <div className="sp-sub-label">卡顿恢复缓冲时间（播放中调节也会立即生效）</div>
        <div className="sp-buffer-grid">
          {PRESET_KEYS.map((k) => {
            const p = BUFFER_PRESETS[k];
            const active = settings?.bufferPreset !== 'custom' && (settings?.bufferPreset || 'balanced') === k;
            return (
              <button
                key={k}
                type="button"
                className={`sp-buf-card ${active ? 'active' : ''}`}
                disabled={!settings}
                onClick={() =>
                  void patchSettings(
                    { bufferPreset: k, bufferWaitSecs: p.wait },
                    `缓冲已切换为「${p.label}」（${p.wait} 秒）`,
                  )
                }
              >
                <span className="sp-buf-name">{p.label}</span>
                <span className="sp-buf-val">{p.wait} 秒</span>
                <span className="sp-buf-desc">预读 {p.readahead}s</span>
              </button>
            );
          })}
        </div>
        <div className="sp-custom-row">
          <span>自定义缓冲：</span>
          <input
            type="range"
            min={0.5}
            max={20}
            step={0.5}
            className="pb-vol-range sp-range-wide"
            value={sliderVal}
            onChange={(e) => setSliderVal(Number(e.target.value))}
            onMouseUp={() =>
              void patchSettings({ bufferPreset: 'custom', bufferWaitSecs: sliderVal }, `已设置自定义缓冲 ${sliderVal} 秒`)
            }
            onKeyUp={() =>
              void patchSettings({ bufferPreset: 'custom', bufferWaitSecs: sliderVal })
            }
            disabled={!settings}
          />
          <span className="sp-custom-val">{sliderVal} 秒</span>
        </div>
        <div className="panel-hint">
          当前生效：网络卡顿后额外缓冲 <strong>{resolvedBuf.wait} 秒</strong> 再恢复播放，前向预读 {resolvedBuf.readahead} 秒（数值越大越抗卡顿，但起播与追帧略慢）。设置项播放中立即热更新，无需重开窗口。
        </div>

        <div className="sp-divider" />

        <div className="kv-list">
          <div className="kv sp-toggle-row">
            <div>
              <div className="kv-key">
                <Zap size={14} style={{ verticalAlign: -2, marginRight: 4 }} />
                CDN 本地加速代理
              </div>
              <div className="panel-hint sp-inline-hint">
                对普通影视流启用分片并发预取缓存与长连接复用；网盘 4K 原盘分块流自动保持直连不叠加代理。修改后下次播放生效。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.cdnAccelEnabled !== false}
              className={`switch ${settings?.cdnAccelEnabled !== false ? 'on' : ''}`}
              disabled={!settings}
              onClick={() => {
                const next = !(settings?.cdnAccelEnabled !== false);
                void patchSettings({ cdnAccelEnabled: next }, next ? 'CDN 加速已开启' : 'CDN 加速已关闭');
              }}
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div className="kv sp-toggle-row">
            <div>
              <div className="kv-key">
                <Globe size={14} style={{ verticalAlign: -2, marginRight: 4 }} />
                DNS 解析与节点优选
              </div>
              <div className="panel-hint sp-inline-hint">
                在播放器连接层生效，不修改系统网卡 DNS（无需管理员权限）。「自动优选」会通过 DoH 查询候选 CDN 节点并实测延迟，连接最快的节点，失败自动回退系统 DNS 保底。
              </div>
            </div>
            <select
              className="sp-select"
              value={settings?.dnsMode ?? 'best'}
              disabled={!settings}
              onChange={(e) =>
                void patchSettings(
                  { dnsMode: e.target.value as Settings['dnsMode'] },
                  'DNS 模式已保存（下次起播或预取时生效）',
                )
              }
            >
              <option value="best">自动优选最快 CDN 节点（推荐）</option>
              <option value="aliyun">阿里公共 DNS（223.5.5.5 / DoH）</option>
              <option value="tencent">腾讯公共 DNS（119.29.29.29 / DoH）</option>
              <option value="system">系统默认 DNS</option>
            </select>
          </div>
        </div>

        <div className="sp-accel-status">
          <div className="sp-status-head">
            <span>加速运行状态</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadAccel()} disabled={accelLoading}>
              <RefreshCw size={12} className={accelLoading ? 'spin' : ''} /> 刷新状态
            </button>
          </div>
          <div className="sp-status-grid">
            <div className="sp-status-item">
              <span className="sp-status-k">本地代理</span>
              <span className="sp-status-v">{accel?.running ? `运行中 · 端口 ${accel.port}` : '空闲（首次播放时自动启动）'}</span>
            </div>
            <div className="sp-status-item">
              <span className="sp-status-k">优选最快节点</span>
              <span className="sp-status-v">
                {accel?.lastBestNode
                  ? `${accel.lastBestNode.ip}（${accel.lastBestNode.rttMs}ms）`
                  : '暂无测速记录（开启自动优选并播放后生成）'}
              </span>
            </div>
            <div className="sp-status-item">
              <span className="sp-status-k">分片预取缓存</span>
              <span className="sp-status-v">
                已预取 {accel?.prefetchedSegments ?? 0} 片 · 命中 {accel?.prefetchHits ?? 0} 次 · 缓存{' '}
                {((accel?.cacheBytes ?? 0) / 1024 / 1024).toFixed(1)} MB
              </span>
            </div>
          </div>
          {accelLoading && (
            <span className="panel-hint inline">
              <Loader2 size={12} className="spin" /> 读取中…
            </span>
          )}
        </div>
      </section>
    </>
  );
}
