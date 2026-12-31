import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, QrCode, RefreshCw, ScanLine, Trash2, XCircle } from 'lucide-react';
import type { PanAuthStatusItem, PanQrProvider } from '@shared/types';
import { PAN_PROVIDERS } from '@shared/pan';
import { api, cleanError } from '../api';

interface PanLoginPanelProps {
  showToast: (text: string, kind?: 'info' | 'error') => void;
}

type UiStatus = 'idle' | 'loading' | 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';

export default function PanLoginPanel({ showToast }: PanLoginPanelProps): React.JSX.Element {
  const [provider, setProvider] = useState<PanQrProvider>('quark');
  const [session, setSession] = useState<{ sessionId: string; qrDataUrl: string; tip: string } | null>(null);
  const [status, setStatus] = useState<UiStatus>('idle');
  const [message, setMessage] = useState('');
  const [accountName, setAccountName] = useState('');
  const [cookiePreview, setCookiePreview] = useState('');

  const [statusMap, setStatusMap] = useState<Record<string, PanAuthStatusItem>>({});
  const [clearing, setClearing] = useState(false);
  const [manualCookies, setManualCookies] = useState({ quark: '', uc: '', baidu: '', c115: '' });
  const [manualSaving, setManualSaving] = useState(false);

  const flowSeq = useRef(0);
  const currentSessionId = useRef('');

  const refreshAuthList = useCallback(async () => {
    try {
      const list = await api.listPanAuth();
      const m: Record<string, PanAuthStatusItem> = {};
      for (const it of list) m[it.provider] = it;
      setStatusMap(m);
      return list;
    } catch {
      return [];
    }
  }, []);

  const loadManual = useCallback(async () => {
    try {
      const s = await api.getSettings();
      setManualCookies({ quark: s.quarkCookie || '', uc: s.ucCookie || '', baidu: s.baiduCookie || '', c115: s.pan115Cookie || '' });
    } catch {
      // ignore
    }
  }, []);

  const cancelCurrent = useCallback(() => {
    flowSeq.current++;
    const oldId = currentSessionId.current;
    currentSessionId.current = '';
    if (oldId) void api.cancelPanQr(oldId).catch(() => undefined);
  }, []);

  const startFlow = useCallback(
    async (p: PanQrProvider, autoRound = 0) => {
      cancelCurrent();
      const mySeq = flowSeq.current;
      const isAlive = (): boolean => flowSeq.current === mySeq;
      const meta = PAN_PROVIDERS.find((x) => x.id === p) ?? PAN_PROVIDERS[0];

      setStatus('loading');
      setMessage('正在获取登录二维码…');
      setAccountName('');
      setCookiePreview('');
      setSession(null);

      try {
        const res = await api.startPanQr(p);
        if (!isAlive()) {
          void api.cancelPanQr(res.sessionId).catch(() => undefined);
          return;
        }
        currentSessionId.current = res.sessionId;
        setSession({ sessionId: res.sessionId, qrDataUrl: res.qrDataUrl, tip: res.tip });
        setStatus('waiting');
        setMessage(res.tip || `使用「${meta.appName}」扫码登录`);

        let errorCount = 0;
        while (isAlive()) {
          const poll = await api.pollPanQr(res.sessionId);
          if (!isAlive()) break;
          if (poll.status === 'waiting' || poll.status === 'scanned') {
            errorCount = 0;
            setStatus(poll.status);
            setMessage(poll.message);
            await new Promise((r) => setTimeout(r, meta.pollMs));
            continue;
          }
          if (poll.status === 'error') {
            errorCount++;
            if (errorCount >= 4) {
              setStatus('error');
              setMessage(poll.message || '网络异常，请刷新二维码重试');
              break;
            }
            await new Promise((r) => setTimeout(r, 2000));
            continue;
          }
          if (poll.status === 'expired') {
            if (autoRound < 3) {
              setStatus('expired');
              setMessage('二维码已过期，正在自动刷新…');
              await new Promise((r) => setTimeout(r, 800));
              if (isAlive()) void startFlow(p, autoRound + 1);
            } else {
              setStatus('expired');
              setMessage('二维码已过期，请点击刷新重新获取');
            }
            break;
          }
          if (poll.status === 'confirmed') {
            setStatus('confirmed');
            setMessage(poll.message);
            setAccountName(poll.accountName || '');
            setCookiePreview(poll.cookiePreview || '');
            void refreshAuthList();
            showToast(`${meta.label}登录成功${poll.accountName ? `：${poll.accountName}` : ''}`);
            break;
          }
        }
      } catch (e) {
        if (isAlive()) {
          setStatus('error');
          setMessage(cleanError(e));
        }
      }
    },
    [cancelCurrent, refreshAuthList, showToast],
  );

  useEffect(() => {
    void refreshAuthList();
    void loadManual();
  }, [refreshAuthList, loadManual]);

  useEffect(() => {
    void startFlow(provider, 0);
    return () => cancelCurrent();
  }, [provider, startFlow, cancelCurrent]);

  const switchProvider = (p: PanQrProvider): void => {
    if (p !== provider) setProvider(p);
  };

  const clearCurrent = async (): Promise<void> => {
    setClearing(true);
    try {
      cancelCurrent();
      const list = await api.clearPanAuth(provider);
      const m: Record<string, PanAuthStatusItem> = {};
      for (const it of list) m[it.provider] = it;
      setStatusMap(m);
      await loadManual();
      showToast(`已清除当前网盘的已保存凭据`);
      // 重新拉起该网盘的二维码以便重新登录
      void startFlow(provider, 0);
    } catch (e) {
      showToast(`清除失败：${cleanError(e)}`, 'error');
    } finally {
      setClearing(false);
    }
  };

  const saveManualCookies = async (): Promise<void> => {
    setManualSaving(true);
    try {
      const list = await api.saveManualPanCookies({
        quarkCookie: manualCookies.quark.trim(),
        ucCookie: manualCookies.uc.trim(),
        baiduCookie: manualCookies.baidu.trim(),
        pan115Cookie: manualCookies.c115.trim(),
      });
      const m: Record<string, PanAuthStatusItem> = {};
      for (const it of list) m[it.provider] = it;
      setStatusMap(m);
      showToast('网盘 Cookie 已保存并应用到爬虫宿主');
    } catch (e) {
      showToast(`保存失败：${cleanError(e)}`, 'error');
    } finally {
      setManualSaving(false);
    }
  };

  const curMeta = PAN_PROVIDERS.find((x) => x.id === provider) ?? PAN_PROVIDERS[0];
  const curAuth = statusMap[provider];

  return (
    <div className="pan-login">
      <div className="pan-tabs pan-tabs-grid" role="tablist">
        {PAN_PROVIDERS.map((p) => {
          const configured = Boolean(statusMap[p.id]?.configured);
          return (
            <button
              key={p.id}
              type="button"
              className={`pan-tab ${provider === p.id ? 'active' : ''}`}
              onClick={() => switchProvider(p.id)}
              title={p.label}
            >
              <span className={`pan-dot ${configured ? 'ok' : ''}`} />
              <span className="pan-tab-label">{p.label}</span>
              {configured && <span className="pan-configured-tag">已配置</span>}
            </button>
          );
        })}
      </div>

      {curAuth?.configured && (
        <div className="pan-configured-bar">
          <span className="pan-configured-text">
            当前已保存凭据{curAuth.accountName ? `（账号：${curAuth.accountName}）` : ''}
            {curAuth.preview ? ` · ${curAuth.preview}` : ''}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void clearCurrent()} disabled={clearing}>
            <Trash2 size={13} /> 清除凭据
          </button>
        </div>
      )}

      <div className="pan-body">
        <div className={`qr-stage status-${status}`}>
          <div className="qr-box">
            {status === 'loading' || !session ? (
              <div className="qr-placeholder">
                <Loader2 size={32} className="spin" />
                <span>正在生成二维码</span>
              </div>
            ) : (
              <img src={session.qrDataUrl} alt={`${curMeta.label}登录二维码`} draggable={false} />
            )}
            {(status === 'expired' || status === 'error') && (
              <button type="button" className="qr-mask" onClick={() => void startFlow(provider, 0)}>
                <RefreshCw size={28} />
                <strong>{status === 'expired' ? '二维码已过期' : '加载失败'}</strong>
                <span>点击刷新二维码</span>
              </button>
            )}
            {status === 'confirmed' && (
              <div className="qr-mask success">
                <CheckCircle2 size={44} />
                <strong>登录成功</strong>
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm qr-refresh-btn"
            onClick={() => void startFlow(provider, 0)}
            disabled={status === 'loading'}
          >
            <RefreshCw size={13} className={status === 'loading' ? 'spin' : ''} /> 刷新二维码
          </button>
        </div>

        <div className="pan-info">
          <div className={`pan-status-line pan-st-${status}`}>
            {status === 'waiting' || status === 'loading' ? (
              <Loader2 size={17} className="spin" />
            ) : status === 'scanned' ? (
              <ScanLine size={17} />
            ) : status === 'confirmed' ? (
              <CheckCircle2 size={17} />
            ) : status === 'expired' || status === 'error' ? (
              <XCircle size={17} />
            ) : (
              <QrCode size={17} />
            )}
            <span>{message}</span>
          </div>

          {status === 'confirmed' ? (
            <div className="pan-success-card">
              <div className="pan-success-title">
                <CheckCircle2 size={16} /> 已登录{accountName ? `：${accountName}` : ''}
              </div>
              {cookiePreview && <div className="pan-cookie-preview mono">{cookiePreview}</div>}
              <div className="panel-hint">凭据已写入本地并在启动时自动恢复，现在即可访问对应网盘爬虫。</div>
            </div>
          ) : (
            <ol className="pan-steps">
              <li>手机打开并登录 <strong>{curMeta.appName}</strong>。</li>
              <li>使用 App 内「扫一扫」，扫描左侧二维码。</li>
              <li>手机上确认登录后，凭据自动写入并生效。</li>
            </ol>
          )}

          {provider === '115' && (
            <div className="panel-hint">115 默认使用 TV 端设备授权，避免把常用网页登录挤下线。</div>
          )}
          {provider === 'mcloud' && (
            <div className="panel-hint">若提示“需要额外验证”，请先在浏览器登录一次 yun.139.com 完成短信验证后重扫。</div>
          )}
          {provider === '123' && (
            <div className="panel-hint">123 扫码请优先使用手机「123云盘」App 首页扫一扫。</div>
          )}

          <div className="panel-hint">
            凭据仅保存在本机并注入本地爬虫目录。只对<strong>未加固的标准网盘爬虫</strong>生效；配置里原生 ARM 加固的 4K 源无法靠扫码在 PC 解锁。
          </div>
        </div>
      </div>

      <details className="manual-cookie-details">
        <summary>手动粘贴 Cookie（备用，夸克 / UC / 百度 / 115） / 清空手动值</summary>
        <div className="manual-cookie-grid">
          <label>
            <span className="field-label">夸克 Cookie</span>
            <input
              className="input mono"
              type="password"
              value={manualCookies.quark}
              onChange={(e) => setManualCookies((c) => ({ ...c, quark: e.target.value }))}
              placeholder="扫码后自动填入；留空即无"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label>
            <span className="field-label">UC Cookie</span>
            <input
              className="input mono"
              type="password"
              value={manualCookies.uc}
              onChange={(e) => setManualCookies((c) => ({ ...c, uc: e.target.value }))}
              placeholder="扫码后自动填入；留空即无"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label>
            <span className="field-label">百度 Cookie</span>
            <input
              className="input mono"
              type="password"
              value={manualCookies.baidu}
              onChange={(e) => setManualCookies((c) => ({ ...c, baidu: e.target.value }))}
              placeholder="扫码后自动填入 BDUSS 等"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label>
            <span className="field-label">115 Cookie</span>
            <input
              className="input mono"
              type="password"
              value={manualCookies.c115}
              onChange={(e) => setManualCookies((c) => ({ ...c, c115: e.target.value }))}
              placeholder="UID=...; CID=...; SEID=..."
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        </div>
        <div className="form-row" style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveManualCookies()} disabled={manualSaving}>
            {manualSaving ? <Loader2 size={14} className="spin" /> : null} 保存手动修改
          </button>
        </div>
      </details>
    </div>
  );
}
