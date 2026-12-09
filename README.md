# UltraQuota v1.4.0 — Google AI Ultra 查余量 · 给建议 · 一键调用 · 自动记账一条龙

一套**零后端、纯本地、隐私优先**的 Google AI Ultra 算力管家与调度台，把 **查实时余量 → 算最优调度建议 → 一键排队调用 → 自动核减账本与停表** 打通成一个闭环，包含两个可独立运行、也可零配置联动的形态：

1. **Chrome MV3 扩展（`extension/`）**：
   - **查余量（含 Nano Banana 3 每日免费图 + GCP 赠金实时余额）**：1 秒静默查齐 Colab 算力点、Google Flow 积分与重置日、Drive 30TB 存储、Vertex / AI Studio GCP 赠金实余，并内置 **Flow 免费生图 · NB3（0 积分 · Nano Banana 3，1K 600 + 2K 300 = 900 张/日，另含 2.1 1,000 张/日、8K 超分 50 次/日、拆层 120 次/日）** 每日计数池，多账号自动分池。
   - **给建议**：纯本地规则引擎自动换算 Flow 距月底重置**日均可花积分**、**今日免费生图剩余张数**、Colab **L4 / A100 预计可跑时长与性价比选卡**、AI Studio 赠金利用与 Colab 活跃计费止损提醒，每条建议自带一键调用按钮。
   - **直接调用 + 自动记账**：内置 **Google Flow 免费生图（0 积分自动切 Image 模式计张数）& 视频队列（自动二次对账实扣积分）** 与 **Colab 一键启停 + ComfyUI FastH3 排队出片**（本地拖拽参考图存 IndexedDB + 队列清空自动关机），所有消耗自动写入日/月账本。
2. **原生 macOS 右上角可折叠浮窗（`macos-hud/` → `算力余量.app`）**：
   - SwiftUI + AppKit 磨砂玻璃浮窗，升级为 **`余量 | 调用 | 日/月 | 记账`** 四标签页：首页直接显示「今日算力建议」与「扩展调用队列」，切到「调用」页即可一键控制 Colab 启停、直达 Flow / FastH3 / AI Studio 并实时追踪自动计账。
   - 内置纯本机回环 `127.0.0.1:17890/push` 接收器，Chrome 扩展实时直推至桌面浮窗，**零 Node 后端依赖**。

---

## 界面预览

| macOS 浮窗 · 余量与今日建议 | macOS 浮窗 · 一键调用与队列 |
| :---: | :---: |
| ![macOS 浮窗余量与建议](docs/screenshots/macos-hud-expanded.png) | ![macOS 浮窗调用页](docs/screenshots/macos-hud-call.png) |

| Chrome 扩展弹窗 · 建议 + 快捷调用 | 算力调用与任务队列（一条龙） |
| :---: | :---: |
| ![Chrome 扩展弹窗](docs/screenshots/popup.png) | ![算力调用与任务队列](docs/screenshots/dashboard-studio.png) |

| 账户余量总览与三联调度建议 | 每日 / 每月自动账单 |
| :---: | :---: |
| ![账户余量总览](docs/screenshots/dashboard-overview.png) | ![每日每月统计](docs/screenshots/dashboard-analytics.png) |

<p align="center">
  <img src="docs/screenshots/macos-hud-collapsed.png" alt="macOS 右上角折叠胶囊" width="280" />
</p>

---

## 核心特性

- **智能算力调度与防浪费建议（纯本地计算，零 API 费用）**：
  - **Flow 月底防清零 & NB3 0 积分免费生图**：解析账号真实重置日期，自动计算距重置天数与日均可花积分；同步展示 **今日免费生图余量（Nano Banana 3 · 0 积分 · 1K 600 + 2K 300/日，另含 8K 超分 50/日与拆层 120/日，中文密字可切 2.1 1,000/日）**，提示先白嫖免费生图出角色/场景底图再喂给 FastH3 渲染视频。
  - **Colab GPU 选卡与止损**：自动换算 L4（2 CU/h）与 A100（11.8 CU/h）可跑时长；若检测到活跃 GPU 会话 `> 0`，立即置顶红色「立即止损」建议与一键停表按钮。
  - **AI Studio 赠金 & Drive 提效**：提示把提示词扩写/脚本推理优先走 Gemini API 抵扣赠金，把 Colab CU 留给视频渲染。
- **Colab 一键启停 + ComfyUI FastH3 排队出片**：一键触发 Colab「全部运行」、自动确认 Drive 挂载弹窗并抓取 `trycloudflare.com` 隧道；本地拖拽参考图排队生成 OmniRef / FL2VA 视频；支持「队列清空后自动关机停表」，完成后自动按实扣差额或 GPU 费率入账。
- **Google Flow 视频队列 + 积分自动对账**：复用已登录 `flow.google.com` 项目页顺序排队提交提示词，出片后二次读取余额，把真实扣除的积分写入每日/每月账本并标注在任务卡上。
- **< 1 秒一键静默查 4 项真实余量**：借助 Service Worker 计时通道绕过 Chrome 后台标签页 60 秒节流限制，不抢焦点；多 Google 账号自动按邮箱隔离分池。
- **每日 / 每月账本与自定义 AI 池**：支持近 7 日柱图、近 30 日按日表、12 个月汇总表、UTF-8 CSV 导出、JSON 完整备份恢复，并支持添加 OpenRouter / Claude / ChatGPT / Midjourney / 火山引擎等自定义配额池。
- **Chrome 扩展 ↔ macOS 浮窗零后端直推**：每次同步或任务状态更新静默 POST 至 `http://127.0.0.1:17890/push`，macOS 浮窗实时刷新并缓存至 `~/.ultraquota/latest-report.json`。

---

## 隐私与安全边界

| 检查项 | 策略 |
| :--- | :--- |
| Manifest 权限 | 仅 `storage`、`tabs`、`scripting`、`alarms`、`notifications` |
| 默认主机访问范围 | 安装时严格限定 5 个官方域：`colab.research.google.com`、`flow.google.com`、`drive.google.com`、`aistudio.google.com`、`console.cloud.google.com` |
| 按需动态授权 | 仅在用户主动连接 ComfyUI 隧道时，通过 `optional_host_permissions` 按需弹窗申请 `trycloudflare.com`、`ngrok-free.app`、`127.0.0.1`、`localhost`（拒绝任意其他外部域名） |
| 禁止权限 | 零 `<all_urls>`、零 `https://*/*`、零 `cookies`、零 `debugger`、零 `eval` / `new Function` |
| 数据存储 | 账本存本地 `chrome.storage.local`，参考图存本地 IndexedDB；桌面浮窗缓存仅存于 `~/.ultraquota/latest-report.json` |

---

## 快速安装与使用

### 1. 安装 Chrome 扩展

1. 从 [Releases](https://github.com/diankourenxia/ultra-quota/releases/latest) 下载 **`ultra-quota-1.4.0.zip`** 并解压（或直接加载本仓库的 `extension/` 目录）。
2. 在 Chrome 地址栏打开 `chrome://extensions/`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择解压后的目录。
4. 点击浏览器右上角 **UltraQuota** 图标 → 点击 **一键同步 4 项余量**，立即查看余额、今日调度建议并一键发起 Flow / FastH3 调用。

### 2. 编译并启动 macOS 右上角浮窗（可选）

```bash
# 编译、签名并安装到 /Applications/算力余量.app（需 macOS 14+ 与 Xcode Command Line Tools）
npm run build:hud

# 启动浮窗（默认以右上角折叠胶囊运行）
open /Applications/算力余量.app
```

---

## 开发、测试与一键发布

```bash
# 运行全部隐私契约、回环安全、建议引擎与任务队列单测
npm test

# 重新生成多尺寸 PNG 图标
npm run icons

# 打包可分发 Chrome 扩展 ZIP (dist/ultra-quota-1.4.0.zip)
npm run pack

# 编译并安装 macOS 桌面浮窗 (/Applications/算力余量.app)
npm run build:hud

# 一键执行全量发布流程（单测 + 扩展 ZIP 打包 + macOS 浮窗编译安装）
npm run release
```

## License

[MIT](LICENSE)
