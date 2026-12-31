import type { PanQrProvider } from './types';

export interface PanProviderMeta {
  id: PanQrProvider;
  label: string;
  appName: string;
  tip: string;
  ttlSec: number;
  pollMs: number;
}

/** 主进程与渲染层共享的 8 家网盘定义。 */
export const PAN_PROVIDERS: PanProviderMeta[] = [
  { id: 'quark', label: '夸克网盘', appName: '夸克', tip: '打开「夸克」App → 右上角扫一扫', ttlSec: 175, pollMs: 2200 },
  { id: 'uc', label: 'UC网盘', appName: 'UC浏览器', tip: '打开「UC浏览器」App → 扫一扫', ttlSec: 175, pollMs: 2200 },
  { id: 'baidu', label: '百度网盘', appName: '百度网盘', tip: '打开「百度网盘」App → 右上角扫一扫', ttlSec: 175, pollMs: 350 },
  { id: 'tianyi', label: '天翼云盘', appName: '天翼云盘', tip: '打开「天翼云盘」App → 扫一扫', ttlSec: 175, pollMs: 2500 },
  { id: '115', label: '115网盘', appName: '115 App', tip: '打开「115网盘 / 115生活」App → 扫一扫（TV 端授权）', ttlSec: 160, pollMs: 2200 },
  { id: 'mcloud', label: '移动云盘', appName: '中国移动云盘', tip: '打开「中国移动云盘」App → 扫一扫', ttlSec: 290, pollMs: 2100 },
  { id: 'xunlei', label: '迅雷云盘', appName: '迅雷 App', tip: '打开「迅雷」App → 扫一扫确认登录', ttlSec: 115, pollMs: 2000 },
  { id: '123', label: '123云盘', appName: '123云盘', tip: '打开「123云盘」App → 首页「扫一扫」', ttlSec: 175, pollMs: 1200 },
];
