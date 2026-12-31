import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type { AppInfo, Settings, UpdateStatus } from '@shared/types';
import { api, cleanError } from '../api';

export default function SoftwareUpdatePanel({
  info,
  showToast,
}: {
  info: AppInfo | null;
  showToast: (text: string, kind?: 'info' | 'error') => void;
}): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    api.getSettings().then(setSettings).catch(() => undefined);
    api.getUpdateStatus().then(setStatus).catch(() => undefined);
    return api.onUpdateStatus((s) => setStatus(s));
  }, []);

  const toggleAutoCheck = async (): Promise<void> => {
    try {
      const next = await api.updateSettings({ checkUpdateOnStart: !(settings?.checkUpdateOnStart !== false) });
      setSettings(next);
      showToast(next.checkUpdateOnStart !== false ? '已开启启动时自动检查更新' : '已关闭启动时自动检查更新（仍可手动检查）');
    } catch (e) {
      showToast(`保存失败：${cleanError(e)}`, 'error');
    }
  };

  const check = useCallback(async (): Promise<void> => {
    setChecking(true);
    try {
      const res = await api.checkUpdate(true);
      setStatus(res);
      if (res.state === 'up-to-date') {
        showToast(`当前已是最新版本 v${res.currentVersion}`);
      } else if (res.state === 'available') {
        showToast(`发现新版本 v${res.latestVersion}`);
      } else if (res.state === 'error') {
        showToast(`检查更新失败：${res.error || '网络错误'}`, 'error');
      }
    } catch (e) {
      showToast(`检查更新失败：${cleanError(e)}`, 'error');
    } finally {
      setChecking(false);
    }
  }, [showToast]);

  const install = async (): Promise<void> => {
    try {
      const res = await api.downloadAndInstallUpdate();
      setStatus(res);
    } catch (e) {
      showToast(`启动更新失败：${cleanError(e)}`, 'error');
    }
  };

  const busy = status?.state === 'downloading' || status?.state === 'installing' || status?.state === 'downloaded';
  const available = status?.state === 'available' && Boolean(status.latestVersion);
  const skipped = available && status?.latestVersion === settings?.skippedUpdateVersion;
  const version = info?.version ? `v${info.version}` : '—';

  return (
    <section className="panel" id="software-update-panel">
      <div className="panel-title">
        <RefreshCw size={17} /> 检查更新
      </div>
      <div className="kv-list">
        <div className="kv sp-toggle-row">
          <div>
            <div className="kv-key">启动时自动检查更新</div>
            <div className="panel-hint sp-inline-hint">
              从 GitHub 仓库 <code>wei1104/yanzubox</code> 的 Releases 拉取最新版本信息，默认开启。关闭后不再自动提示，但仍可随时手动检查更新。
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings?.checkUpdateOnStart !== false}
            className={`switch ${settings?.checkUpdateOnStart !== false ? 'on' : ''}`}
            disabled={!settings}
            onClick={() => void toggleAutoCheck()}
          >
            <span className="switch-knob" />
          </button>
        </div>
      </div>

      <div className="update-status-row">
        <div>
          <div className="kv-key">当前版本：{version}</div>
          <div className="panel-hint sp-inline-hint">
            {busy
              ? status?.state === 'downloading'
                ? `正在下载 v${status.latestVersion} 安装包…${status.progress != null ? ` ${status.progress}%` : ''}`
                : status?.message || '正在安装更新…'
              : available
                ? `发现新版本 v${status?.latestVersion}${skipped ? '（之前选择了暂不更新）' : ''}`
                : checking
                  ? '正在检查 GitHub 最新版本…'
                  : status?.state === 'error'
                    ? `上次检查失败：${status.error || '网络错误'}`
                    : status?.state === 'up-to-date'
                      ? '当前已是最新版本'
                      : '点击右侧按钮可从 GitHub 检查是否有新版本'}
          </div>
        </div>
        <div className="update-status-actions">
          {available && status?.canInstall && !busy && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void install()}>
              <Download size={14} /> 立即更新
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" disabled={checking || busy} onClick={() => void check()}>
            {checking ? '检查中…' : '检查更新'}
          </button>
        </div>
      </div>
      <div className="panel-hint">
        点击「立即更新」会从 GitHub Release 下载安装包，下载完成后自动启动安装程序覆盖当前版本并重启软件。
      </div>
    </section>
  );
}
