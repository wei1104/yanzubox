# yanzubox

**模仿手机端 TVBox 体验打造的 Windows 桌面影视盒**（Electron + 独立 `mpv` 播放器）。它把手机端 TVBox 熟悉的「导入订阅源 → 选片/搜片 → 自动换源 → 切线路选集 → 播放器看片」整套用法搬到电脑大屏上，同时升级为**豆瓣风片单首页 + 奈飞式深色视觉**，兼容 TVBox 影视源与直播源，并额外加入跨源聚合搜索、网盘扫码登录、智能去广告与本地 DNS/CDN 加速。

### 与手机端 TVBox 的对应关系

| 手机端 TVBox 的习惯 | 在 yanzubox 桌面版中的对应 |
| --- | --- |
| 填入 TVBox 订阅/配置接口加载站点与直播源 | 直接粘贴 TVBox 订阅地址（`sites` + `lives`），兼容蜘蛛爬虫 `csp_*` 与 CMS JSON 接口 |
| 首页频道分类选片、站内搜片 | 豆瓣风 5 大分类海报墙选片，点击豆瓣卡片自动搜索所有已开启源，也可顶部搜索框直接搜 |
| 同一部片切换不同「源」和播放线路 | 详情弹窗内置「切换来源」与「播放线路」，完全同名结果跨源自动合并 |
| 内置 IJK / Exo 播放器看片 | 调用独立 `mpv` 播放器（内置 uosc 界面与缩略图预览），与主界面底部播放栏实时联动 |
| 手机端要各种插件或跳转换取广告 | 桌面端专属：离线 OCR 识别跳过片头博彩/卖货广告 + 字幕广告实时过滤（手机 TVBox 没有的能力） |

## 立即下载（Windows 安装包 / 便携版）

不想自己编译源码，直接前往 **GitHub Releases** 下载成品（内置 `mpv` 播放器与精简 JRE，无需另装 Java）：

### **[点此前往 Releases 下载最新版](https://github.com/wei1104/yanzubox/releases/latest)**

- **安装版 `yanzubox-1.0.7-setup.exe`**（推荐）：可选安装目录、自动创建桌面快捷方式。
- **便携版 `yanzubox-1.0.7-portable.exe`**：单文件免安装，下载后双击即可运行。
- **首次运行提示**：安装包未购买商业代码签名，若弹出 Windows SmartScreen 蓝色提示，点击「更多信息」→「仍要运行」即可。
- **重要：软件不内置任何影视源**。豆瓣片单首页开箱即可浏览，但要播放影片需先在「右上角齿轮设置与源 → 影视源订阅」里粘贴你自己的 TVBox 订阅地址（或 CMS 源接口），保存并开启后即可搜索点播、使用聚合搜索与去广告功能。

## 界面预览

> 以下截图均来自实际运行版本（1440×900 窗口实拍）；片单与封面来自豆瓣实时接口，详情页用于演示多来源聚合切换（站点名称仅为演示环境示例）。

**豆瓣风推荐首页**：推荐 / 热门电影 / 热播剧集 / 热播综艺 / 热播动漫 5 大分类，右上角显示当前可搜索影视源状态。

![豆瓣风推荐首页](docs/screenshots/01-home-recommend.jpg)

**热播动漫分类片单**：题材标签筛选（热门 / 高分 / 日本动画 / 国产动画等）、豆瓣评分角标与「换一换」。

![热播动漫分类片单](docs/screenshots/02-category-anime.jpg)

**跨源聚合详情弹窗**：点击豆瓣卡片自动搜索所有已开启影视源，同名影片自动打开详情，支持一键切换多个来源、多条播放线路与选集。

![跨源聚合详情弹窗](docs/screenshots/03-detail-sources.jpg)

**智能去广告与缓冲 / CDN 加速设置**：离线画面识别开关、字幕广告过滤、已学习的片头跳过记忆管理，以及四档缓冲预设与自定义滑块。

![智能去广告与缓冲加速设置](docs/screenshots/04-smart-ad-settings.jpg)

## 核心功能亮点

- **定位：手机端 TVBox 的 PC 大屏复刻与增强**：保留 TVBox 最核心的订阅源生态、点播 + 直播双模式、多源切换和爬虫扩展能力，把操作逻辑适配到桌面大屏与键鼠，并针对 PC 观看场景补齐桌面级增强。
- **豆瓣风片单首页**：顶部 5 大分类「推荐 / 热门电影 / 热播剧集 / 热播综艺 / 热播动漫」+ 题材筛选标签 + 豆瓣评分卡片网格；点击豆瓣卡片自动搜索全部已开启影视源，完全同名自动打开详情（支持多来源切换），相近结果给出候选列表，带实时搜索进度弹窗。
- **智能去广告**：后台无窗口抽帧 + Windows 离线 WinRT 中文 OCR 识别「澳门新葡京/百家乐/娱乐城」等博彩推广与「加微信/扫码卖货」片头，确认后自动跳过并写入「站点 + 剧集」两级记忆（后续剧集秒跳，可一键撤销）；字幕广告用 mpv `sub-filter-jsre` 实时隐藏；支持手动快进跳过与「把当前位置记为正片起点」。
- **缓冲时间调节**：极速起播 0.5s / 均衡 2s / 稳定防卡 5s / 深度缓冲 10s 四档预设 + 0.5~20s 自定义滑块，播放中热更新立即生效。
- **DNS / CDN 加速**：本地 `127.0.0.1` 加速代理（不改系统网卡 DNS），DoH + TCP 延迟实测优选 CDN 节点 IP 直连、失败自动回退系统 DNS；点播 m3u8 切片并发预取与 LRU 缓存，切集自动清理上一集预取队列；网盘分块流与回环流自动直连，直播仅走优选 IP。
- **多源管理 + 跨源聚合搜索**：不内置任何默认源，支持多订阅源增删启停、单站点两级启停、同名结果合并与多源线路切换。
- **8 家网盘扫码登录**：夸克 / UC / 百度 / 天翼 / 115 / 移动 / 迅雷 / 123 扫码登录免手动复制 Cookie。
- **增强 mpv 体验**：内置 uosc、thumbfast 进度条缩略图与中文右键/OSC 定制（`resources/mpv/portable_config`），独立播放器窗口与主界面播放栏联动。

## 界面与交互细节
- 顶部固定深色渐变导航栏（品牌红标 + 首页/直播/收藏/记录导航 + 展开式搜索框 + 网盘快捷入口 + 设置入口）。
- 豆瓣风「选影视」首页：5 大分类标签 + 题材二级筛选 + 换一换 + 豆瓣评分海报网格（加载更多分页）；有观看历史时展示 **继续观看** 横向片架（16:9 封面 + 红色进度条，点击直接续播上次位置）。
- 点击豆瓣卡片弹出实时聚合搜索进度窗：展示已完成站点数与命中进度，同名结果自动汇总并打开详情（多来源切换 + 多线路 + 选集网格），仅有相近结果时提供候选列表手动挑选。
- 全站统一 `#141414` 深色底与 `#e50914` 奈飞红按钮/徽标。
- **无边框一体化标题栏**：去除 Windows 原生白色标题栏（`frame: false`），顶部导航栏即为窗口拖拽区（支持拖动移动、拖到屏幕边缘 Aero Snap、双击切换最大化/还原），右侧内嵌深色自绘「最小化 / 最大化·还原 / 关闭」按钮（关闭悬停红 `#e81123`），边缘拉伸缩放、Alt+F4 与任务栏交互全部保留。
- **专属 YZ 图标**：`build/icon.png` / `build/icon.ico`（16–256 多尺寸）/ `build/icon.svg` 源文件：黑曜石圆角方块底 + 向前倾斜的几何粗体渐变红 `YZ` 字母标，窗口任务栏与安装包均使用同一图标。
- **响应式窗口适配**：窗口最小尺寸放开至 760×520，启动尺寸按当前显示器工作区自适应；内边距（`--page-pad`）与轨道卡片宽度（`--rail-w`）采用流式 `clamp()` 变量，顶栏在窄屏下按断点分级收缩（搜索框弹性变窄 → 网盘按钮收成图标 → 品牌文字收成红标图标，文字强制不换行）；矮屏自动收起 Hero 简介并取消负边距重叠；网格列数、详情弹窗、剧集按钮、二维码面板、直播分组与频道列数均随窗口尺寸自动调整。

## 打包产物（`release/`）

- `yanzubox-1.0.7-setup.exe`：NSIS 安装包（可选安装目录、桌面快捷方式）
- `yanzubox-1.0.7-portable.exe`：便携版单文件 EXE
- `win-unpacked/yanzubox.exe`：免安装目录版

包内已内置 **mpv** 与精简 **JRE 17**（`resources/jre`，约 31MB，由 JDK 17 `jlink` 按爬虫实际依赖裁剪生成），目标 Windows 机器无需另装 Java 或播放器即可运行爬虫和播放视频。

## 从源码克隆与运行（GitHub 仓库）

为保持仓库轻量并避开 GitHub 单文件 100MB 限制，`resources/mpv/mpv.exe`（官方二进制）与 `resources/jre/`（本地构建产物）**不纳入 git**；其余 Java 运行依赖（`resources/libs`、`resources/dex2jar`、`resources/stdspider`）和已预编译/打过 `org.json` 补丁的 `resources/spider-host/build/` 均已随仓库提供。

首次克隆后（Windows 10/11，需 Node.js 22+；生成 JRE 另需本机装有 JDK 17+ 或设置 `JAVA_HOME`）：

```bash
npm install
npm run setup:runtime   # 自动下载 mpv 官方最新 mpv.exe 并用 jlink 生成精简 JRE（已存在则自动跳过）
npm run dev             # 开发模式启动
```

构建与测试：

```bash
npm run typecheck
npm test
npm run build          # 输出到 out/
npm run dist:dir       # 构建免安装目录版 release/win-unpacked
npm run dist           # 构建 NSIS 安装包 + 便携版
```

也可设置环境变量 `YANZU_MPV` 指向本机已有的 `mpv.exe`、`YANZU_JAVA` 指向本机 `java.exe` 来替代内置运行时。

## 多订阅源与聚合搜索

- **不内置默认源**：软件本身不带任何预置订阅地址，首次启动为空的源列表，由用户自行添加。
- **多源管理**：在「设置与源 → 影视源订阅」中可一次粘贴一个或多个 TVBox 订阅地址，支持单独开启/关闭、重命名、在线刷新与删除；每条订阅独立缓存（`data/source-cache/`），开关源即时生效。
- **两级启停**：既可开关整条订阅源，也可在「站点启停与聚合搜索范围」里单独开关具体站点（或用筛选后批量开关）；开关不会改变其他站点的 `key`，不影响播放历史与收藏对应关系。
- **跨源聚合搜索**：并发搜索所有已开启、支持搜索的站点，单站超时隔离；边搜边出结果（实时显示已完成站点数与命中数），同名结果跨源合并、同一来源去重，支持按来源筛选与一键跳转详情切换多源线路。
- **URL 解析**：相对 `ext`/`jar`/`spider`/直播地址均按各自所属订阅的 URL（含跳转后的最终地址）解析；订阅 JSON 兼容注释与尾逗号。

### 外部加固配置兼容情况（测试记录，非内置源）

外部某测试配置共 99 个站点，全部声明为 `csp_*Guard`。脱壳恢复与标准替代后实测在 Windows 下支持其中 **34 个**（含 **16 个网盘 4K 源**映射到脱壳后的纯 JVM 类，见 `wex4k-spider.jar`），其余仅名字相近的替代映射经实测不可用仍标记不可用：

- **2 个豆瓣源**（`NewDouBanGuard` → 标准 `Douban`）：标准类只提供片单（`browseOnly`），点击卡片可在详情弹窗里一键「在可播放源中搜索同名影片」。
- **7 个 B 站源**（`BiliGuard` → `csp_Bili`）：合集/戏曲/歌曲/少儿/小学/初中/高中教育，直连 B 站搜索回退 + `playurl` 直链。
- **9 个新映射源**（全部经过「详情解析 + 本机 mpv 实播」验证，UI 标记 `标准替代`）：
  - 影视：`WexAiGuLuGuard` → `Gulu`（咕噜秒播；上游私有加密接口对高频并发有严格频率风控，宿主已对其做串行队列 + 1.2s 最小间隔限速，默认首页落在更稳定的 B 站源）、`WexAiDuBoKuGuard` → `Duboku`（独播，`categoryUnsupported`，首页推荐 + 搜索）、`WexAiIkanBotGuard` → `Ikanbot`（爱看采集）
  - 短剧：`DuanJuAiXingYaGuard` → `ShortXingya`（星芽）、`ManJuAiHeMaGuard` → `ShortHema`（河马）
  - 音乐 / 电台：`MusicAiKuWoGuard` → `Kuwo`（酷我）、`MusicAiQingTingGuard` → `QingtingFM`（蜻蜓电台直播流）
  - 听书 / 动漫替代：`BookYunTingGuard` → `TingJinxia`、`AnimeVivyTVGuard` → `AnimeGiri`
- **直播源**：内置 2 个 M3U 直播源（公开 IPTV 单链接存在上游失效，播放/自检会自动在候选线路中回退；mpv 启动参数含 `--ytdl=no`）。
- **其余 81 个 ARM Guard 站点**：JAR 内的逻辑加密在 `wexguard_v8.so`（ARM64 原生库）里，Windows x64 JVM 无法加载。设置页「站点支持诊断」逐条列出原因，不伪装可用、不抛 JNI 错误。

### 关于网盘登录类 4K 站点

1. 上述 4K 站点本体为 ARM 加固壳，PC 无法运行其原生逻辑，填 Cookie 也无法解锁；
2. 标准网盘爬虫（如非加固配置里的 `PanQuark` / `PanUC`）需要用户 Cookie：设置页新增「网盘 Cookie（可选）」面板（夸克 / UC / 百度），保存后通过 `panCookies` 传给 `SpiderRunner.seedPanCookies` 写入爬虫实际读取的 `TVBox/quark_cookie.txt`、`uc_cookie.txt`（JSON `{"cookie":...}`）与 `baidu.txt`；
3. 非 B 站的 TVBox 本地代理地址（`http://127.0.0.1:-1/proxy?do=...`）由内置 **本地 HTTP 代理桥**（`src/main/proxy-bridge.ts`）接管，转发给爬虫的 `proxy(HashMap)` 方法（独立 JVM 池，支持 302 跳转与字节流返回，支持 Range 参数透传）。

### 网盘扫码登录（支持 8 家：夸克 / UC / 百度 / 天翼 / 115 / 移动 / 迅雷 / 123）

设置页最上方「网盘扫码登录（支持 8 家网盘）」面板（顶部导航「网盘」按钮直达），4×2 响应式标签网格（窄屏自动降为 3 列 / 2 列），无需手动复制 Cookie：

- **夸克网盘**：官方 CAS（`uop.quark.cn` `client_id=532`）token → 本地 `qrcode` 渲染 → 轮询（`50004001` 等待 / `50004002` 过期）→ `account/info?st=` 换 `__pus` + config 接口补 `__puus` → 写入 `quark_cookie.txt`（JSON `{"cookie":...}`）。已实测真实扫码完整闭环成功。
- **UC 网盘**：`api.open.uc.cn` CAS `client_id=529` 取 token → 二维码内容 `su.uc.cn/4_fzMj2?...` → POST 轮询（表单 `client_id=381`，`50004001` 等待）→ `drive.uc.cn/account/info?st=` 提取 `__pus`（及 `__puus`）→ 写入 `uc_cookie.txt`。
- **百度网盘**：`getqrcode` 官方二维码原图 → `channel/unicast` 长轮询 → `qrbdusslogin` 换 `BDUSS/STOKEN` → 写入 `baidu.txt`（裸 Cookie 串）。
- **天翼云盘**：`loginUrl` 重定向提取 `lt/reqId` → `appConf.do` → `getUUID.do` → 官方二维码图 `image.do`（失败回退本地渲染解码后 `encodeuuid` URL）→ `qrcodeLoginState.do`（`-11001`/`-20099` 过期、`-11002` 已扫、其余含 `-106` 为等待、`0` 带 `redirectUrl` 成功）→ 单次不跟随取 `Set-Cookie` → `getUserBriefInfo` 拿 `sessionKey` → MD5 签名换 `accessToken` → 写 `TVBox/cloud189.txt`（含 `Cookie`/`sessionKey`/`accessToken`/`expiresIn` 的 JSON，与内置爬虫 `merge/b/l` 格式一致）。
- **115 网盘**：`qrcodeapi.115.com` 取 `uid/time/sign`（`tv` 端授权不挤掉网页登录）→ 官方二维码 PNG → `/get/status/` 轮询 `data.status`（`0` 等待、`1` 已扫、`2` 成功、`-1` 过期、`-2` 取消）→ `passportapi.115.com` 换 `data.cookie`（`UID/CID/SEID`）→ 写 `TVBox/115.txt` 与 `115_cookie.txt` 并保存到设置。
- **移动云盘（139）**：官方网页扫码协议（拉 RSA 公钥 → RSA PKCS1 封装会话密钥 → `mcloud-sign` MD5 签名 + AES-256-CBC 请求体 → `user/thirdlogin` 解密 AES-128-ECB 内层 `data`）。状态码 `200059541` 等待、`200059548` 已扫、`200059542` 过期、`200059549` 取消；成功后生成 `base64("pc:account:token")` 凭据 → 写 `TVBox/mcloud_token.txt`、`mcloud_authorization.txt` 并保存到设置。提示风控验证时先登录 `yun.139.com` 完成短信验证。
- **迅雷云盘**：官方 OAuth2 Device Code（`xluser-ssl.xunlei.com/v1/auth/device/code` 返回 `verification_uri_complete` 与 `device_code`）→ 轮询 `/v1/auth/token`（`authorization_pending` 等待）→ `/v1/user/me` 拉昵称/sub → 写 `TVBox/xunlei.txt`（含 `token_resp`/`deviceid`/`username` 的会话 JSON，与内置 `merge/b/X` 一致）。
- **123 云盘**：官方接口 `https://user.123pan.cn/api/user/qr-code/generate`（`platform: web`）拿 `url`+`uniID` → 本地渲染二维码 → 轮询 `user/qr-code/result`（外层 `code:0` 且 `loginStatus` `0` 等待/`1` 已扫/`2` 拒绝/`4` 过期；外层 `code:200` 表示确认成功取 `data.token`）→ 尽力拉取用户信息 → 写 `TVBox/cloud123.txt`（含 `AccessToken` 与秒级 `refresh_token_expire_time`，与内置 `merge/b/m` 一致）。

**持久化与清除**：夸克/UC/百度 Cookie 存于 `settings.json` 并由宿主每次请求自动铺盘；其余网盘的会话文件同时记录在 `userData/data/pan-credentials.json`，每次启动自动重新铺到 `<tmpdir>/tvbox-ext/TVBox/`（避免系统临时目录重启清理后失效），保存后自动重启 JVM 爬虫宿主立即生效。标签上显示「已配置」并提供「清除凭据」按钮，同时删除本地文件与设置项。

源码模块：`src/main/netdisk-login.ts`（纯 Node 协议实现）、`src/main/pan-credential-store.ts`（持久化与铺盘）、`src/shared/pan.ts`（共享供应商配置）、`src/renderer/src/components/PanLoginPanel.tsx`。

#### 上游风控保护

主进程对同一爬虫类的调用按类串行排队并强制最小间隔（Gulu 1.2s、其它非 B 站 250ms、B 站 40ms），新增分类结果缓存（3 分钟 TTL），避免首页多轨道并发触发上游限流。外部解析接口（`parse=1`）改为最多 6 路并行竞速。

### 非加固自定义 JAR 支持

非 `Guard` 的 `csp_` 站点若带 `site.jar`，或配置根 `spider` 声明了未加固 JAR，会自动下载（支持 `;md5;` 后缀并校验 MD5）→ dex2jar 转换 → 独立 `JarHostPool` 运行；下载时识别 `wexguard` 加固资产并明确拒绝。

## 宿主补丁与桩（复现说明）

`resources/spider-host/build/` 除常规编译产物外，还包含两项定制：

1. **Android 语义 `org.json` `getString`**：官方 `json-20240303.jar` 对数字字段 `getString` 直接抛异常，而 Android 会转字符串（实测修复 `QingtingFM`、`BiliYS` 等）。用 `scripts/PatchOrgJson.java` 以 ASM 改写 `getString` 后输出到 `build/org/json/`，优先于 `libs/json-20240303.jar` 加载：
   ```bash
   ASM_JAR="resources/dex2jar/dex-tools-v2.4/lib/asm-9.5.jar"
   JSON_JAR="resources/libs/json-20240303.jar"
   javac -cp "$ASM_JAR" -d "$TEMP" scripts/PatchOrgJson.java
   java -cp "$TEMP;$ASM_JAR;$JSON_JAR" PatchOrgJson "$JSON_JAR" "resources/spider-host/build"
   ```
   （桩或 `SpiderRunner.java` 改动会通过 `.host-sources-stamp` 自动触发 `javac` 重编译，不会覆盖 `build/org/json/` 下的补丁类。）
2. **补桩**：`android.content.ContentResolver` / `ContentValues`、`android.os.CancellationSignal`、`android.provider.Settings$Secure`、`spiderhost.JsonCompat`。

## 常用命令

```bash
npm run typecheck
npm test
npm run dist:dir     # 构建 release/win-unpacked
npm run dist         # 构建 NSIS 安装包 + 便携版
```

自检（无窗口跑真实配置、爬虫、mpv）：

```bash
YANZU_SELFTEST=1 YANZU_SELFTEST_MPV=1 YANZU_SELFTEST_OUT=/path/result.json ./release/win-unpacked/yanzubox.exe --selftest
```

> **注意**：从某些基于 Electron 的终端/助手宿主启动 Electron 应用时，若父环境带有 `ELECTRON_RUN_AS_NODE=1`，应用会被当成纯 Node 启动并报 `bad option: --selftest`（退出码 9）。请先在子进程环境中清除 `ELECTRON_RUN_AS_NODE` 和 `NODE_OPTIONS` 再启动。

## 免责声明

本项目仅供学习与技术交流使用。软件本身不内置、不上传任何影视资源或默认订阅地址，所有影视源与播放内容由用户自行添加和承担相应责任。
