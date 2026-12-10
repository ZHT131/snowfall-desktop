# ❄️ 雪落桌面 (Tauri 2 跨平台桌面飘雪应用)

![雪落桌面项目介绍](docs/雪落桌面介绍.png)

基于 **Tauri 2 + TypeScript + Rust** 构建的轻量级跨平台桌面叠加应用：
- **双窗口分层**：`snow-overlay` 全屏永久穿透飘雪层 + `christmas-pet` 局部动态穿透互动层。
- **动态局部穿透**：Rust 后端每 40ms 轮询全局光标位置并与前端同步的 `HitBox` 对比，空白桌面区域完全穿透，移入圣诞树/雪人/底部雪地自动恢复交互。
- **完整玩法**：可换装圣诞树、闪烁彩灯、摇晃掉礼物、底部实时积雪、拖动滚雪球自由堆多个雪人、雪人换装与扔雪球砸雪人。

## 本地运行与打包安装程序

### 1. 环境准备
- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://rustup.rs/) (`rustup` stable)
- Windows 需安装 WebView2 与 Visual Studio C++ 生成工具；macOS 需安装 Xcode Command Line Tools；Linux (Ubuntu/Debian) 需安装 `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev`。

### 2. 开发调试
```bash
npm install
npm run tauri dev
```

### 3. 一键打包原生安装程序
```bash
npm run tauri build
```
打包产物将生成在 `src-tauri/target/release/bundle/` 下：
- **Windows**: `.msi` 与 `.exe` (NSIS 安装包)
- **macOS**: `.dmg` 与 `.app`
- **Linux**: `.deb` 与 `.AppImage`

### 4. 云端三端自动打包（GitHub Actions）
项目已内置 `.github/workflows/release.yml`，推送到 GitHub 并打上 `v1.0.0` 标签或手动触发 `workflow_dispatch`，即可自动产出 Windows / macOS / Linux 三端安装包。
