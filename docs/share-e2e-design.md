# --share 内容端到端加密（方案 B）设计提案

> 状态：提案，待决策，未实现。基于 HEAD `da16b57` 的代码梳理；行号若有漂移以函数/路由名为准。
> 约束：实现成本小、零新增第三方 crate、不引入性能问题或复杂密码学模型。
>
> **推荐方案一句话**：在 `--share` 模式下，由 CLI 额外生成一个独立的 256-bit 内容密钥，放进 URL fragment 的第二段；浏览器和 CLI 各自用 HKDF-SHA256 派生双向密钥，用 AES-256-GCM 加密 `GET /api/file` 的响应 JSON 与 `PUT /api/file` 的请求 JSON。**中继 `src/relay.rs`、隧道协议、流控和静态资源直供全部零改动**。

---

## 0. 结论摘要

- **加密位置**：应用层只加密 `/api/file` 的 JSON body，不做隧道帧层加密。中继继续路由、流控、WS 桥接和直接供应 `/assets/*`。
- **密钥模型**：
  - 现有 10 位访问密钥（约 52-bit）继续只作鉴权凭据 `x-wedit-key` / WS `key.` 子协议；
  - 新增 **独立的** 256-bit 内容密钥，仅存在于 CLI 内存和浏览器 fragment 中，**绝不发送给中继**；
  - 不从现有 52-bit 密钥派生内容密钥（原因见 §2.2）。
- **加密算法**：`HKDF-SHA256` 派生 `c2s` / `s2c` 两把 256-bit key + `AES-256-GCM`，每条消息 12 字节随机 nonce，密文布局 `nonce || ciphertext || tag`，额外开销 28 字节。
- **复用现有机制**：`delta-save` 的 `base_version` / `target_hash` / 409/422 冲突处理完全不变，不引入序号或重放窗口。
- **依赖**：Rust 侧仅把已存在于 `Cargo.lock`（0.17.14）并被 `rustls` 使用的 `ring` 显式写进 `Cargo.toml` 一行；浏览器用原生 WebCrypto，无新增 npm 依赖。
- **明确不覆盖**（首期）：`/api/raw`、`/api/assets`、`/api/upload`、`/api/custom.css`、WS 元数据与 `/api/cursor` 的 `text` 字段。这些是文档附件/二进制预览/控制通道，其中 `/api/raw` 与 `/api/assets` 要支持 Range 流式与浏览器原生媒体播放，低复杂度方案无法覆盖（详见 §1、§3、§8）。
- **明确 out of scope**：主动作恶中继替换 JS 偷 key（方案 C），以及本机/浏览器端被攻破。

---

## 1. 数据流盘点（`--share` 场景）

### 1.1 拓扑前提

- `--share` / `--relay` 时 CLI 默认只监听回环地址，跳过 Tailscale、LAN、Rex 转发，见 `src/main.rs:633-636, 669-674`、`README.md:139`。
- 中继收到 `/<id>/...` 后：
  - 删除 `/<id>` 前缀，把剩余 path/query 作为 `Frame::Request` 转给 CLI（`src/relay.rs:334, 377-389`）；
  - 对 `GET`/`HEAD` 且 path 以 `/assets/` 开头、无 body、非 `.gz` 的请求，优先从**中继自身内嵌的 web dist** 直接返回（`src/relay.rs:353-364`）；
  - 未命中的资源、`index.html`、所有 API 与 WS 都经隧道转发（`README.md:116`、`docs/web-delivery.md`）。
- **`index.html` 永远来自 CLI 隧道**，不是中继直供，这一点对兼容很关键（见 §4.3）。

### 1.2 浏览器 ↔ CLI 通道清单

| 通道 | 认证方式 | Payload 形态 | 大小/频率量级 | 是否承载文档内容 | 方案 B 处理 |
|---|---|---|---|---|---|
| `GET /<id>/` → `serve_index` | 无（页面本身） | 内嵌 `index.html`，含解析 fragment、预取 `/api/file`、预建 WS 的内联脚本 | 几 KB，一次页面加载 | 否（静态 HTML） | 不加密 |
| `GET/HEAD /<id>/assets/*` | 无 | JS/CSS/字体等哈希静态资源；中继能命中就直供，否则回落隧道 | 每次加载，浏览器长期缓存 immutable | 否 | 不加密 |
| `GET /<id>/api/file` | `x-wedit-key` | JSON：`asset_key`、`kind`、`mime`、`size`、`mtime_ms`、`version`、`content`、`read_only`、`path`、`filename`、`config` | 首次加载 + 每次 `file_changed` 刷新；`content` 为完整 UTF-8 文本，上限 100 MiB（`src/document.rs:8`、`src/server.rs:236-271`） | **是**（`content`，以及 path/filename 等元数据） | **整包 JSON 加密**（成功响应） |
| `PUT /<id>/api/file` | `x-wedit-key` | JSON：全量 `{content, base_version, manual}`，或增量 `{patch:{start,delete,insert}, base_version, manual, target_hash}` | 自动保存 800ms 防抖（`web/src/main.ts:35, 518-531`）；增量通常几十 B~KB，全量/大粘贴为全文；请求串行化（`main.ts:535-608`） | **是**（`content` 或 `patch.insert`） | **整个请求 JSON 加密** |
| `PUT /api/file` 响应 | `x-wedit-key` | JSON：`{version, ok, mtime_ms, bytes}` | 几十字节 | 否（仅元数据/版本哈希） | 保持明文（WS 同样推送 `version`，见下） |
| `HEAD /<id>/api/file` | `x-wedit-key` | 空 body，仅探测 key 是否仍有效 | WS 重连失败后探测（`web/src/api.ts:312-313`） | 否 | 不加密 |
| `GET /<id>/api/raw?s=<asset_key>&v=<version>[&download=1]` | 查询参数 `s=asset_key`（不走 `x-wedit-key`，路由在鉴权中间件之外，见 `src/server.rs:195, 766-795`） | 完整文件或 Range 字节流，支持 206、64 KiB 分块流式（`src/stream.rs:14-75`） | 只读/二进制/PDF/图片/音视频原生预览或下载；大文件按 Range 多次请求 | **是**（二进制/只读文件、下载、媒体预览） | **首期不加密**（会破坏 Range/原生播放/流式，见 §8） |
| `GET /<id>/api/assets/{*path}?s=<asset_key>` | 查询参数 `s`（`src/server.rs:797-880`） | 文档 Markdown 引用的本地图片/音视频/附件，或本次上传的文件；同样走 `stream::serve_file` 支持 Range | 页面渲染时多张、媒体流按需；大文件流式 | **是（附件/文档媒体）** | **首期不加密** |
| `POST /<id>/api/upload?filename=...` | `x-wedit-key` | 原始附件字节（Content-Type 来自文件），响应 `{url, filename, bytes}` | 粘贴/拖入图片或文件时；最大 100 MiB（`src/server.rs:184-186, 625-735`） | **是（附件上传）** | **首期不加密** |
| `GET /<id>/api/custom.css?s=<asset_key>` | 查询参数 `s`（`src/server.rs:305-323`） | 用户配置的本地 CSS 文本 | 几 KB，加载一次 | 否（界面样式；可能含本机路径相关自定义内容） | 不加密 |
| `POST /<id>/api/cursor` | `x-wedit-key` | JSON `{line, total_lines, text?}` | 极小；**当前 web 前端不会 POST 该接口**（只在 WS 端接收 `cursor`，见 `web/src/api.ts:289-303`） | `text?` 可能包含当前行文本片段 | 首期不加密；共享模式下建议直接忽略/不发送 `text`（见 §3.3） |
| `POST /<id>/api/exit` | `x-wedit-key` | JSON `{reason}` | 退出时一次 | 否 | 不加密 |
| `GET /<id>/ws`（WebSocket） | 子协议 `wedit, key.<access>`（`src/access.rs:36-47`） | 服务端→浏览器文本 JSON：初始/广播 `file_changed {version}`、`cursor {line,total_lines,text?}`、`shutdown`；浏览器→服务端仅 `shutdown_ack` / `shutdown_ack_dirty`；另有 2s ping/pong | 长连接；保存/外部修改时推送；重连退避 | 仅 `cursor.text` 可能是文档片段；`version` 是内容哈希（`src/document.rs:21-26`） | 首期不加密；`version` 作为元数据残留（见 §3.4） |
| 隧道 `/_tunnel`（CLI ↔ 中继） | relay bearer token（注册时） | 二进制 `Frame`：控制 JSON（Hello/Ready/Request/Response/End/WindowUpdate/Cancel）+ Data 帧（Body/Text/Binary，≤256 KiB/帧，窗口 8） | 承载上面所有浏览器流量 | 视承载内容而定 | **不改协议、不改帧格式** |

### 1.3 关键观察

1. **真正需要保护的首期主通道只有 `/api/file` 的 GET 响应与 PUT 请求**。文档正文、文件名、路径、配置、`asset_key` 都在这个 JSON 里。
2. **`/api/file` 已经天然只有两个“携带正文”的方向**：浏览器读整篇（GET）和写整篇/增量（PUT），均为一次性完整 body，非常适合整包 AEAD，不需要流式解密。
3. **附件和原始文件是最大残留面**：
   - Markdown 里的本地图片/音视频经 `resolveAssetUrl` 走 `/api/assets/...`（`web/src/api.ts:225-240`）；
   - 只读/二进制/PDF/字体/媒体走 `/api/raw`（`web/src/viewers/native.ts:23, 40, 84, 89`、`web/src/api.ts:39-44`）；
   - 上传走 `/api/upload`（`web/src/api.ts:183-216`）。
   这些接口要么被 `<img>/<video>/<iframe>/FontFace` 直接当 URL 用，要么支持 Range 流式（`docs/flow-control.md`），若要做 E2E 必须引入 Blob URL / MediaSource / 分段 AEAD，显著增加内存和复杂度，不符合“实现成本小、不得引入性能问题”的约束。建议**首期明确只保护可编辑文本文档正文**，并在文档/UI 中如实说明附件与二进制文件仍中继可见。
4. **静态资源和 `index.html` 不承载文档内容**。`index.html` 始终经 CLI 隧道返回；带哈希的 `/assets/*` 可能由中继直供，但哈希内容跨版本不可变（`src/relay.rs:353-364`），不影响加密引导。

---

## 2. 加密设计

### 2.1 威胁模型与范围

**保护目标**：好奇/被动记录的中继运营方，或中继前置反代/网络抓包记录到的流量，只能看到密文和元数据，不能读出 `/api/file` 中的文档正文与元数据。

依据：`docs/relay-privacy.md:7-13` 明确当前中继终止隧道可读文档、附件、头、路径、WS，且中继直供静态资源即控制浏览器代码；`README.md:141` 也声明中继可看内容和鉴权头。当前中继软件本身不写盘、不打印正文日志（`docs/relay-privacy.md:19-21`、`src/relay.rs:186-217`），但本设计不依赖该承诺。

**不防**：
- **主动作恶中继**：中继直供 `/assets/*`，可替换 JS 直接读取 `location.hash` 中的内容密钥（`docs/relay-privacy.md:13`）。这是方案 C 的问题，明确 out of scope。
- 浏览器或 CLI 本机被攻破、恶意扩展、截屏/剪贴板。
- 流量分析（文档大小、修改频率、文件路径长度、IP/时间）。
- 未加密通道上的内容（附件、`/api/raw`、`/api/upload`、WS `version`/`cursor.text`）。
- 主动注入/重放攻击（被动中继拿不到密钥，只记录密文）。

### 2.2 密钥与 fragment 格式

#### 现有 52-bit key 的定位

- 现有访问密钥由 `access::base36::<10>()` 生成，36^10 ≈ 3.66×10^15 ≈ 2^51.7，即 README 所说约 52-bit（`src/access.rs:17-31`、`README.md:79`）。
- 它通过 `x-wedit-key` 请求头（`web/src/api.ts:54-58`、`web/index.html:24`）和 WS 子协议 `key.<key>`（`web/index.html:30`、`src/access.rs:36-47`）明文经过中继。
- **不能把它直接当加密密钥，也不能用它做 HKDF 派生加密密钥**：中继已经看到该值，可对记录到的密文做离线暴破。2^52 次猜测对高预算攻击者并非不可行（按单 GPU 10^9 次/秒估算约 50 天，多卡集群可压到小时级），而记录的密文保密期可能很长。
- 因此：**保留 10 位密钥只做访问控制**，在线猜测和会话 TTL 下风险可接受；不通过加长访问密钥来解决加密强度。

#### 新增独立内容密钥

CLI 在 `--share` / `--relay`（即 `cfg.share.is_some()`，`src/main.rs:598, 633-636`）启动时生成：

- **256-bit 随机内容密钥 `K`**：`getrandom::fill` 生成 32 字节（现有依赖，`src/access.rs:11-15` 已用）；
- 在线路中放在 **URL fragment 第二段**，用 URL-safe Base64 无填充编码（43 字符，`base64` 已在依赖中，`src/access.rs:11-15` 已用 URL_SAFE_NO_PAD）；
- **新 fragment 格式**：
  ```text
  #<10位原访问密钥>.<43位base64url内容密钥>
  例：#a1b2c3d4e5.2t9xQm...（共 54 字符，不含 #）
  ```
  使用 `.` 分隔：原访问密钥是 `[a-z0-9]{10}`，base64url 字符集为 `[A-Za-z0-9_-]`，两者都不含 `.`，解析无歧义。
- 旧格式 `#<10位访问密钥>` 继续被前端识别为**明文模式**（用于旧 CLI 或本机非 share 模式）。
- **内容密钥绝不放入**：请求头、query、POST/PUT body、WS 子协议、日志。浏览器只从 `location.hash` 读取，CLI 只从内存读取。fragment 不会随 HTTP 请求发送；响应已有 `Referrer-Policy: no-referrer`（`src/access.rs:64-67`），但 fragment 本身也不在 Referer 中。

**对现有 key 格式/校验的影响面**：

| 位置 | 影响 |
|---|---|
| `web/index.html:16-18` | 解析正则从 `^[a-z0-9]{10}$` 扩展为同时接受旧格式与新格式；分别写入 `window.weditAccessKey` 和新的 `window.weditContentKey`（或同类字段），fragment 仍保留以支持刷新/复制 |
| `web/src/api.ts` / `web/src/api.ts:327-332` | WS 子协议和 `x-wedit-key` 仍只用 `weditAccessKey`（10 位），无需改鉴权路径 |
| `src/access.rs:49-59` | 鉴权仍比较 `state.access_key`（10 位），零改动 |
| `src/main.rs:571-572, 630-636` | 生成内容密钥并拼接 `#auth.key`；`--share` 下 `relay_url` 与本地 `url` 都带内容密钥（同一进程统一走加密，避免回环明文旁路）；非 share 模式保持 `#auth` |
| `src/main.rs:152-175, 710-736` | `ready.url` / `relay_url` / `local_url` 变长；JSON 消费方和测试若只按 `#` 后整个字符串当 key 会失效 |
| `tests/relay.rs:302, 423-484` | 现有端到端测试把 `split_once('#')` 后整个 key 当 `x-wedit-key` 且明文 PUT/GET；必须改成取 `.` 前 10 位，并改为加解密断言 |
| `README.md:79, 139-141`、`README.zh-CN.md:116, 174-176`、`docs/relay-privacy.md` | 更新链接格式、密钥长度、保护范围与残留面说明 |
| `web/tests/*` | 更新 fragment 解析/预取/请求测试，新增加解密测试 |
| `src/server.rs` 测试 | 本地非 share 测试保持明文；新增 share 模式加密测试 |

结论：**不需要改动访问密钥长度**。把内容密钥作为独立第二段，既避免动鉴权中间件，也避免 52-bit 作为加密根密钥的风险。代价是链接变长（约 54 字符）及测试/文档更新。

### 2.3 KDF、AEAD、Nonce、AAD

#### 密钥派生

```
K        = 32 字节随机内容密钥（从 fragment 解码）
salt     = ASCII "wedit-share-v1"
k_c2s    = HKDF-SHA256(ikm=K, salt=salt, info="wedit-share-v1/c2s", L=32)  # 浏览器 → CLI
k_s2c    = HKDF-SHA256(ikm=K, salt=salt, info="wedit-share-v1/s2c", L=32)  # CLI → 浏览器
```

- `K` 本身就是每会话随机 256-bit，salt 不需要每次随机；固定 ASCII salt 用于协议域分离，info 用于方向分离。浏览器每次页面加载派生一次并缓存，CLI 启动时派生一次；开销可忽略。
- 若极简优先，也可以省略 HKDF 直接用 `K` + 不同 AAD；但 HKDF 在 Rust `ring` 与 WebCrypto 都是原生能力，代码约十几行，能避免双向共用同一 key，推荐保留。
- 不引入任何非对称密钥交换、PAKE、双棘轮；整个模型只有“预先共享的对称密钥 + AEAD”。

#### 算法与消息格式

- **AES-256-GCM**（Rust `ring::aead::{AES_256_GCM, LessSafeKey, UnboundKey, Nonce, Aad}`；浏览器 `crypto.subtle` 的 `AES-GCM`）。
- **Nonce**：每条消息新生成 **12 字节 CSPRNG 随机值**（Rust `getrandom::fill`，浏览器 `crypto.getRandomValues`）。
  - 不采用持久化计数器：CLI 进程重启/页面刷新/多标签页都会导致计数器同步困难，随机 96-bit nonce 在单会话消息量（几千次）下碰撞概率可忽略（生日界约 2^48 条消息级别）。
  - `c2s`/`s2c` 分方向派生 key，进一步避免跨方向 nonce 复用担忧。
- **密文封装**（二进制，避免 Base64 的 +33% 体积）：
  ```text
  envelope = nonce[12] || ciphertext || tag[16]
  ```
  WebCrypto `AES-GCM` 输出已经是 `ciphertext||tag`；ring `seal_in_place_append_tag` 同样把 16 字节 tag 追加在末尾；两侧布局完全一致，额外开销固定 28 字节。
- **AAD**（绑定用途，防跨端点/跨方向混淆）：
  - 请求：`wedit-share-v1/request/api/file`
  - 响应：`wedit-share-v1/response/api/file`
  实际使用中已由 `c2s`/`s2c` 分离方向，AAD 再固定端点标签即可。
- 明文就是现有 API 的 UTF-8 JSON 字节，解密后仍走完全相同的 `serde_json` 结构与校验；`delta-save`、`target_hash` 全部在浏览器明文侧计算，不受加密影响。

#### 防重放 / 乱序

**不需要新增序列号或窗口**，原因：

- 现有保存协议已有强一致性：
  - 浏览器端 `savingContent` 串行化保存，保存期间的新编辑排队（`web/src/main.ts:535-608`）；
  - 请求携带 `base_version`，增量还带 `target_hash`；
  - 服务端在 `save_content` 中校验 `base_version` 与 `target_hash`，不匹配返回 422/409，并串行持有 `last_version` 写锁（`src/server.rs:341-383, 464-493`）；
  - 浏览器对 422 增量自动回退一次全量，对 409 走冲突提示（`web/src/api.ts:146-159`，`web/src/main.ts:928+`）。
- 每个 HTTP 请求/响应都是独立 AEAD 消息，不存在消息乱序解密问题；AES-GCM 认证失败即拒绝。
- 被动中继只能记录，不能重放或篡改；主动中继本身 out of scope。注意现有 `base_version` 是内容哈希（`src/document.rs:21-26`），理论上内容回到旧版本时版本号也回到旧值，但这对被动记录者无意义；若未来要防主动重放，应另加会话计数器或随机请求 ID，不在本方案范围。

### 2.4 HTTP 包裹方式

- **`GET /api/file` 成功响应**：`get_file` 当前直接 `Json(GetFileResponse).into_response()`（`src/server.rs:248-270`）。share 模式下改为：
  1. `serde_json::to_vec(&GetFileResponse { ... })`；
  2. 用 `k_s2c` + 随机 nonce + AAD 封包；
  3. 返回 `application/octet-stream` 原始二进制。
  - 错误响应（403/500 等）继续是普通 JSON，不加密，便于鉴权与错误处理。
  - `HEAD /api/file` 的空 200 响应不变（`src/server.rs:179-180`）。
- **`PUT /api/file` 请求**：`put_file` 当前用 `Json<PutFileRequest>` 提取（`src/server.rs:454`）。share 模式下改为读取原始 `Bytes`（长度上限见下），用 `k_c2s` 解密 → `serde_json::from_slice::<PutFileRequest>`；非 share 模式保持明文 JSON 解析。
  - 解密失败返回 400/422 普通 JSON 错误，不泄露内部细节；不尝试明文回退。
  - 成功响应仍是普通 JSON `{version, ok, mtime_ms, bytes}`（`src/server.rs:435-445`），浏览器 `saveFile` 的 403/409/422 分支完全不用改。
- **Body 上限**：`/api/file` 当前 `DefaultBodyLimit::max(MAX_BODY_BYTES)`（`src/server.rs:182`，`MAX_BODY_BYTES=100 MiB`，`src/server.rs:20`、`src/document.rs:8`）。加密后请求多 28 字节，需把该路由的 wire limit 调为 `MAX_BODY_BYTES + 64`（明文内容仍由 `save_content` 检查 ≤ `MAX_BODY_BYTES`，`src/server.rs:374`）。中继的 `--max-body-size` 默认也是 100 MiB（`src/relay.rs:348-350`），接近上限的超大文档仍受中继限制，文档中说明即可，不要求改中继默认值。

### 2.5 Rust 侧实现位置

新增模块 `src/crypto.rs`（或 `src/e2e.rs`），并在 `src/lib.rs` 导出以便集成测试复用：

- **依赖**：`Cargo.toml` 增加 `ring = "0.17"`。`ring 0.17.14` 已在 `Cargo.lock:883-887` 中，是 `rustls` 的 ring feature 传递依赖（`Cargo.toml:21`）；不会新增 lockfile crate，只是显式直接依赖。若坚持 Cargo.toml 一字不改，则 `rustls` 未公开 AES-GCM/HKDF 原语，只能自写密码学或新增 `aes-gcm` crate，都更差。
- **模块职责**（无业务逻辑）：
  - `generate_key() -> [u8; 32]`：`getrandom` 生成随机内容密钥；
  - `encode_key(&[u8; 32]) -> String` / `decode_key(&str) -> Result<[u8; 32], _>`：URL-safe Base64 无填充（复用 `base64`）；
  - `SessionKeys::derive(&[u8; 32])`：用 `ring::hkdf::{Salt, HKDF_SHA256, Prk}` 派生 `k_c2s` / `k_s2c`（固定 salt/info）；
  - `seal(key, plaintext, aad) -> Vec<u8>`：生成 12 字节随机 nonce，`LessSafeKey::seal_in_place_append_tag`，输出 `nonce || ct || tag`；
  - `open(key, envelope, aad) -> Result<Vec<u8>, _>`：校验长度 ≥28，`open_in_place` 验证 tag。
  - 启动时派生一次并存 `Arc<SessionKeys>` 到 `AppState`，避免每请求重复 HKDF。

**挂钩位置**：

| 文件 | 位置 | 改动 |
|---|---|---|
| `src/main.rs:571-572` 附近 | `AppState` 构造 | 生成 `crypto: Option<Arc<SessionKeys>>`；仅 `cfg.share.is_some()` 时 Some |
| `src/main.rs:630-636` | `url` / `relay_url` 拼接 | 生成 fragment：`#auth`（本地非 share）或 `#auth.<contentKey>`（share） |
| `src/server.rs:66-90` 附近 | `AppState` 结构 | 增加 `crypto: Option<Arc<SessionKeys>>` 字段（`AppState` 已 `Clone`，用 `Arc`） |
| `src/server.rs:182` | `/api/file` 路由 | body limit 改为 `MAX_BODY_BYTES + 64` |
| `src/server.rs:236-271` | `get_file` | 有 crypto 时序列化→封包→`application/octet-stream` |
| `src/server.rs:454-553` | `put_file` | 参数从 `Json<PutFileRequest>` 改为 `State + HeaderMap + Bytes`，有 crypto 时先解密再反序列化；错误状态保持现有语义 |
| `src/server.rs:1316-1365` 测试夹具 | `spawn_test_server_*` | 增加可选 crypto 参数的测试服务器构造（同时保留现有明文夹具） |

注意：`get_file` 序列化/加密目前在异步 runtime 上执行（`src/main.rs` 主 runtime 是 `current_thread`），已有 JSON 序列化也是同步的；ring AES-GCM 在 AES-NI 下很快，通常不需要 `spawn_blocking`，但大文件基准见 §5.3。

### 2.6 浏览器侧实现位置与 API

- **WebCrypto 可用性**：AES-GCM/HKDF 走 `crypto.subtle`，只在安全上下文可用（HTTPS / `http://localhost`、`http://127.0.0.1`）。官方 relay 是 HTTPS、本地 share URL 是 127.0.0.1，均可用；若用户强制 `--relay http://局域网地址` 或 `--host` 局域网明文 HTTP，则 `subtle` 可能不可用。**必须 fail closed**：显示明确错误，不降级明文。现有 `web/src/sha256.ts:4-7` 有 `@noble/hashes` 兜底 SHA-256，但项目没有纯 JS AES-GCM，不能为加密再引入新依赖。
- **新模块 `web/src/e2e.ts`**（约 70~100 行）：
  - `parseFragment(hash): { accessKey, contentKey? }`（也可留在 `index.html` 内联脚本里做最小解析，模块负责解码和加密）；
  - base64url 解码 43 字符 → 32 字节；
  - `crypto.subtle.importKey('raw', keyBytes, 'HKDF', false, ['deriveBits'])`，按固定 salt/info 派生 `c2s`/`s2c`；
  - `importKey('raw', derived, 'AES-GCM', false, ['encrypt', 'decrypt'])`；
  - `seal(plain: Uint8Array, aad: string): Promise<Uint8Array>` 生成 12 字节随机 nonce，`crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData}, key, plain)`，拼成 `nonce || ct||tag`；
  - `open(envelope: Uint8Array, aad: string): Promise<Uint8Array>`；
  - 缓存派生 key 的 Promise（页面生命周期只派生一次）；无 `contentKey` 时返回 null，走旧明文逻辑。
- **`web/index.html:14-30`**：
  - 解析新 fragment，保持 `window.location.hash` 不动（刷新/复制继续有效）；
  - `window.weditAccessKey = auth10`（认证头与 WS 只发这个）；
  - `window.weditContentKey = contentKey43`（仅本页 JS 内存）；
  - 预取 `fetch('api/file')` 仍只带 `X-Wedit-Key`；WS 仍用 `['wedit', 'key.'+auth]`。预取 Response 可能是二进制密文，`fetchFile` 负责解密。
- **`web/src/api.ts`**：
  - `fetchFile()`（`web/src/api.ts:111-126`）：得到 `res` 后，若有 `weditContentKey`：`arrayBuffer()` → `e2e.open` → `TextDecoder` → `JSON.parse`；否则保持 `res.json()`。若响应是加密类型但没有 key（例如用户只复制了 `#auth`），应给出明确错误，不能当 JSON 解析。
  - `putSave()` / `saveFile()`（`web/src/api.ts:128-166`）：有内容密钥时，把 `JSON.stringify(body)` 编码后 `e2e.seal`，设置 `Content-Type: application/octet-stream`，body 用加密字节；422 回退重试时重新加密新的全量 body（每次新 nonce）。403 错误响应仍是 JSON，`res.json()` 逻辑不变。
  - `requestHeaders()`、`connectFileSocket()`、`rawUrl()`、`downloadUrl()`、`customCssUrl()`、`resolveAssetUrl()`、`uploadFile()` 保持不变。
- **`web/src/delta-save.ts`**：不改。`prepareSaveBody` 仍在明文上算差分与目标 SHA-256（`web/src/delta-save.ts:27-42`）。
- **`web/src/main.ts`**：主流程基本不改；加载/保存状态机继续工作，解密失败会走现有 `loadFailed`/`saveStatus='error'` 路径。`web/src/i18n.ts:30,129` 中“10 位密钥”的提示文案可顺手更新。

---

## 3. 加密挂在哪一层与中继可见性

### 3.1 方案对比

| 维度 | A. 应用层加密 `/api/file` body（推荐） | B. 隧道帧层加密（`Frame::Data` / Request/Response） |
|---|---|---|
| 中继改动 | **0 行**（继续透传二进制 body） | 需要中继理解/协商加密、不能解析/直供资源，或至少改动帧编码与能力协商 |
| 浏览器改动 | `api.ts` + `e2e.ts`，约 150 行 | 浏览器必须改造为说隧道协议或额外自定义 HTTP 封装；当前浏览器是普通 HTTP/WS 到中继 |
| 流控/窗口/resume | 完全不动：仍按原始 HTTP 流分帧（`src/protocol/flow.rs:6-7`、`src/relay.rs:377-470`） | 每条流多帧消息需处理 AEAD 分片、nonce/序号、断线 resume 状态；复杂易错 |
| 静态资源直供 | 保持 `/assets/*` 直供，中继不感知正文 | 中继无法直供或必须把静态资源排除在“加密”之外，边界混乱 |
| 隐藏的元数据 | 只隐藏 body；path/headers/key/大小/时序仍可见 | 若只加密 Data 帧，Request 的 path/headers/status 仍可见；若要全隐藏，中继无法路由和做流控 |
| 兼容性 | 中继跨版本无感；旧 HTTP 客户端/SDK 少量影响 | `hello_v2/ready` 协商、跨版本混跑风险大，属于协议破坏性变更 |
| 成本/风险 | 小、可单点失败关闭 | 大，且收益仅多隐藏路径/头等元数据 |

**结论：选 A**。中继本来就需要解析 `/<id>/` 前缀、为每个 HTTP 请求分配 stream、读写 headers、直供 `/assets/*`、桥接 WS 帧（`src/relay.rs:334-389, 353-364, 476-520`）；浏览器也不是 tunnel 客户端。把加密局限在 `/api/file` 的体上，是能满足被动中继保密目标的最小切面。

### 3.2 实施后中继仍能看到什么

**能看见**：
- 会话 ID、URL 路径（`/api/file`、`/ws`、`/api/raw?...`、`/api/assets/<用户文档相对路径>?...`）；
- HTTP 方法、状态码、headers（包括 `x-wedit-key` 10 位访问密钥、WS 子协议 `key.<auth>`、`Content-Type`、`Content-Length`、Range 等）；
- `/api/file` 密文 body（长度约为明文字节数 +28，以及请求/响应频率、时序）；
- 所有静态资源、`index.html` 明文；
- **所有首期未加密通道**：`/api/raw` 的完整原始文件/媒体流、`/api/assets` 的附件和媒体、`/api/upload` 的上传字节、`/api/custom.css`、WS 中的 `file_changed.version`（16 位内容哈希，`src/document.rs:21-26`）和 `cursor {line,total_lines,text?}`；
- `asset_key`（22 位随机 token，`src/main.rs:572`）在明文 GET 响应中被加密隐藏，但只要请求 `/api/raw` 或 `/api/assets`，它会出现在 query `s=...` 中；`/api/raw` 的 `Content-Disposition` 还会泄露文件名（`src/server.rs:781-792`）。资产路径本身也会泄露文档里的相对路径名。

**看不见**：
- 256-bit 内容密钥 `K`（fragment 不进入 HTTP 请求；浏览器不发送）；
- `/api/file` 的文档正文、文件名、路径、配置、`asset_key`、`version` 明文（都在加密 JSON 内）。

### 3.3 `x-wedit-key` 暴露的评估

- 它不是加密密钥，中继看到它**不能解密** `/api/file` 密文；由于加密密钥独立随机 256-bit，中继无法通过 52-bit 访问密钥暴破内容密钥。
- 但它是当前会话的**控制凭据**：
  - 拿到它可调用 `GET /api/file`（只能得密文）、`PUT /api/file`（无法伪造合法密文，认证失败）、`/api/exit`（可关闭会话）、`/api/upload`（当前明文，可污染附件）、`/api/cursor`、WS（可收元数据/发 shutdown_ack 等）。
  - 在被动模型中中继不会主动利用，且它本来就代理所有流量；但若未来把中继日志/抓包交给第三方，等于泄露会话控制权和所有明文附件访问权。
- 因此设计上应：
  1. **明确区分访问密钥与内容密钥**，绝不把内容密钥当 auth header 发送；
  2. 文档中如实说明 `x-wedit-key` 对中继可见；
  3. `/api/upload` 等明文写接口若未来担心被持有访问密钥的日志窃取者滥用，可纳入二期加密；被动模型下不阻塞首期。

### 3.4 首期残留面（需在文档/隐私说明中明确）

1. 只读/二进制/PDF/图片/音视频文件的主体在 `/api/raw`/`/api/assets`，**中继可见**。
2. Markdown 附件/上传文件在 `/api/upload`/`/api/assets`，**中继可见**。
3. WS `file_changed.version` 和 `cursor` 元数据可见；`/api/cursor` 的 `text?` 当前 web 前端未调用（`web/src/api.ts:289-303` 只接收 WS，`src/server.rs:273-283` 提供 POST），但属于协议能力，建议共享模式下：
   - 服务端在 `share` 模式忽略 `text` 字段（或在前端/服务端直接不发送），避免第三方客户端误用泄露行文本；这不需要 WS 整体加密，成本几行。
4. `/api/custom.css` 若配置了自定义 CSS 也可见，通常不含文档正文。

---

## 4. 兼容与协商

### 4.1 版本兼容矩阵

| 组合 | 行为 |
|---|---|
| **旧 CLI + 新前端** | 正常部署中旧 CLI 内嵌旧前端，不会出现；若人为用新前端打开旧 CLI 链接（`#10位`），新前端解析为旧明文模式，`/api/file` 明文交互可用，不回归。 |
| **新 CLI + 旧前端** | 正常部署中新 CLI 内嵌新前端，不会出现；旧 relay 缺失的新哈希资源会回落隧道到新 CLI（`src/relay.rs:353-364`），最终拿到新前端。若极端情况下旧前端加载了新 CLI 的 `#auth.key` 链接，旧正则 `^[a-z0-9]{10}$`（`web/index.html:18`）直接判为无效，不发任何 API/WS 请求，**fail closed**。即使旧前端保留旧 10 位 fragment 手动访问新 CLI，share 模式下 `/api/file` 返回二进制密文、PUT 明文被拒，不会泄露明文。 |
| **跨版本 relay 直供 assets** | `index.html` 永远经隧道由 CLI 提供；`/assets/*` 只有中继内嵌同哈希资源才直供，哈希是内容寻址且文件不可变。中继旧/新缺少某个哈希时 `serve_embedded` 返回 None，自动回落隧道到 CLI 自身 dist（`src/relay.rs:353-364`、`docs/web-delivery.md`）。无需锁步发布；加密模块被打包进新的内容哈希 chunk，不会出现“新 index 配旧 JS”的情况。 |
| **旧/新 CLI 与本机明文模式** | 非 `--share`/`--relay` 的本地模式不生成内容密钥，fragment 仍是 `#auth`，服务端 `crypto=None`，所有现有本机/局域网/测试行为完全不变。 |
| **自定义 relay（`--relay`）** | `cfg.share` 同样为 Some（`src/main.rs:633-636`），因此同样启用加密；中继只看到二进制 body，旧/新 relay 均可透传。需要 relay 的 `max_body_size` 留出至少 28+ 字节余量（官方默认 100 MiB，正常无感）。 |

### 4.2 `hello_v2` / `ready` 是否加能力标志

**不需要，也不应加**：

- 加密发生在浏览器 ↔ CLI 的 HTTP body 上，中继只做字节转发、流控、Range、WS 桥接，不需要知道 body 是否加密。
- `hello_v2`/`ready` 是 CLI ↔ relay 的隧道握手（`src/protocol/mod.rs:36-47`、`src/relay.rs:138-190`、`src/tunnel.rs:333-367`），加标志会引入 CLI/relay 跨版本兼容成本和测试矩阵，却对被动中继保密没有收益。
- 加密是否启用的“协商”由两个天然条件决定，无需网络握手：
  - **CLI 侧**：是否处于 share 模式（`cfg.share.is_some()`），决定是否持有内容密钥并加解密 `/api/file`；
  - **浏览器侧**：fragment 是否带 `.contentKey` 第二段，决定是否启用加密分支。两者由同一条分享链接同时确定。
- `tunnel` 协议帧、`WINDOW=8`、`MAX_FRAME=256KiB`、resume 等全部零改动。

### 4.3 加密失败/异常时的行为

- **浏览器缺少 WebCrypto（非安全上下文）**：带内容密钥时显示错误并停止，不发送明文 `/api/file`，不降级。
- **fragment 内容密钥格式错误/长度不对**：视为无效链接，显示访问密钥错误，不请求。
- **GET 响应解密失败（key 不匹配、transit 篡改、旧 CLI 明文响应）**：`fetchFile` 抛错，页面显示加载失败并关闭预建 WS，不把密文当 JSON。
- **PUT 解密失败**：服务端返回 400/422 JSON；浏览器进入保存错误状态，保留本地草稿（`main.ts` 已有 error 状态和重试）。
- **share CLI 收到明文 PUT**：拒绝，不落盘明文不降级。
- **新前端遇到旧 CLI 明文响应但本地没有内容密钥**：按明文模式解析，工作正常。
- **新前端有内容密钥但收到 `application/json` 明文响应**（理论上只有服务端被替换/配置错误）：应拒绝并报错，避免静默降级；实现时用响应 `Content-Type` 或模式约定校验。

---

## 5. 成本与性能

### 5.1 改动规模估算（诚实区间）

**生产代码（不含测试）**

| 文件 | 估算 | 说明 |
|---|---:|---|
| `Cargo.toml` | +1 行 | 显式 `ring = "0.17"`（lockfile 已有，无新增第三方 crate） |
| `src/lib.rs` | +1 行 | 导出 crypto 模块供集成测试复用 |
| `src/crypto.rs`（新） | ~80~130 行 | key 编解码、HKDF、AES-GCM 封包/解包、错误类型 |
| `src/main.rs` | ~15~25 行 | 生成内容密钥、拼接 fragment、注入 AppState |
| `src/server.rs` | ~40~60 行 | AppState 字段、路由限制、`get_file` 加密、`put_file` 解密与 JSON 解析 |
| `web/index.html` | ~10~20 行 | 新旧 fragment 解析与 `window` 字段 |
| `web/src/e2e.ts`（新） | ~60~100 行 | WebCrypto HKDF/AES-GCM、缓存、可用性检查 |
| `web/src/api.ts` | ~20~35 行 | `fetchFile` 解密、`putSave` 加密、错误处理 |
| `web/src/i18n.ts` | ~2~4 行 | 可选错误/链接提示文案 |
| `README*.md`、`docs/relay-privacy.md` | ~10~20 行 | 格式、保护范围、残留面 |
| **合计（生产）** | **约 240~400 行** | 中继/协议/流控 **0 行** |

**测试代码（另计）**

| 文件 | 估算 |
|---|---:|
| `src/crypto.rs` 单测 / 固定向量 | ~80~120 行 |
| `src/server.rs` share 模式加解密集成测试 | ~120~180 行 |
| `tests/relay.rs` 更新现有明文断言 + 新 E2E 用例 | ~50~90 行 |
| `web/tests/e2e.test.ts`（新）+ 现有 socket/preload 测试调整 | ~140~220 行 |
| **合计（测试）** | **约 390~610 行** |

主要“隐形成本”在 `tests/relay.rs`：现有 `spawn_wedit` 把 `#` 后整个字符串当 `x-wedit-key`（`tests/relay.rs:302`），并在 `423-484` 直接 GET/PUT 明文 JSON；改为 `#auth.key` 后这些断言都必须适配，且需要从集成测试复用 Rust crypto 模块做加解密。工作量真实但不复杂。

### 5.2 依赖数

- **Rust**：新增第三方 crate 数 **0**。`ring 0.17.14` 已在 `Cargo.lock:883-887` 中并通过 `rustls` 的 `ring` feature 编入（`Cargo.toml:21`）；只需在 `Cargo.toml` 增加一行直接依赖，不改版本、不增加构建来源。二进制体积预计几乎不变（TLS 已链接 ring 的 AES-GCM/HKDF 路径，新增 API 可能带入少量符号；需发布前对比一次大小）。
- **前端**：新增 npm 依赖 **0**。使用浏览器原生 `crypto.subtle` 的 HKDF + AES-GCM；不引入 `@noble/ciphers`。代价是非安全上下文不可用（已 fail closed）。
- 无 `aes-gcm`/`hkdf`/`hmac` 等新 crate。

### 5.3 性能与内存判断

- **新增延迟量级**（现代桌面/手机 AES-NI/ARMv8 Crypto Extensions；AES-GCM 吞吐通常 GB/s 级，WebCrypto 也走原生加速；以下为量级判断，发布前建议做一次 1MB/10MB/100MB 基准）：
  - 典型 10 KB 文档：加解密 <1 ms，肉眼无感；
  - 1 MB 文档：每侧约 1~5 ms，加 JSON 序列化/网络后无感；
  - 10 MB 文档：每侧约 10~50 ms（含内存拷贝），可接受；
  - 100 MiB 上限：每侧约 0.1~0.5 s+，且内存峰值显著，移动端可能吃紧；现有 100 MiB 限制本来就重（`src/document.rs:8`），加密只是放大常数，建议文档注明大文件不建议分享或后续单独评估降限。
- **频率影响**：
  - `/api/file` GET：页面加载一次 + 外部修改 `file_changed` 时刷新（`main.ts:928+`），非常低频；
  - PUT：自动保存 800ms 防抖（`main.ts:35, 518-531`），且 `delta-save` 大多数时候只发几百字节 patch（`delta-save.ts:27-42`）；普通保存新增延迟 <1 ms；
  - 静态资源、WS、`/api/exit`、`HEAD` 完全不受影响。
- **Nonce/KDF 开销**：HKDF 每页只做一次（2 个派生），随机 nonce 每条消息一次，均可忽略。
- **内存影响**：
  - Rust GET：`serde_json::to_vec` 生成 JSON，再生成一份密文（或原地追加 tag 后前置 nonce）→ 峰值约为明文 JSON 的 1~2 倍；PUT：请求 body 已由 axum 缓冲，解密/解析再分配明文 JSON 字符串 → 约多一份 body 大小。
  - 浏览器 GET：`arrayBuffer` + 解密输出 + `TextDecoder` 字符串 + `JSON.parse` 对象 → 峰值约为文档体积的 3~4 倍；100 MiB 文本在低端移动浏览器上可能 OOM。可以考虑：
    - 不采用 Base64 文本封装（避免 +33% 和重复编解码）；
    - 不在加密路径中额外保留明文副本（尽量原地/单次拷贝）；
    - 如产品接受，可在 `--share` 时对大文档提示或降低分享上限；不要为省内存改成流式 AEAD（GCM 需要完整 tag 才可认证，分块会引入复杂协议）。
- **最可能引入复杂度/性能坑的点**：
  1. **把内容密钥发出去**：误用 `x-wedit-key` 或 query 传内容密钥，或从 52-bit key 派生内容密钥 → 直接破坏 E2E。
  2. **跨语言编码不一致**：HKDF salt/info 字节、base64url 无填充、`nonce||ct||tag` 布局、AAD 字符串在 Rust 与 TS 不一致。必须用固定向量双向互测。
  3. **Nonce 设计**：不要用跨刷新/重启会归零的计数器；随机 12 字节最稳。
  4. **Body 限额差 28 字节**：服务端 `/api/file` limit 不 +64 会导致极限大小保存 413；中继限 100 MiB 也需文档说明。
  5. **错误响应也加密/解析**：只加密 GET 成功 body 与 PUT 请求；403/409/422 错误必须保持 JSON，否则 `saveFile` 的 read_only/conflict/422 回退逻辑会坏（`web/src/api.ts:148-159`）。
  6. **流式接口误伤**：把 `/api/raw` 或 `/api/assets` 纳入整包加密会破坏 Range/媒体播放或造成整文件缓冲（`src/stream.rs:14-75`、`docs/flow-control.md`）。
  7. **WebCrypto 不可用时的静默降级**：必须 fail closed；尤其是通过非 HTTPS 自建 relay 或 `--host` 暴露到局域网 HTTP 时。
  8. **非 share 模式回归**：本地模式和现有测试必须继续走明文，`crypto=None` 时行为完全相同。
  9. **当前单线程 runtime 上的大 body 同步加密**：`main.rs` 使用 `current_thread`；10MB 级加密通常几毫秒，暂不必 `spawn_blocking`，但要实测并关注大文件时的队头阻塞（已有 JSON 解析本身就在 async 线程）。
  10. **链接变长对脚本/测试/文档的连带影响**：`tests/relay.rs`、`--json` 消费方、`i18n` 提示、README/privacy 文档都要同步。

---

## 6. 测试方案

现有测试结构：Rust 单元/集成测试在 `src/server.rs` 的 `mod tests`、`tests/relay.rs`、`tests/binary.rs` 等；前端在 `web/tests/*.test.ts`（Bun test）。最小验证集如下：

### 6.1 跨语言固定向量（最关键）

在 Rust `crypto.rs` 与 `web/tests/e2e.test.ts` 各放同一组固定输入：

- 固定 32 字节 key（例如 `00..1f` 序列）及对应 43 字符 base64url；
- 固定 salt/info、固定 12 字节 nonce、固定 JSON 明文；
- 断言：
  - Rust 派生出的 `k_c2s` / `k_s2c` 与 WebCrypto HKDF 结果一致（可用已知 HKDF 向量十六进制）；
  - Rust `seal` 得到的 `nonce||ct||tag` 十六进制与 WebCrypto `encrypt` 结果一致（或双向互解）；
  - 修改 1 bit 密文/tag/nonce/AAD/key 任意一项，两侧均拒绝解密。

### 6.2 Rust 测试

- `src/crypto.rs` 单测：
  - key 生成随机、长度/base64url 往返；
  - seal/open 往返；
  - tamper/AAD 错误/截断 envelope 报错；
  - 最大 body 单条消息边界（至少测试 1MiB 级）。
- `src/server.rs`：
  - 新增启用 crypto 的测试夹具（现有 `spawn_test_server_*` 在 `src/server.rs:1316-1365` 附近）；
  - `GET /api/file` 返回 `application/octet-stream` 密文，解密后 JSON 与明文模式一致（含 content/path/filename/config/asset_key）；
  - 加密 PUT 全量、加密 PUT delta（`target_hash` 仍匹配）、422/409 行为与明文模式一致；
  - 加密模式下明文 PUT 被拒绝、未改动磁盘；
  - `HEAD /api/file` 仍 200；
  - 认证失败 403 仍是普通 JSON；
  - 现有非 share 明文测试全部不改且通过。
- `tests/relay.rs`：
  - 更新 `spawn_wedit` 及现有断言：从 URL fragment 拆出 auth 给 `x-wedit-key`，加密解密 `/api/file` 的 GET/PUT；
  - 新增用例：`--relay` 生成的 `ready.url` / `relay_url` 带 `.<43位>` 内容密钥；通过中继完成加密 PUT 后磁盘内容正确；直接访问 relay 看到的 `/api/file` 响应不是明文 JSON；旧/未知哈希 assets 回落隧道测试继续通过（现有 `tests/relay.rs:100-130` 附近逻辑）；
  - `/api/raw`、`/api/assets` 保持现有明文流式测试，作为“首期残留面”的回归基线。
- `src/main.rs` 单测：链接拼接/share 模式 fragment 形态（可抽小函数测试），现有 `official_relay_notice` 前缀判断不受 fragment 影响。

### 6.3 前端测试

- 现有 `web/tests/socket.test.ts`、`preload-module-error.test.ts`：
  - 更新预取/WS 测试确认新 fragment 下 `window.weditAccessKey` 只含 10 位、`x-wedit-key` 与 WS subprotocol 仍只发 auth；
  - 保留/补充旧 10 位 fragment 的明文模式测试（现有用例继续覆盖）。
- 新增 `web/tests/e2e.test.ts`：
  - fragment 解析：旧格式、新格式、缺失/错误长度/base64url 非法字符/大写 auth；
  - HKDF/AES-GCM 固定向量与 Rust 对齐；
  - tamper 失败；
  - 无 `crypto.subtle` 时启用内容密钥直接失败、不发明文请求。
- `web/tests/socket.test.ts` / `delta-save.test.ts`：
  - 有内容密钥时 `fetchFile` 解密真实加密响应（Bun 的 WebCrypto 可直接生成密文）；
  - 有内容密钥时 `saveFile` 的 PUT body 是二进制密文、Content-Type 改变、每次 nonce 不同；422 重试的第二次请求也重新加密；
  - 无内容密钥时保持现有 `calls[0].body` 为 JSON 的断言（`web/tests/delta-save.test.ts:194-317` 全部应继续通过）。

---

## 7. 分阶段落地建议

由于 CLI 内嵌 web 产物，且链接格式与加解密必须同时生效，**核心功能不能拆成“只发服务端”或“只发前端”的独立可发布步骤**（否则新 CLI + 旧前端会打不开分享链接，或新前端 + 旧 CLI 无法验证密钥）。建议按以下 3 步/PR 节奏推进：

### 步骤 1：密码学原语与固定向量（可独立合并，无运行时行为变化）
- 新增 `src/crypto.rs`、`Cargo.toml` 的 `ring` 直依、`src/lib.rs` 导出；
- 新增 `web/src/e2e.ts` 的纯函数层；
- 加 Rust/TS 跨语言固定向量测试。
- 价值：先把编码、HKDF、AES-GCM、envelope 布局锁死，后续接入风险最低。

### 步骤 2：`--share` 核心 E2E（必须在同一个 PR / 同一发布单元完成）
- CLI：share 模式生成内容密钥、fragment 改为 `#auth.key`、`AppState` 注入 `SessionKeys`；
- 服务端：`get_file` 成功响应加密、`put_file` 解密后解析、body limit +64；
- 前端：`index.html` 解析新 fragment、`api.ts` 的 `fetchFile` 解密与 `putSave` 加密；
- 共享模式禁用/忽略 `/api/cursor` 的 `text` 字段（低成本关闭一个内容片段泄露面）；
- 更新 `tests/relay.rs` 现有断言、补齐 rust/web 测试、更新 README 与 `docs/relay-privacy.md` 的保护范围描述。
- 这一步完成后，可编辑文本文档的正文对被动中继端到端加密；附件/`/api/raw` 明确标注不覆盖。

### 步骤 3（可选，按用户反馈决定）：扩展或收口
- 若用户接受“附件和二进制预览不在范围”：只在 UI/隐私文档写清边界，并在分享模式隐藏不必要的元数据（如已做的 cursor text 处理）。
- 若希望覆盖上传内容：对 `/api/upload` 请求体做同样的 AEAD（CLI 解密后仍写明文到磁盘，代码增量很小），但注意随后 `/api/assets` 读取仍是明文，只能算部分改善。
- 若希望覆盖只读/原始文件或媒体：需要单独方案（小文件 fetch→解密→Blob URL；音视频 Range 需分段 AEAD + MSE 或放弃流式），成本/性能风险显著上升，不建议放进本期。
- 可选小优化：按需把 `x-wedit-key` 访问密钥从 10 位提高到更高熵（独立于内容密钥，不属于本期必需）。

---

## 8. 需要用户确认的开放项

1. **保护范围是否接受首期只覆盖 `/api/file` 文本文档正文**，`/api/raw`、`/api/assets`、`/api/upload`、WS `version`/`cursor.text` 仍明文？这是满足“实现成本小、不引入性能问题”的关键取舍；若要覆盖媒体附件，成本和风险会明显上一个量级。
2. **fragment 格式**：采用 `#<auth10>.<43位base64url内容密钥>`（推荐），还是愿意改成单一 256-bit 密钥并同步改造访问密钥长度/所有脚本？前者对现有鉴权改动最小。
3. **`local_url` 是否也带内容密钥**：推荐带（share 进程统一加密，避免回环明文旁路）；不带则需要服务端允许多模式分支，增加状态判断。
4. **是否接受 `ring` 作为直接依赖**（lockfile 已有、无新增 crate，仅 Cargo.toml 一行），以及是否要求发布前实测 1/10/100 MiB 文档的加解密耗时与内存峰值。