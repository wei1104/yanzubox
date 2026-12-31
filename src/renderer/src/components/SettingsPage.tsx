import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  Globe,
  Layers,
  Loader2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  ScrollText,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AppInfo, ConfigSummary, LogEntry, Site, SourceSummaryInfo } from '@shared/types';
import { api, cleanError, formatDate } from '../api';
import PanLoginPanel from './PanLoginPanel';
import SmartPlaybackPanel from './SmartPlaybackPanel';
import SoftwareUpdatePanel from './SoftwareUpdatePanel';

interface SettingsPageProps {
  info: AppInfo | null;
  config: ConfigSummary | null;
  loading: boolean;
  onConfigChanged: (cfg: ConfigSummary) => void;
  onReloadConfig: (force: boolean) => Promise<void>;
  showToast: (text: string, kind?: 'info' | 'error') => void;
}

function kindLabel(site: Site): string {
  const s = site.support;
  if (!s.supported) return s.kind === 'guard' ? 'Guard 加固' : s.kind === 'js' ? 'JS 爬虫' : '不可用';
  if (s.kind === 'cms') return 'CMS 接口';
  if (site.support.jar === 'wex4k') return '网盘 4K 爬虫';
  return `爬虫 ${s.resolvedApi?.replace(/^csp_/, '') ?? ''}${s.mappedFrom ? '（替代）' : ''}`;
}

function ToggleSwitch({
  checked,
  onChange,
  disabled,
  title,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  title?: string;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={title}
      className={`switch ${checked ? 'on' : ''}`}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="switch-knob" />
    </button>
  );
}

function SiteRow({
  site,
  sourceEnabled,
  busy,
  onToggle,
}: {
  site: Site;
  sourceEnabled: boolean;
  busy?: boolean;
  onToggle: (site: Site, enabled: boolean) => void;
}): React.JSX.Element {
  const s = site.support;
  // 开关只表示「站点开关状态」；所属源未开启时后端 site.enabled 为 false，这里再用 sourceEnabled 兜底区分原因。
  const switchOn = Boolean(site.enabled) && sourceEnabled;
  const active = switchOn && s.supported;
  const searchable = site.support.resolvedApi === 'csp_Bili' || site.searchable === 1 || site.quickSearch === 1;
  return (
    <div className={`site-row ${s.supported ? 'ok' : 'no'} ${!active ? 'site-disabled' : ''}`}>
      <div className="site-row-main">
        <span className="site-status">{s.supported ? <CheckCircle2 size={15} /> : <XCircle size={15} />}</span>
        <div className="site-row-text">
          <div className="site-row-name">
            {site.name}
            {site.sourceName && <span className="tag tag-source">{site.sourceName}</span>}
            <span className="site-row-key">{site.key}</span>
            <span className={`tag ${s.supported ? 'tag-ok' : 'tag-dim'}`}>{kindLabel(site)}</span>
            {s.browseOnly && <span className="tag tag-dim">仅片单</span>}
            {!sourceEnabled ? (
              <span className="tag tag-dim">所属源未开启</span>
            ) : switchOn ? (
              <span className={`tag ${s.supported ? 'tag-search' : 'tag-dim'}`}>
                {s.supported ? '已开启' : '开关已开·不支持运行'}
              </span>
            ) : (
              <span className="tag tag-off">已关闭</span>
            )}
            {active && !searchable && <span className="tag tag-dim">仅浏览</span>}
          </div>
          <div className="site-row-detail" title={s.reason ?? site.api}>
            {s.supported
              ? s.kind === 'cms'
                ? site.api
                : s.mappedFrom
                  ? `${s.mappedFrom} → ${s.resolvedApi}${searchable ? ' · 支持搜索' : ' · 仅浏览'}`
                  : `${site.api}${searchable ? ' · 支持搜索' : ' · 仅浏览'}`
              : s.reason ?? '未知原因'}
          </div>
        </div>
      </div>
      <div className="site-row-switch">
        {busy ? (
          <Loader2 size={15} className="spin" />
        ) : (
          <ToggleSwitch
            checked={switchOn}
            disabled={!s.supported}
            title={
              !s.supported
                ? s.reason || '该站点当前版本不支持运行'
                : !sourceEnabled
                  ? `所属订阅源「${site.sourceName ?? ''}」未开启；点击开启此站点会自动切换到该源`
                  : switchOn
                    ? '点击关闭此站点'
                    : '点击开启此站点'
            }
            onChange={(next) => onToggle(site, next)}
          />
        )}
      </div>
    </div>
  );
}

export default function SettingsPage({
  info,
  config,
  loading,
  onConfigChanged,
  onReloadConfig,
  showToast,
}: SettingsPageProps): React.JSX.Element {
  const [urlInput, setUrlInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const urlInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [adding, setAdding] = useState(false);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [refreshAllBusy, setRefreshAllBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editingName, setEditingName] = useState('');
  const [siteFilter, setSiteFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const sourceFilterInited = useRef(false);
  const [onlySupported, setOnlySupported] = useState(false);
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [showSites, setShowSites] = useState(true);
  const [siteBusyUid, setSiteBusyUid] = useState('');
  const [siteBatchBusy, setSiteBatchBusy] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

  useEffect(() => {
    if (!sourceFilter) return;
    if (config?.sources && !config.sources.some((s) => s.id === sourceFilter)) setSourceFilter('');
  }, [config?.sources, sourceFilter]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const list = await api.logs();
      setLogs([...list].reverse());
    } catch (e) {
      showToast(`读取日志失败：${cleanError(e)}`, 'error');
    } finally {
      setLogsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (showLogs && logs.length === 0) void loadLogs();
  }, [showLogs, logs.length, loadLogs]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(''), 4000);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  /**
   * 用户容易把订阅链接误粘贴到下方「源名称」输入框；一旦识别到 http(s) 链接且上方地址框为空，
   * 自动把它移到正确的订阅地址框并聚焦，避免误报「请输入至少一个影视源地址」。
   */
  const handleNameInputChange = (value: string): void => {
    if (!urlInput.trim() && /^\s*https?:\/\//i.test(value)) {
      setUrlInput(value.trim());
      setNameInput('');
      urlInputRef.current?.focus();
      showToast('已把订阅链接移到上方的地址输入框，点「添加源」即可', 'info');
      return;
    }
    setNameInput(value);
  };

  const addSources = async (): Promise<void> => {
    let text = urlInput.trim();
    let name = nameInput.trim();
    // 兜底：若链接仍留在「源名称」框里（例如自动粘贴/脚本填入），提交时自动纠正为订阅地址
    if (!text && /^https?:\/\//i.test(name)) {
      text = name;
      name = '';
      setUrlInput(text);
      setNameInput('');
      urlInputRef.current?.focus();
    }
    if (!text) {
      showToast('请输入至少一个影视源地址', 'error');
      return;
    }
    setAdding(true);
    try {
      const res = await api.addSources({ urls: text, name: name || undefined });
      onConfigChanged(res.summary);
      if (res.addedCount > 0) {
        setUrlInput('');
        setNameInput('');
        const skipNote = res.skipped.length ? `，跳过 ${res.skipped.length} 个重复或无效地址` : '';
        showToast(`已添加 ${res.addedCount} 个源${skipNote}；当前共 ${res.summary.stats.supported} 个可用站点`);
      } else {
        showToast(
          res.skipped.length ? `未新增：${res.skipped[0]}` : '没有可添加的新地址',
          'error',
        );
      }
    } catch (e) {
      showToast(`添加影视源失败：${cleanError(e)}`, 'error');
    } finally {
      setAdding(false);
    }
  };

  const toggleSource = async (sub: SourceSummaryInfo, enabled: boolean): Promise<void> => {
    setBusySourceId(sub.id);
    try {
      const cfg = await api.updateSource({ id: sub.id, enabled });
      onConfigChanged(cfg);
      showToast(
        enabled
          ? `已开启「${sub.name}」并关闭其它订阅源：当前共 ${cfg.stats.supported} 个可用站点`
          : `已关闭「${sub.name}」，其站点与直播源不再参与浏览和搜索`,
      );
    } catch (e) {
      showToast(`切换订阅源失败：${cleanError(e)}`, 'error');
    } finally {
      setBusySourceId(null);
    }
  };

  const refreshOne = async (sub: SourceSummaryInfo): Promise<void> => {
    setBusySourceId(sub.id);
    try {
      const cfg = await api.refreshSources({ id: sub.id });
      onConfigChanged(cfg);
      const infoRow = cfg.sources?.find((s) => s.id === sub.id);
      if (infoRow?.error) showToast(`「${sub.name}」刷新失败：${infoRow.error}`, 'error');
      else showToast(`「${sub.name}」已在线刷新`);
    } catch (e) {
      showToast(`刷新失败：${cleanError(e)}`, 'error');
    } finally {
      setBusySourceId(null);
    }
  };

  const refreshAll = async (): Promise<void> => {
    setRefreshAllBusy(true);
    try {
      const cfg = await api.refreshSources();
      onConfigChanged(cfg);
      const failed = (cfg.sources ?? []).filter((s) => s.enabled && s.error).length;
      showToast(
        failed
          ? `刷新完成：${cfg.stats.supported} 个可用站点；有 ${failed} 个源在线更新失败（已回退缓存）`
          : `已全部刷新：开启源共 ${cfg.stats.supported} 个可用站点`,
        failed ? 'error' : 'info',
      );
    } catch (e) {
      showToast(`刷新失败：${cleanError(e)}`, 'error');
    } finally {
      setRefreshAllBusy(false);
    }
  };

  const saveRename = async (sub: SourceSummaryInfo): Promise<void> => {
    const name = editingName.trim();
    if (!name) {
      setEditingId('');
      return;
    }
    setBusySourceId(sub.id);
    try {
      const cfg = await api.updateSource({ id: sub.id, name });
      onConfigChanged(cfg);
      setEditingId('');
      showToast('已重命名订阅源');
    } catch (e) {
      showToast(`重命名失败：${cleanError(e)}`, 'error');
    } finally {
      setBusySourceId(null);
    }
  };

  const removeSource = async (sub: SourceSummaryInfo): Promise<void> => {
    setBusySourceId(sub.id);
    try {
      const cfg = await api.removeSource(sub.id);
      onConfigChanged(cfg);
      setConfirmDeleteId('');
      showToast(`已删除订阅源「${sub.name}」`);
    } catch (e) {
      showToast(`删除失败：${cleanError(e)}`, 'error');
    } finally {
      setBusySourceId(null);
    }
  };

  const toggleSite = async (site: Site, enabled: boolean): Promise<void> => {
    const uid = site.uid || '';
    const prevEnabledSources = new Set((config?.sources ?? []).filter((x) => x.enabled).map((x) => x.id));
    setSiteBusyUid(site.uid || site.key);
    try {
      const cfg = await api.setSiteEnabled(uid, enabled);
      onConfigChanged(cfg);
      const after = cfg.sites.find((s) => s.uid === uid);
      const nowOn = Boolean(after?.enabled);
      const sourceSwitched = Boolean(site.sourceId && !prevEnabledSources.has(site.sourceId) && after?.sourceId && (cfg.sources ?? []).some((x) => x.id === site.sourceId && x.enabled));
      if (enabled && nowOn) {
        showToast(
          sourceSwitched
            ? `已切换到所属源「${after?.sourceName ?? ''}」并开启站点「${site.name}」（原订阅源已自动关闭）`
            : `已开启站点「${site.name}」`,
        );
      } else if (!enabled && !nowOn) {
        showToast(`已关闭站点「${site.name}」`);
      } else {
        showToast(`站点「${site.name}」状态未变更，请检查其所属订阅源是否开启`, 'error');
      }
    } catch (e) {
      showToast(`切换站点失败：${cleanError(e)}`, 'error');
    } finally {
      setSiteBusyUid('');
    }
  };

  const setAllSites = async (enabled: boolean): Promise<void> => {
    setSiteBatchBusy(true);
    try {
      const cfg = await api.setAllSitesEnabled({ enabled });
      onConfigChanged(cfg);
      const activeIds = new Set((cfg.sources ?? []).filter((x) => x.enabled).map((x) => x.id));
      const n = (cfg.sites ?? []).filter((s) => s.enabled && s.support.supported && s.sourceId && activeIds.has(s.sourceId)).length;
      showToast(enabled ? `已全部开启当前源下 ${n} 个可用站点` : '已全部关闭当前源下的站点');
    } catch (e) {
      showToast(`批量操作失败：${cleanError(e)}`, 'error');
    } finally {
      setSiteBatchBusy(false);
    }
  };

  const filteredSites = useMemo(() => {
    const kw = siteFilter.trim().toLowerCase();
    return (config?.sites ?? []).filter((s) => {
      if (sourceFilter && s.sourceId !== sourceFilter) return false;
      if (onlySupported && !s.support.supported) return false;
      if (onlyEnabled && !s.enabled) return false;
      if (!kw) return true;
      return (
        s.name.toLowerCase().includes(kw) ||
        s.key.toLowerCase().includes(kw) ||
        (s.sourceName ?? '').toLowerCase().includes(kw) ||
        s.api.toLowerCase().includes(kw) ||
        (s.support.resolvedApi ?? '').toLowerCase().includes(kw)
      );
    });
  }, [config, siteFilter, sourceFilter, onlySupported, onlyEnabled]);

  // 首次拿到配置时，站点列表默认只看当前启用的订阅源（避免把其它已关闭源的站点混进来误判开关状态）
  useEffect(() => {
    if (!config?.sources?.length || sourceFilterInited.current) return;
    sourceFilterInited.current = true;
    const active = config.sources.find((s) => s.enabled);
    if (active) setSourceFilter(active.id);
  }, [config?.sources]);

  const sources = config?.sources ?? [];
  const enabledSources = sources.filter((s) => s.enabled).length;
  const enabledSourceIds = new Set(sources.filter((s) => s.enabled).map((s) => s.id));
  const enabledSiteCount = config?.stats.enabled ?? 0;
  const activeSourceSites = (config?.sites ?? []).filter((s) => Boolean(s.sourceId && enabledSourceIds.has(s.sourceId)));
  const activeSourceEnabledCount = activeSourceSites.filter((s) => s.enabled).length;
  const activeSourceSupportedEnabledCount = activeSourceSites.filter((s) => s.enabled && s.support.supported).length;
  const currentSourceSiteCount = (config?.sites ?? []).filter(
    (s) => s.support.supported && sources.some((x) => x.enabled && x.id === s.sourceId),
  ).length;
  const stats = config?.stats;

  return (
    <div className="settings-page">
      {/* ---------------------------------------------------------- 多订阅源管理 */}
      <section className="panel" id="multi-source-panel">
        <div className="panel-title">
          <Layers size={17} /> 影视源订阅（和 TVBox 一样，同一时间只启用一个源）
        </div>

        <div className="source-add-box">
          <textarea
            ref={urlInputRef}
            className="input source-url-textarea"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={'输入 TVBox 订阅地址（支持 http:// 或 https://）\n可一次粘贴多行，批量添加多个源…'}
            rows={2}
            spellCheck={false}
          />
          <div className="source-add-controls">
            <input
              className="input source-name-input"
              value={nameInput}
              onChange={(e) => handleNameInputChange(e.target.value)}
              placeholder="给这个源起个名字（可选，不填自动用域名）"
              maxLength={40}
              spellCheck={false}
            />
            <button type="button" className="btn btn-primary" onClick={() => void addSources()} disabled={adding}>
              {adding ? <Loader2 size={15} className="spin" /> : <Plus size={15} />} 添加源
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void refreshAll()} disabled={refreshAllBusy || !sources.length}>
              <RefreshCw size={15} className={refreshAllBusy ? 'spin' : ''} /> 刷新已开启的源
            </button>
          </div>
        </div>
        <div className="panel-hint">
          软件不内置任何默认源，所有订阅地址只保存在本机数据目录。同一时间只启用一个订阅源：开启某个源会自动关闭其它源；关闭当前源后其站点会退出首页和搜索（不会联网拉取它）。源内站点默认全部开启，可在下方「影视站点」中单独开关或批量全部开启/关闭。
        </div>

        {sources.length === 0 ? (
          <div className="source-empty-box">
            <Globe size={22} />
            <div>
              <div className="source-empty-title">尚未添加任何订阅源</div>
              <div className="panel-hint">在上方输入一个或多个 TVBox 配置地址，点击「添加源」即可开始使用。</div>
            </div>
          </div>
        ) : (
          <div className="source-list">
            {sources.map((sub) => (
              <div key={sub.id} className={`source-item ${sub.enabled ? '' : 'is-off'}`}>
                <div className="source-item-left">
                  {busySourceId === sub.id && !editingId ? (
                    <Loader2 size={17} className="spin source-item-spin" />
                  ) : (
                    <ToggleSwitch
                      checked={sub.enabled}
                      disabled={busySourceId !== null}
                      title={sub.enabled ? '关闭此订阅源' : '开启此订阅源（会自动关闭其它订阅源）'}
                      onChange={(next) => void toggleSource(sub, next)}
                    />
                  )}
                </div>
                <div className="source-item-body">
                  <div className="source-item-head">
                    {editingId === sub.id ? (
                      <span className="source-rename-inline">
                        <input
                          className="input input-sm"
                          value={editingName}
                          autoFocus
                          maxLength={40}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void saveRename(sub);
                            if (e.key === 'Escape') setEditingId('');
                          }}
                        />
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveRename(sub)}>
                          保存
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingId('')}>
                          取消
                        </button>
                      </span>
                    ) : (
                      <span className="source-item-name">{sub.name}</span>
                    )}
                    <span className={`tag ${sub.enabled ? 'tag-ok' : 'tag-off'}`}>{sub.enabled ? '已开启' : '已关闭'}</span>
                    {sub.cached && <span className="tag tag-dim">本地缓存</span>}
                    <span className="source-item-stats">
                      可用 {sub.stats.supported} / 站点 {sub.stats.total}
                      {sub.enabled ? ` · 已启用 ${sub.stats.enabled}` : ''}
                    </span>
                  </div>
                  <div className="source-item-url mono" title={sub.url}>
                    {sub.url}
                  </div>
                  <div className="source-item-meta">
                    更新于 {sub.fetchedAt ? formatDate(sub.fetchedAt) : '尚未成功拉取'}
                    {sub.notice ? ` · ${sub.notice.slice(0, 80)}` : ''}
                  </div>
                  {sub.error && (
                    <div className={`source-item-error ${sub.cached ? 'warn' : ''}`}>
                      <AlertTriangle size={12} /> <span>{sub.error}</span>
                    </div>
                  )}
                </div>
                <div className="source-item-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="在线刷新此源"
                    disabled={busySourceId !== null}
                    onClick={() => void refreshOne(sub)}
                  >
                    <RefreshCw size={14} /> 刷新
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    title="重命名"
                    disabled={busySourceId !== null}
                    onClick={() => {
                      setEditingId(sub.id);
                      setEditingName(sub.name);
                    }}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    className={`btn btn-ghost btn-sm ${confirmDeleteId === sub.id ? 'btn-danger-ghost' : ''}`}
                    disabled={busySourceId !== null}
                    onClick={() => {
                      if (confirmDeleteId === sub.id) void removeSource(sub);
                      else setConfirmDeleteId(sub.id);
                    }}
                  >
                    <Trash2 size={14} /> {confirmDeleteId === sub.id ? '确认删除' : '删除'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {config?.notice && <div className="notice-line notice-multiline">公告：{config.notice}</div>}
        {stats && (
          <div className="stat-grid">
            <div className="stat">
              <div className="stat-num">
                {enabledSources}/{sources.length}
              </div>
              <div className="stat-label">开启订阅 / 总订阅</div>
            </div>
            <div className="stat ok">
              <div className="stat-num">{stats.supported}</div>
              <div className="stat-label">当前可用站点（启用中）</div>
            </div>
            <div className="stat">
              <div className="stat-num">{enabledSiteCount}</div>
              <div className="stat-label">已开启站点开关</div>
            </div>
            <div className="stat dim">
              <div className="stat-num">{stats.total}</div>
              <div className="stat-label">合并站点总数</div>
            </div>
            <div className="stat">
              <div className="stat-num">{config.lives.length}</div>
              <div className="stat-label">启用直播源</div>
            </div>
            <div className="stat">
              <div className="stat-num">{config.parses.length}</div>
              <div className="stat-label">启用解析接口</div>
            </div>
          </div>
        )}
        <div className="panel-hint">
          最近配置时间：{config ? formatDate(config.fetchedAt) : '—'} ·{' '}
          <button type="button" className="link-btn" onClick={() => void onReloadConfig(false)} disabled={loading}>
            从本地缓存重新加载
          </button>
        </div>
      </section>

      {/* ---------------------------------------------------------- 网盘扫码登录 */}
      <SmartPlaybackPanel showToast={showToast} />

      <SoftwareUpdatePanel info={info} showToast={showToast} />

      <section className="panel" id="netdisk-login-panel">
        <div className="panel-title">
          <QrCode size={17} /> 网盘扫码登录（支持 8 家网盘，4K 网盘原画依赖对应 Cookie）
        </div>
        <PanLoginPanel showToast={showToast} />
      </section>

      {/* ---------------------------------------------------------- 影视站点（源内站点开关，默认全部开启） */}
      <section className="panel" id="site-manage-panel">
        <div className="panel-title toggle-title" onClick={() => setShowSites((v) => !v)}>
          <span>
            <ScrollText size={17} /> 影视站点（当前源已开启 {activeSourceEnabledCount} / {activeSourceSites.length} 个可用 {activeSourceSupportedEnabledCount} 个，默认全部开启）
          </span>
          <span className="link-btn">{showSites ? '收起' : '展开'}</span>
        </div>
        {showSites && (
          <>
            <div className="form-row site-filter-row">
              <select
                className="select site-source-select"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                <option value="">全部订阅源</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.enabled ? '' : '（已关闭）'}
                  </option>
                ))}
              </select>
              <input
                className="input"
                value={siteFilter}
                onChange={(e) => setSiteFilter(e.target.value)}
                placeholder="按站点名、key、来源或 api 过滤…"
                spellCheck={false}
              />
            </div>
            <div className="form-row site-filter-toggles">
              <label className="checkbox">
                <input type="checkbox" checked={onlySupported} onChange={(e) => setOnlySupported(e.target.checked)} />
                只看支持运行的
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={onlyEnabled} onChange={(e) => setOnlyEnabled(e.target.checked)} />
                只看已开启
              </label>
              <span className="panel-hint inline">筛选命中 {filteredSites.length} 个站点</span>
            </div>
            <div className="form-row site-batch-row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={siteBatchBusy || currentSourceSiteCount === 0}
                title="开启当前启用订阅源下的全部可用站点"
                onClick={() => void setAllSites(true)}
              >
                <CheckCircle2 size={14} /> 当前源全部开启（{currentSourceSiteCount}）
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={siteBatchBusy || currentSourceSiteCount === 0}
                title="关闭当前启用订阅源下的全部可用站点"
                onClick={() => void setAllSites(false)}
              >
                <XCircle size={14} /> 当前源全部关闭
              </button>
            </div>
            <div className="site-table">
              {filteredSites.length === 0 ? (
                <div className="panel-hint">没有匹配的站点。</div>
              ) : (
                filteredSites.map((s) => (
                  <SiteRow
                    key={s.uid || s.key}
                    site={s}
                    sourceEnabled={sources.some((x) => x.enabled && x.id === s.sourceId)}
                    busy={siteBusyUid !== '' && siteBusyUid === (s.uid || s.key)}
                    onToggle={(site, enabled) => void toggleSite(site, enabled)}
                  />
                ))
              )}
            </div>
            <div className="panel-hint">
              全部订阅源下共 {enabledSiteCount} 个站点开关处于开启状态；开关只对「所属源已开启」的站点真正生效。站点默认全部开启，可单独开关，也可用上方「全部开启 / 全部关闭」批量操作（作用于当前启用订阅源下的全部可用站点）。若某个站点标着「所属源未开启」，点它的开关会自动切换到它的所属源再开启。订阅源层面同一时间只启用一个源（在「影视源订阅」中切换）；只有已开启且支持搜索的站点会参与首页搜索与豆瓣影片自动搜索，标有「仅浏览」的站点只能看片单、不支持搜索。
            </div>
          </>
        )}
      </section>

      {/* ---------------------------------------------------------- 直播与解析 */}
      <div className="settings-cols">
        <section className="panel">
          <div className="panel-title">直播源（{config?.lives.length ?? 0}）</div>
          {config?.lives.length ? (
            <div className="kv-list">
              {config.lives.map((l, i) => (
                <div className="kv" key={`${l.name}-${i}`}>
                  <div className="kv-key">{l.name}</div>
                  <div className="kv-val mono" title={l.url}>
                    {l.url || '（无 url）'}
                    {l.ua ? ` · UA: ${l.ua}` : ''}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="panel-hint">当前开启的订阅没有直播源（已关闭的订阅不提供直播源）。</div>
          )}
        </section>

        <section className="panel">
          <div className="panel-title">解析接口（{config?.parses.length ?? 0}）</div>
          {config?.parses.length ? (
            <div className="kv-list">
              {config.parses.map((p, i) => (
                <div className="kv" key={`${p.name}-${i}`}>
                  <div className="kv-key">{p.name}</div>
                  <div className="kv-val mono" title={p.url}>
                    {p.url}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="panel-hint">当前开启的订阅没有解析接口。播放时优先使用直链，只有爬虫声明 parse=1 时才会调用这些接口。</div>
          )}
        </section>
      </div>

      {/* ---------------------------------------------------------- 运行环境 */}
      <section className="panel">
        <div className="panel-title">运行环境</div>
        <div className="kv-list">
          <div className="kv">
            <div className="kv-key">应用版本</div>
            <div className="kv-val">
              yanzubox v{info?.version ?? '—'} · {info?.platform ?? '—'}
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">独立播放器 mpv</div>
            <div className="kv-val mono">{info?.mpvPath ?? '—'}</div>
          </div>
          <div className="kv">
            <div className="kv-key">爬虫宿主 Java</div>
            <div className="kv-val mono">
              {info?.javaPath ?? '—'}（{info?.javaSource === 'bundled' ? '随包 JRE' : info?.javaSource === 'system' ? '系统 Java' : '缺失'}）
            </div>
          </div>
          <div className="kv">
            <div className="kv-key">数据目录</div>
            <div className="kv-val mono">{info?.userData ?? '—'}</div>
          </div>
          <div className="kv">
            <div className="kv-key">资源目录</div>
            <div className="kv-val mono">{info?.resourcesDir ?? '—'}</div>
          </div>
        </div>
        <div className="form-row">
          <button type="button" className="btn btn-ghost" onClick={() => void api.openPath('data')}>
            <FolderOpen size={15} /> 打开数据目录
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void api.openPath('logs')}>
            <FolderOpen size={15} /> 打开日志目录
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void api.openPath('resources')}>
            <FolderOpen size={15} /> 打开资源目录
          </button>
        </div>
      </section>

      {/* ---------------------------------------------------------- 日志 */}
      <section className="panel">
        <div className="panel-title toggle-title" onClick={() => setShowLogs((v) => !v)}>
          <span>
            <ScrollText size={17} /> 运行日志
          </span>
          <span className="link-btn">{showLogs ? '收起' : '展开'}</span>
        </div>
        {showLogs && (
          <>
            <div className="form-row">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadLogs()} disabled={logsLoading}>
                <RefreshCw size={14} className={logsLoading ? 'spin' : ''} /> 刷新日志
              </button>
              <span className="panel-hint inline">显示最近 {logs.length} 条（最新在前）</span>
            </div>
            <div className="log-list">
              {logs.length === 0 ? (
                <div className="panel-hint">暂无日志。</div>
              ) : (
                logs.map((l, i) => (
                  <div className={`log-line log-${l.level}`} key={`${l.time}-${i}`}>
                    <span className="log-time">{formatDate(l.time)}</span>
                    <span className="log-scope">[{l.scope}]</span>
                    <span className="log-msg">{l.message}</span>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </section>

      <section className="panel about">
        <div className="panel-title">关于 yanzubox</div>
        <div className="panel-hint">
          yanzubox 是一款模仿手机端 TVBox 的 Windows 桌面影视盒：支持添加多条 TVBox 订阅源、像 TVBox 一样同一时间只启用一个订阅源，该源下的站点（默认全部开启）参与浏览与搜索；
          兼容影视站点、直播与解析接口，视频可独立 mpv 窗口或内嵌播放，支持收藏、观看历史、续播、智能去广告与检查更新。软件默认不带任何内置影视源。
        </div>
      </section>
    </div>
  );
}
