# 守望先锋小助手 (OWCompanion)

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D4?style=flat-square)
![Runtime](https://img.shields.io/badge/.NET-8.0%20Desktop-512BD4?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-2EA043?style=flat-square)

一款面向 Windows 玩家的轻量级《守望先锋》桌面辅助工具，基于 **.NET 8 WinForms + WebView2 + 本地 HTTP API + FFmpeg** 构建，将 **全场最佳（POTG）本地视频管理** 与 **网易大神国服战绩查询** 整合在同一个极简窗口中。

> **安全与合规声明**：本项目严格遵守暴雪娱乐安全规范——**绝不读取或注入游戏进程内存、不 Hook 渲染管线、不修改任何游戏二进制文件**。仅读写用户文档目录下的本地录屏与 `Settings_v0.ini`，并通过用户本人扫码授权的网易大神官方接口查询国服战绩。
>
> **开发说明**：本项目代码、界面与文档主要由 **大语言模型（LLM）** 在人工需求设计与实测验证下辅助完成。

---

## 核心特性

### 🎬 全场最佳管理（POTG）
- **无感目录迁移，释放 C 盘**：自动定位 `Documents\Overwatch\Settings\Settings_v0.ini`，检测游戏运行状态防覆写，备份配置后一键迁移视频并同步修改 `[MovieExport.1] VideoPath`，游戏内照常读取。
- **元数据解析与智能筛选**：自动解析暴雪 MP4 内嵌 `WM/EncodingSettings` 元数据及文件名中的英雄、地图与录制时间，自动过滤目录中非守望先锋的视频；支持按英雄、地图、国服赛季、收藏与时间排序筛选。
- **应用内卡片右键菜单**：右键任意视频卡片即可快速播放标注、**一键压制到剪贴板（1080p60 · 24 MB）**、复制原视频、在资源管理器中定位、收藏或移入回收站（多选模式同步支持批量打标签/批量删除）。
- **剪贴板优先的一键压制与裁剪**：
  - 默认预设为 **1080p 60fps，目标体积 24 MB**。导出完成后校验文件大小。超出上限时会提示缩短片段或调高目标体积。另有微信/QQ、Discord、极小体积、B站 1080p60、无损改名复制、轻量 GIF 与自定义参数。
  - 批量操作只处理当前筛选下可见的已选视频。批量导出到剪贴板时，全部完成后一次复制所有文件。中途取消或失败时，可点击“复制文件”取回已完成的部分。
  - **默认输出到剪贴板**：压制产物写入专用临时目录并自动写入 Windows 剪贴板，直接 `Ctrl+V` 发到微信/QQ，**关闭小助手后自动清理临时文件**；也可随时切换为保存到指定目录。
  - **高光剪辑增强**：自动黑帧/转场切点探测、分两级裁剪片头特写与片尾 Logo、一键 9:16 竖屏构图（模糊背景/居中裁切）以及左上/左下 HUD 隐私打码。
- **游戏内 `[MovieExport.1]` 画质调优 & 账号键位/准星备忘录**。

### 📊 国服战绩查询（网易大神 · 快速游戏 & 竞技比赛）
- **扫码鉴权与本地加密**：内置 WebView2 网易大神扫码登录，支持多角色切换；凭证使用 Windows DPAPI 加密存储于 `%LocalAppData%\OwPotgManager\dashen-auth.dat`。
- **精简生涯概览与职责段位**：展示玩家名片（赞赏等级与累计时长）、4 项职责段位与核心均值；当最新赛季未定级时，自动回溯最近一次有排位记录的赛季并标注赛季号。
- **最近对局与 10 人明细**：支持本地胜负/职责/英雄筛选与单项全场最高标亮；展开查看完整 12 列数据（含**受到伤害 / 受到治疗**）、左侧彩色开黑组排连接符（`① 2排` / `② 3排`）、双方禁选与本人换人记录，支持一键「补查本局历史段位」（6v6/开放职责按局内英雄对应职责 → 开放职责匹配）。
- **独立玩家战绩窗口**：点击对局内任意路人玩家会打开独立窗口查看，不影响主页面浏览与滚动位置；在主页面继续点击其他人时自动复用并刷新该独立窗口。
- **赛季英雄数据 & 近 7 天战报 & 好友直查**：
  - **赛季英雄数据**：基于实测统计项 GUID 展示预设职责 / 开放职责 / 6v6 的真实场均、每 10 分钟与累计数据。
  - **近 7 天战报**：展示近 7 天/今日场次胜率、游戏时长、每日胜负柱状图、Top 3 英雄、黄金/毒奶拍档与组排人数胜率。
  - **国服好友直查**：紧凑展示好友头像、BattleTag、已核实段位与场次胜率，点击免搜索直连查询。

---

## 下载与版本选择

前往右侧 **Releases** 页面下载对应版本，均为绿色单文件 `.exe`，双击即可运行（无需安装）：

| 版本 | 体积 | 内置 FFmpeg | 适用人群 |
| :--- | :---: | :---: | :--- |
| **`OWCompanion-Lite.exe`** | ~2 MB | 否 | 仅需查战绩 / 无损改名复制，或本机已安装 `ffmpeg.exe` 的用户 |
| **`OWCompanion-Full.exe`** | ~41 MB | 是（GZip 内嵌） | 开箱即用，直接体验压制、精准控体积、9:16 竖屏、打码与轻量 GIF |

### 运行前提
- **操作系统**：Windows 10 / 11 (x64)
- **WebView2 Runtime**：Windows 11 默认自带（Win10 缺失时可从微软官网安装 Evergreen Runtime）
- **.NET 8 Desktop Runtime**：若本机尚未安装，首次启动时会自动弹窗引导前往微软官网下载安装

---

## 本地构建与测试

开发环境要求：**.NET 8 SDK**、**Windows PowerShell**、**Node.js**（用于前端静态语法校验）。

```powershell
# 1. 前端语法校验
node --check wwwroot\app.js

# 2. 编译 Release 并运行离线冒烟测试（预期输出 SMOKE_TEST_PASSED）
dotnet build OwPotgManager.csproj -c Release
$p = Start-Process -FilePath '.\bin\Release\net8.0-windows\OwPotgManager.exe' `
    -ArgumentList '--smoke-test' -Wait -PassThru -NoNewWindow `
    -RedirectStandardOutput "$env:TEMP\ow_smoke.txt"
Get-Content "$env:TEMP\ow_smoke.txt"

# 3. 打包单文件 Lite + Full 版本（输出至 dist\）
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

---

## 项目结构

```text
├── MainForm.cs                    # WinForms 主窗体与 WebView2 宿主
├── Program.cs                     # 应用入口与 --smoke-test 离线测试套件
├── OwPotgManager.csproj           # .NET 8 项目配置（内嵌 wwwroot 与数据表）
├── build.ps1                      # Lite / Full 双版本单文件发布脚本
├── Models/Models.cs               # POTG、配置、备忘录与战绩 DTO 定义
├── Services/
│   ├── OverwatchConfigService.cs  # Settings_v0.ini 读写与目录无感迁移
│   ├── OverwatchMp4MetadataParser.cs # 暴雪 MP4 元数据二进制解析
│   ├── FfmpegService.cs           # 转码压制、自动切点、缩略图与临时剪贴板清理
│   ├── DashenAuthForm.cs          # 网易大神 WebView2 扫码登录与签名桥接
│   ├── DashenCredentialStore.cs   # Windows DPAPI 本地加密凭证存取
│   ├── DashenStatsClient.cs       # 国服战绩客户端、缓存与 403/429 频控保护
│   ├── PlayerStatsWindow.cs       # 独立 WebView2 玩家战绩弹出窗口
│   └── LocalApiServer.cs          # 本地 HttpListener API 与静态资源托管
├── Data/dashen_catalog.json       # 国服英雄 / 地图 / 模式 GUID 映射表
└── wwwroot/                       # 零构建依赖的原生 HTML / CSS / JS 前端
```

---

## 常见问题

- **本地数据保存在哪里？**
  - 所有配置、标注、缩略图缓存、加密后的网易大神凭证与剪贴板临时目录均位于 `%LocalAppData%\OwPotgManager\`，不污染程序所在目录。
- **为什么移动视频目录后游戏里还能看到全场最佳？**
  - 迁移时会同步更新 `Documents\Overwatch\Settings\Settings_v0.ini` 中的 `VideoPath`，且不会修改原视频文件名。
- **迁移中途失败怎么办？**
  - 同名视频内容不同时，迁移会停止。请保留两份文件并改选空目录。其他中断可在排除故障后重试，内容一致的副本会复用。勾选删除原视频后，程序会等全部视频校验通过、游戏配置更新并回读成功，再逐个复核和清理原件。
- **自动刷新后为什么仍显示缓存？**
  - 自动刷新每 15 秒检查一次，5 分钟内可复用缓存。点击“立即刷新”会重新查询当前玩家首页，保留已加载的对局。请求仍受频率限制和冷却保护。
- **剪贴板导出会一直占用磁盘空间吗？**
  - 不会。剪贴板导出的临时文件存放在 `%LocalAppData%\OwPotgManager\clipboard-temp\`，关闭小助手或下次启动时会自动清理。

---

## 开源协议与致谢

### 内置版本更新

程序启动后会在后台检查 GitHub Release。发现新版本后，程序按当前 Lite 或 Full 版本下载对应文件，校验 SHA-256，替换程序并自动重启。更新文件临时保存在用户数据目录，网络、权限或校验失败时保留当前版本。

- 本项目源代码遵循 [MIT License](LICENSE) 开源。
- **第三方组件**：`OWCompanion-Full.exe` 打包时会自动下载并内嵌来自 [Gyan.dev](https://www.gyan.dev/ffmpeg/builds/) / [BtbN](https://github.com/BtbN/FFmpeg-Builds) 的 FFmpeg 静态构建（遵循 GPL v3 协议）；本代码仓库不包含 FFmpeg 二进制文件。
- 网易大神接口结构与英雄/地图 GUID 映射表研究参考了 [shjkea/owassistant](https://github.com/shjkea/owassistant) 与 [AddOneSecondL/Overstats](https://github.com/AddOneSecondL/Overstats)。
- 《守望先锋》（Overwatch）为暴雪娱乐（Blizzard Entertainment）注册商标，本项目为非官方粉丝开源工具，与暴雪娱乐及网易无任何官方关联。
