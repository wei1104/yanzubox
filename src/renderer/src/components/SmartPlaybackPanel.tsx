import { useCallback, useEffect, useState } from 'react';
import { Gauge, Globe, Loader2, RefreshCw, ShieldCheck, Trash2, Zap } from 'lucide-react';
import type { AcceleratorStats, AdSkipMemoryItem, Settings } from '@shared/types';
import { BUFFER_PRESETS, resolveBufferConfig, type BufferPresetKey } from '@shared/player-format';
import { api, cleanError, formatDate } from '../api';

const PRESET_KEYS = Object.keys(BUFFER_PRESETS) as BufferPresetKey[];

export default function SmartPlaybackPanel({
  showToast,
}: {
  showToast: (text: string, kind?: 'info' | 'error') => void;
}): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [memory, setMemory] = useState<AdSkipMemoryItem[]>([]);
  const [accel, setAccel] = useState<AcceleratorStats | null>(null);
  const [accelLoading, setAccelLoading] = useState(false);
  const [sliderVal, setSliderVal] = useState(2);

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
    }).catch(() => undefined);
    api.adSkipMemory().then(setMemory).catch(() => undefined);
    void loadAccel();
  }, [loadAccel]);

  const patchSettings = async (patch: Partial<Settings>, toastMsg?: string): Promise<void> => {
    try {
      const next = await api.updateSettings(patch);
      setSettings(next);
      if (toastMsg) showToast(toastMsg);
    } catch (e) {
      showToast(`保存失败：${cleanError(e)}`, 'error');
    }
  };

  const clearMemory = async (key?: string): Promise<void> => {
    try {
      setMemory(await api.adSkipClearMemory(key));
      showToast(key ? '已删除该条片头记忆' : '已清空全部片头广告记忆');
    } catch (e) {
      showToast(`操作失败：${cleanError(e)}`, 'error');
    }
  };

  const resolvedBuf = resolveBufferConfig(settings?.bufferPreset, settings?.bufferWaitSecs);

  return (
    <>
      <section className="panel" id="smart-ad-panel">
        <div className="panel-title">
          <ShieldCheck size={17} /> 智能去广告
        </div>

        <div className="kv-list">
          <div className="kv sp-toggle-row">
            <div>
              <div className="kv-key">片头智能去广告（画面识别）</div>
              <div className="panel-hint sp-inline-hint">
                开播后后台离线 OCR 识别「澳门新葡京/威尼斯人等博彩推广」与「加微信/卖货引流」片头，确认后自动跳过并记忆到该影视源和剧集；后续剧集直接秒跳，不弹窗、不打断观看。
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
                void patchSettings({ adSkipEnabled: next }, next ? '已开启片头智能去广告' : '已关闭片头智能去广告');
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

          <div className="kv sp-toggle-row">
            <div>
              <div className="kv-key">全局固定跳过片头</div>
              <div className="panel-hint sp-inline-hint">
                适用于所有源都带固定时长片头的特殊情况；设为「不强制」时由智能识别与记忆自动处理。
              </div>
            </div>
            <select
              className="sp-select"
              value={Number(settings?.adManualSkipSecs || 0)}
              disabled={!settings}
              onChange={(e) => void patchSettings({ adManualSkipSecs: Number(e.target.value) }, '片头跳过设置已保存')}
            >
              <option value={0}>不强制跳过</option>
              {[15, 20, 30, 45, 60, 90].map((s) => (
                <option key={s} value={s}>
                  固定跳过 {s} 秒
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="sp-memory-box">
          <div className="sp-memory-head">
            <span>已学习的片头广告位置（{memory.length}）</span>
            {memory.length > 0 && (
              <button type="button" className="db-text-btn" onClick={() => void clearMemory()}>
                清空全部
              </button>
            )}
          </div>
          {memory.length === 0 ? (
            <div className="panel-hint">暂无记录。播放含片头广告的影片后会自动学习，也可在播放条里手动标记。</div>
          ) : (
            <div className="sp-memory-list">
              {memory.slice(0, 8).map((m) => (
                <div className="sp-memory-item" key={m.key}>
                  <div className="sp-memory-info">
                    <span className="sp-memory-title">{m.label}</span>
                    <span className="sp-memory-meta">
                      跳过前 {m.seconds} 秒 · {m.source === 'manual' ? '手动标记' : '智能识别'} · {formatDate(m.updatedAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="pb-icon-btn"
                    title="删除此条记忆"
                    onClick={() => void clearMemory(m.key)}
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
