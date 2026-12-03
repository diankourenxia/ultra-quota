# UltraQuota v1.1 — Google AI Ultra 算力调度、余量雷达与 macOS 桌面浮窗

一套**零后端、纯本地、隐私优先**的 Google AI Ultra 一条龙算力工作台与余量账本，包含两个可独立运行、也可零配置联动的形态：

1. **Chrome MV3 扩展（`extension/`）**：集 **余量静默查询**（Colab 算力点 / Google Flow 积分 / Drive 30TB / AI Studio 赠金）、**算力调用与任务队列**（Colab 一键启停抓隧道 + ComfyUI FastH3 排队出片 + Google Flow 视频队列）与 **每日 / 每月自动核减账本** 于一体，开机→出片→核减消耗→关机停表一条龙闭环。
2. **原生 macOS 右上角可折叠桌面浮窗（`macos-hud/` → `算力余量.app`）**：SwiftUI + AppKit 磨砂玻璃浮窗 + 顶部状态栏常驻，默认折叠为极简胶囊（有任务运行时自动显示 `跑N·待M` 进度徽章）；内置仅监听本机回环的 `127.0.0.1:17890/push` 接收器，直接接收 Chrome 扩展实时推送，**无需任何 Node 服务或云端后端**。

---

## 界面预览

| macOS 折叠胶囊 | macOS 展开浮窗 |
| :---: | :---: |
| ![macOS 折叠胶囊](docs/screenshots/macos-hud-collapsed.png) | ![macOS 展开浮窗](docs/screenshots/macos-hud-expanded.png) |

| Chrome 扩展弹窗 | 算力调用与任务队列（一条龙） |
| :---: | :---: |
| ![Chrome 扩展弹窗](docs/screenshots/popup.png) | ![算力调用与任务队列](docs/screenshots/dashboard-studio.png) |

| 账户余量总览 | 每日 / 每月自动账单 |
| :---: | :---: |
| ![账户余量总览](docs/screenshots/dashboard-overview.png) | ![每日每月统计](docs/screenshots/dashboard-analytics.png) |

---

## 核心特性

- **Colab 一键启停 + ComfyUI FastH3 排队出片**：直接在扩展内一键触发 Colab「全部运行」、自动确认 Drive 挂载弹窗并抓取 `trycloudflare.com` 隧道地址；本地拖拽参考图（存于扩展 IndexedDB，不占同步配额）排队生成 OmniRef / FL2VA 视频；支持「队列清空后自动关机停表」，完成后自动按实扣差额或 GPU 费率把 CU 消耗记入当日 / 当月账本。
- **Google Flow 视频队列 + 积分自动对账**：复用当前已登录的 `flow.google.com` 项目页顺序排队提交提示词，提交前自动记录积分基线，出片后二次读取余额，将真实扣除的 Flow 积分自动写入账本并标注在任务卡片上。
- **< 1 秒一键静默查 4 项真实余量**：复用已打开且未休眠的 Chrome 标签页读取页面可见余额，借助 Service Worker 计时通道绕过后台标签页 60 秒节流限制；未打开或休眠时后台临时采集后立即关闭。
- **Colab 防忘关计费红灯 + 可跑时长估算**：检测到 Colab 活跃 GPU 会话 `> 0` 时，扩展角标与 macOS 浮窗同步变红告警，弹窗与看板均支持「一键关机停表」；自动按 L4（2 CU/h）与 A100（11.8 CU/h）换算预计可运行时长。
- **多账号分池 + 自定义配额池 + CSV/JSON 导出**：切换 Google 账号自动按邮箱隔离分池；支持添加 OpenRouter / Claude / ChatGPT / Midjourney / 火山引擎等自定义池，支持近 7 日柱图、30 日按日表、12 个月汇总表及完整 JSON 备份恢复。
- **Chrome 扩展 ↔ macOS 浮窗零后端直推**：每次同步或任务状态更新自动静默 POST 至 `http://127.0.0.1:17890/push`（未开浮窗静默跳过），macOS 浮窗实时刷新并缓存至 `~/.ultraquota/latest-report.json`。

---

## 隐私与安全边界

| 检查项 | 策略 |
| :--- | :--- |
| Manifest 权限 | 仅 `storage`、`tabs`、`scripting`、`alarms`、`notifications` |
| 默认主机访问范围 | 安装时严格限定 4 个官方域：`colab.research.google.com`、`flow.google.com`、`drive.google.com`、`aistudio.google.com` |
| 按需动态授权 | 仅在用户主动连接 ComfyUI 隧道时，通过 `optional_host_permissions` 按需弹窗申请 `trycloudflare.com`、`ngrok-free.app`、`127.0.0.1`、`localhost`（拒绝任意其他外部域名） |
| 禁止权限 | 零 `<all_urls>`、零 `https://*/*`、零 `cookies`、零 `debugger`、零 `eval` / `new Function` |
| 数据存储 | 账本存本地 `chrome.storage.local`，参考图存本地 IndexedDB；桌面浮窗缓存仅存于 `~/.ultraquota/latest-report.json` |

---

## 目录结构

```text
ultra-quota-extension/
├── extension/              # 独立 MV3 Chrome 扩展源码（可直接加载）
│   ├── manifest.json
│   ├── background.js       # 后台静默采集、alarms 定时、角标告警、本地 17890 直推
│   ├── popup.{html,js}     # 工具栏快捷弹窗
│   ├── dashboard.{html,js} # 完整账本看板（总览 / 日月统计 / 设置与备份）
│   ├── shared/             # 纯本地账本引擎、DOM 读取器、无依赖 SVG 图表
│   ├── styles/             # Achromatic Ledger 极简账本样式与设计 Token
│   └── assets/             # 内置 Geist / Geist Mono 字体与多倍 PNG 图标
├── macos-hud/              # 原生 macOS SwiftUI + AppKit 右上角可折叠浮窗
│   ├── Sources/main.swift  # 浮窗 UI + 状态栏菜单 + 127.0.0.1:17890 本地直推接收器
│   └── build.sh            # 一键编译、生成 AppIcon.icns、签名并安装到 /Applications/算力余量.app
├── scripts/                # 图标生成与 ZIP 打包脚本
├── tests/                  # 隐私权限契约与多账号/账本单测
├── docs/screenshots/       # 高清实拍截图
└── dist/                   # 打包产物 ultra-quota-1.0.0.zip
```

---

## 快速安装与使用

### 1. 安装 Chrome 扩展

1. 下载并解压 `dist/ultra-quota-1.1.0.zip`（或直接使用本仓库的 `extension/` 目录）。
2. 在 Chrome 地址栏打开 `chrome://extensions/`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择 `extension/` 目录。
4. 点击浏览器右上角 **UltraQuota** 图标 → 点击 **一键同步 4 项余量** 即可查回当前登录 Google 账号的全部实时余量。

### 2. 编译并启动 macOS 右上角浮窗（可选）

```bash
# 编译、签名并安装到 /Applications/算力余量.app（需 macOS 14+ 与 Xcode Command Line Tools）
npm run build:hud

# 启动浮窗（默认以右上角折叠胶囊运行）
open /Applications/算力余量.app
```

浮窗启动后即自动监听本机 `http://127.0.0.1:17890/push`：在 Chrome 中使用 UltraQuota 扩展同步一次，右上角桌面胶囊就会立即显示实时余额并持久化缓存。

---

## 开发、测试与一键发布

```bash
# 运行全部隐私契约、回环安全与账本单测
npm test

# 重新生成多尺寸 PNG 图标
npm run icons

# 打包可分发 Chrome 扩展 ZIP (dist/ultra-quota-1.1.0.zip)
npm run pack

# 编译并安装 macOS 桌面浮窗 (/Applications/算力余量.app)
npm run build:hud

# 一键执行全量发布流程（单测 + 扩展 ZIP 打包 + macOS 浮窗编译安装）
npm run release
```
