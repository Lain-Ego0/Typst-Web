# Typst Web（本地可运行编辑器）

一个可以在本地运行的 Typst 编辑器：左侧编辑、右侧 PDF 预览；后端使用本机 `typst`（若未安装会自动下载最新稳定版）进行编译。

## 功能

- 本地运行：启动后访问 `http://localhost:5173`
- 自动/手动编译 Typst → PDF 预览
- 支持导入文件/文件夹（多文件项目，可作为入口文件编译）
- 保存当前文件（支持 File System Access API，或回退到下载）
- 自动下载 Typst 最新稳定版到 `.typst-bin/`
- 常见中英文字体设置 + 纸张大小/方向设置
- 亮暗主题切换 + Typst 基础语法高亮

## 一键启动

### macOS / Linux

```bash
bash start.sh
```

### Windows

双击 `start.bat`（或在终端运行它）。

### 开发模式（可选）

```bash
bash start.sh --dev
```

## 常用命令

```bash
# 开发模式（HMR）
npm run dev

# 生产构建
npm run build

# 生产模式启动（需要先 build）
npm run start
```

## 环境变量

- `PORT`：服务端口（默认 `5173`）
- `TYPST_BIN`：指定 `typst` 可执行文件路径（优先级最高）
- `TYPST_NO_UPDATE=1`：若本地已有 `.typst-bin/typst*`，跳过联网检查更新
- `TYPST_TIMEOUT_MS`：单次编译超时（毫秒，默认 `15000`）
