# Web 前端与 Relay

## 目标

wedit 是远程文本编辑器。CLI 保留离线单体使用，Relay 负责网络入口、静态资源和会话转发。不存在独立的外置 Web 产品，也不依赖 CDN、对象存储或静态资源竞速。

## 组件边界

```text
wedit CLI
├── 内置 Web 编辑器
├── 本地文件会话
└── Relay 隧道客户端

wedit relay
├── 带哈希静态资源
├── 会话首页转发
├── 文件 API 转发
└── WebSocket 转发
```

Relay 对 `/<session>/assets/*` 的 GET 和 HEAD 请求直接返回内置资源。静态资源使用长期缓存，文件 API、WebSocket 和用户附件继续通过隧道转发。Relay 不解析编辑器状态，也不保存文件内容。

## 构建与资源

`web/` 只构建一个内置产物。

```sh
cd web
bun install --frozen-lockfile
bun run build
```

输出在 `web/dist/`，由 Rust 构建脚本压缩并编译进 CLI。CLI 本地页面和 Relay 使用同一份资源，不再有 `dist-web/`、独立清单、远程入口或资源竞速配置。

`build.rs` 发现已有 `web/dist/index.html` 时直接复用，不会重建前端；修改 web 源码后需先 `bun run build` 再 `cargo build`。产物缺失时 `build.rs` 会自动执行前端构建；CI 与发布流程设置 `WEDIT_SKIP_WEB_BUILD=1` 跳过该兜底，此时缺少产物直接报错。

`build.rs` 会为可压缩资源生成 gzip 副本。Relay 根据浏览器的 `Accept-Encoding` 返回 gzip 或原始内容。带哈希的 `assets/*` 使用 `max-age=31536000, immutable`，`index.html` 使用 `no-cache`。

## 内置预览

预览只保留浏览器已有能力。

- 图片和 SVG 使用 `<img>`。
- 音频和视频使用原生媒体元素。
- PDF 使用浏览器内置阅读器，不能嵌入时显示下载入口。
- TTF、OTF、WOFF、WOFF2 使用 `FontFace`。
- 未知二进制文件只提供下载。

DOCX、XLSX、Excalidraw、PSD、AI、PPTX 和 CSV/TSV 专用表格编辑不属于 wedit 主体。需要查看复杂格式时，优先使用 `rex open` 下载到本地并交给系统默认程序。

## Relay 使用

```bash
wedit relay --listen 127.0.0.1:4201 --token "$TOKEN"
wedit notes.md --relay https://edit.example.com --relay-token "$TOKEN"
```

Relay 的静态资源来自构建时嵌入的 CLI 资源。部署 Relay 时不需要额外挂载 Web 目录。反向代理只需要支持 HTTPS 和 WebSocket 升级。

## 离线与降级

- 不启用 Relay 时，CLI 直接提供内置页面。
- Relay 不可用时，CLI 保持本地页面和本地保存能力。
- 静态资源请求失败时，浏览器保留当前页面，不改变文件保存协议。
- Relay 不缓存文件内容，只缓存带哈希的 Web 资源。

## 验收记录

收敛后验证范围包括：

- 内置版构建和 CLI 嵌入资源。
- Relay 直接返回 `/assets/*` 并使用缓存头。
- 本地会话、Relay 会话、文件 API 和 WebSocket。
- 图片、SVG、音视频、PDF、字体预览。
- 文本编辑、增量保存、外部修改和冲突处理。
- Relay 停止后本地编辑器仍可保存。

复杂格式预览已移除，后续如需支持，应作为独立工具或外部程序处理。
