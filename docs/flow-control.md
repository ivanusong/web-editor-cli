# Relay 流控与 Range 流式

结论：Range 请求走 relay 全链路透传且流式，窗口维持 `WINDOW=8` 不变（2026-12-19 评估决定）。协议帧格式见 [tunnel.md](tunnel.md)。

## Range 流式链路

大文件（音视频等）不会一次性加载，两端按需流式：

- 浏览器：原生 `<audio>`/`<video>` 且 `preload='metadata'`，`src` 直指 `api/raw`（`web/src/viewers/native.ts`、`web/src/api.ts` 的 `rawUrl`）。页面挂在 relay 路径前缀下，媒体 Range 请求就是发给 relay 的普通 HTTP。
- 本地服务：`src/stream.rs::serve_file` 支持 `bytes=start-end`/`N-`/`-N`，返回 `Accept-Ranges`、206 + `Content-Range`，非法范围 416；响应体 `ReaderStream` 按 64 KiB 分块读盘，无 Range 的完整 GET 也不进内存。多段 Range 只取第一段（浏览器实际只发单段）。
- Relay（Worker 与 Rust 两实现行为一致）：请求头只过滤 hop-by-hop 与 `accept-encoding`，`Range` 透传；206 与 `Content-Range`/`Accept-Ranges` 透传；响应体是拉式流（Worker `ReadableStream` pull / Rust `try_unfold`），不缓冲整文件。`maxBody`（默认 100 MiB）只限请求体，不限响应。
- CLI 隧道端：`src/tunnel.rs` `Channel::forward` 每请求开一条 loopback HTTP 连接回源，带全部头，响应体逐帧经窗口回传。
- 背压：每流每方向 `WINDOW=8` 帧信用 × 最大 256 KiB ≈ 2 MiB 在途上限；每消费 4 帧回 `window_update` +4，且只在下游真正消费时 ack（`src/protocol/flow.rs`、Worker `ackData`）。浏览器慢则 CLI 读盘自动暂停。
- 取消：seek 时浏览器 abort → relay `cancel` 帧 → CLI `task.abort()`，废弃 range 不继续流。

测试：`tests/relay.rs`（走 relay 的 Range 返回 206）、`tests/binary.rs`、`src/stream.rs` 单测。

## 吞吐模型

窗口受限稳态上限 ≈ **W/RTT = 2 MiB/RTT**：发满 8 帧后接收端连发两个 +4 更新，一个 RTT 后一起到达补满窗口再发。RTT 指隧道 RTT（CLI↔relay；CF Worker 场景为 CLI↔DO，通常几十 ms）。浏览器↔relay 一段是普通 HTTP，由 TCP 流控，不受此窗口限制。

| 隧道 RTT | W=8（现状） | W=16 | W=32 |
|---|---|---|---|
| 50 ms | ~320 Mbps | ~640 Mbps | ~1.3 Gbps |
| 100 ms | ~160 Mbps | ~320 Mbps | ~640 Mbps |
| 300 ms | ~53 Mbps | ~107 Mbps | ~213 Mbps |

放大窗口线性提升上限，直到撞上其他瓶颈（浏览器侧 TCP、CLI 上行带宽、磁盘）。

## 决定：维持 WINDOW=8

1. 播放收益≈0：1080p 约 5–10 Mbps、4K 约 25–50 Mbps，300 ms RTT 下现状也够。seek 是取消旧流开新流，新流自带满窗口，响应只取决于 RTT。
2. 唯一受益场景是高延迟 relay 下的大文件下载（如跨洲自建 relay），属次要功能，暂无实际痛点。
3. 成本：`WINDOW`/`BATCH` 是协议常量，存在三处（`src/protocol/flow.rs` 被 CLI 与 Rust relay 共用、`relay-worker/src/index.ts` 一份），两端都有 overflow 校验，新旧版本混跑会杀流，改动需锁步发布或在 hello_v2/ready 中协商；所有流共享一条隧道，窗口越大视频突发越大，CLI 上行慢时交互帧（按键同步、保存）队头延迟越差；每流在途内存随 W 线性增长。

将来若重议：先实测确认瓶颈在窗口（高 RTT 链路计时大文件下载），再做 hello 窗口协商（向后兼容）或三处同步 8→16，不更大。