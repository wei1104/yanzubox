import { AlertTriangle, Download, Loader2, RefreshCw, X } from 'lucide-react';
import type { UpdateStatus } from '@shared/types';

function mb(n?: number): string {
  return ((Number(n) || 0) / 1048576).toFixed(1);
}

export default function UpdateDialog({
  status,
  onDismiss,
  onInstall,
  onClose,
  onOpenRelease,
  onRetryCheck,
}: {
  status: UpdateStatus;
  onDismiss: () => void;
  onInstall: () => void;
  onClose: () => void;
  onOpenRelease: () => void;
  onRetryCheck: () => void;
}): React.JSX.Element {
  const downloading = status.state === 'downloading';
  const installing = status.state === 'installing' || status.state === 'downloaded';
  const failed = status.state === 'error';
  const pct = Math.max(0, Math.min(100, Number(status.progress) || 0));
  const notes = String(status.notes || '').trim();

  return (
    <div
      className="modal-backdrop update-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !downloading && !installing) onClose();
      }}
    >
      <div className="modal update-modal" role="dialog" aria-modal="true">
        {!downloading && !installing && (
          <button type="button" className="modal-close" onClick={onClose} title="关闭">
            <X size={18} />
          </button>
        )}
        <div className="update-head">
          <span className="update-ico">
            <RefreshCw size={20} />
          </span>
          <div>
            <div className="update-title">
              {failed ? '更新失败' : `发现新版本 v${status.latestVersion || ''}`}
            </div>
            <div className="update-sub">
              当前版本 v{status.currentVersion}
              {status.releaseName ? ` · ${status.releaseName}` : ''}
            </div>
          </div>
        </div>

        {failed ? (
          <div className="error-box update-error">
            <AlertTriangle size={18} />
            <div className="error-box-text">{status.error || status.message || '更新失败'}</div>
          </div>
        ) : downloading ? (
          <div className="update-progress-wrap">
            <div className="update-progress-text">
              <Loader2 size={15} className="spin" /> 正在从 GitHub 下载安装包
              {status.assetName ? `（${status.assetName}）` : ''}…
            </div>
            <div className="update-progress-bar">
              <i style={{ width: `${status.progress == null ? 20 : pct}%` }} />
            </div>
            <div className="update-progress-meta">
              {status.assetSize ? `${mb(status.downloadedBytes)} / ${mb(status.assetSize)} MB（${pct}%）` : '正在下载…'}
            </div>
            <div className="panel-hint">下载完成后会自动启动安装程序覆盖安装并重启软件，请保持网络畅通，不要关闭窗口。</div>
          </div>
        ) : installing ? (
          <div className="update-progress-wrap">
            <div className="update-progress-text">
              <Loader2 size={15} className="spin" /> {status.message || '正在安装更新，程序即将自动重启…'}
            </div>
            <div className="panel-hint">安装程序正在覆盖旧版本文件，请稍候，不要手动关闭进程。</div>
          </div>
        ) : (
          <>
            {notes ? <pre className="update-notes">{notes}</pre> : <div className="panel-hint">该版本未附带更新说明。</div>}
            {!status.canInstall && (
              <div className="panel-hint update-warn">
                这次 Release 没有找到可直接下载的 setup.exe 安装包，可以前往 GitHub 发布页手动下载。
              </div>
            )}
            <div className="update-actions">
              <button type="button" className="btn btn-ghost" onClick={onDismiss}>
                暂不更新
              </button>
              {status.canInstall ? (
                <button type="button" className="btn btn-primary" onClick={onInstall}>
                  <Download size={15} /> 立即更新
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={onOpenRelease}>
                  前往 GitHub 下载
                </button>
              )}
            </div>
            <div className="update-foot">
              {status.htmlUrl && (
                <button type="button" className="db-text-btn" onClick={onOpenRelease}>
                  查看 GitHub 发布页与完整更新说明
                </button>
              )}
              <button type="button" className="db-text-btn" onClick={onRetryCheck}>
                重新检查
              </button>
            </div>
          </>
        )}

        {failed && (
          <div className="update-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              关闭
            </button>
            {status.canInstall ? (
              <button type="button" className="btn btn-primary" onClick={onInstall}>
                <Download size={15} /> 重试下载
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={onRetryCheck}>
                重新检查
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
