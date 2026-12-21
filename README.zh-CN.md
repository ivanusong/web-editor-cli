# 为远程终端打造的轻量 Markdown 编辑器

[English](README.md)

## 项目简介

> 一条命令，把舒适的 Markdown 编辑体验从远程终端带到桌面。

### **替代厚重的 Markdown 应用**

你可能超爱 Nvim（我也是，我是深度终端 + nvim 使用者），但 Markdown 始终需要一个至少 H5 级别的应用才能得到完整的编辑、预览体验。wedit 最初的设计目标就是解决 rex 远程终端工作场景下，nvim 对 md 支持不足的问题。

### 分散在各设备中的文件，都在你当前设备中编辑

随后，以 T3 Code、Hermes、Orca 为代表的远程优先的 ADE 开发工具，除了不再内置编辑器，更是纷纷在内置终端里增加了远程端口转发能力，使得本地浏览器可以轻松访问远程机器的端口，这些工具可能部署在家里、办公室、AWS 等云端。而总有一些轻量编辑场景又需要我们亲自完成，利用 wedit，随时随地都允许你开启一个完整的编辑器，只需要你有一个浏览器。

wedit 为这些场景做了网络上的优化，NAT 后的设备也能通过自建中继服务被任意网络访问。

## 功能与特性

<https://github.com/user-attachments/assets/1611ecfa-fe2d-4d78-bb94-1bef85ca1dc0>

<br />

- ✍️ **完整的 Markdown 编辑体验 -** 由 [Milkdown](https://github.com/Milkdown/milkdown) 驱动的所见即所得的编辑视图，也支持附件拖拽、粘贴上传，常用编辑快捷键
- 🌎 **远程编辑 -** 本机浏览器直接编辑远端服务器中的文件，支持本地、[Rex](https://www.superlogical.com/rex) 自动打开浏览器进行编辑，远程直连设备通过 URL 编辑，以及处在 NAT 后的设备通过中继服务编辑
- **📱 移动端适配 -** 响应式适配移动端浏览器，利用缓存与增量编辑优化弱网环境使用体验
- **🤖 Agent 集成 -** 通过 Skill 实现让 Harness 把需要协助编辑的文件（如 `.env`）主动交给用户编辑处理

## 安装使用

### 安装

macOS / Linux 使用脚本一键安装

```bash
curl -fsSL https://raw.githubusercontent.com/ivanusong/web-editor-cli/master/scripts/install.sh | sh
```

或使用 Homebrew / mise

```bash
brew install ivanusong/tap/wedit
mise use -g github:ivanusong/web-editor-cli
```

Windows 用户可从 GitHub Release 下载 `wedit-x86_64-pc-windows-msvc.zip`，解压
`wedit.exe` 后将所在目录加入 `PATH`。

### 更新

```bash
wedit update          # 升级到最新版本
wedit update --check  # 仅检查是否有更新
```

两个命令都通过 `curl` 查询 GitHub Releases，已是最新版时直接退出。Linux 和 macOS 上，Homebrew 或 mise 安装的版本由对应的包管理器升级，其他安装方式使用内置安装脚本。Windows 用户需手动下载新版本。

### 使用

```bash
wedit                                 # 从当前目录选择文件，等同于 wedit .
wedit notes.md                        # 编辑一个文件
wedit notes.md --port 8080 --no-open  # 指定端口，只打印编辑地址，不开启浏览器
wedit .env -d --no-open --json        # 后台启动并输出 JSONL 事件，便于 Agent 或脚本集成
wedit draft.md --host 127.0.0.1       # 仅限本机访问
```

传入任意目录可在终端浏览选择文件：方向键或 `hjkl` 移动，Enter 或 `o` 打开，Backspace 或 `-` 返回上级，`/` 过滤，`q` 退出。

默认监听 `127.0.0.1`，从 `4101`–`4199` 顺序选择首个空闲端口；远程会话中还会额外监听 Tailscale 或局域网地址，方便其他设备直接访问，也可用 `--share` 经中继生成公网分享链接（见[中继](#中继)）。全部选项见 `wedit --help`。

**持有完整链接的人可以读写文档**，请避免公开分享；私密文件请用本机、SSH 转发或 Tailscale。

### 配置文件

默认读取 `~/.config/wedit/config.toml`（或 `$XDG_CONFIG_HOME/wedit/config.toml`，可用 `WEDIT_CONFIG` 覆盖），优先级：**CLI 参数 > 配置文件 > 默认值**。运行 `wedit --config` 直接打开配置文件，不存在时自动生成全注释模板。

```toml
# 排版
font_family = '"Inter", "PingFang SC", sans-serif'
font_size = 16
line_height = 1.65
content_width = 760
text_align = "justify"       # "left"（默认）或 "justify"
# custom_css = "~/.config/wedit/custom.css"

assets_dir = ""              # 附件上传目录，空为文档同级，可设 "assets" 等子目录

# 行为
# host = "127.0.0.1"        # 显式设置后不再自动选择远程监听地址
tailscale = "auto"           # "auto" | "off" | "on"（on 强制启用）
lan = true                   # false 禁用局域网回退
# port = 4101                # 省略时从 4101–4199 自动选端口，0 为随机
open = true                  # false 只打印地址，不开浏览器
rex = "auto"                 # "auto" | "on" | "off"
# close_grace_ms = 500       # 关页宽限期（毫秒），默认随网络延迟自适应
```

在「外观」面板调整排版、切换主题或源码换行，偏好保存在浏览器 Cookie 中，同一主机名的不同端口共用；面板排版优先于配置文件，点「恢复默认排版」恢复。

## 中继

对于处在 NAT 后无法直连的设备，可借助中继服务生成公网编辑链接。

### 客户端

```bash
wedit notes.md --share  # 使用内置官方中继，开箱即用
wedit notes.md --relay https://edit.example.com --relay-token "$TOKEN"  # 指定中继
```

官方中继（`https://relay.wedit.app`）可读取内容，链接 1 小时后自动断开，长期或私密使用请自建。也可在配置文件末尾追加多个 `[[relays]]` 替代官方中继，`--share` 会竞速连接，`token` 可省略：

```toml
[[relays]]
url = "https://a.example.com"
token = "token-a"
```

### 服务端

中继功能内置在二进制中，一条命令启动，可搭配域名、TLS、反向代理使用：

```bash
wedit relay --token "$TOKEN"
```

默认监听 `127.0.0.1:4201`（`--listen` 修改）；`--ttl` 设置隧道存活时长（秒），默认无超时；`--token` 为注册令牌，省略时任何能连到中继的人都可注册，私有部署建议配置。

中继可以看到文件内容和鉴权头，仅允许可信客户端。详见[中继隐私说明](docs/relay-privacy.md)。

## Neovim 插件

用 `<leader>M` 打开或关闭当前文档。浏览器会跟随 Neovim 光标滚动，在浏览器里输入时暂停跟随。只要缓冲区没有本地改动，浏览器保存时就会自动刷新它。

确保 `wedit` 在 `PATH` 中，再用 [lazy.nvim](https://github.com/folke/lazy.nvim) 加载插件。

```lua
{
  "ivanusong/web-editor-cli",
  cmd = { "WeditOpen", "WeditStop", "WeditToggle" },
  keys = {
    { "<leader>M", "<cmd>WeditToggle<cr>", desc = "Web Live Edit (wedit)" },
  },
  opts = {},
}
```

命令 `:WeditOpen [file]`、`:WeditToggle` 和 `:WeditStop`。用 `:WeditStop!` 停止全部实例。

## 从源码构建

构建需要 Rust 和 Bun。

```bash
git clone https://github.com/ivanusong/web-editor-cli.git
cd web-editor-cli
cargo build --release
mkdir -p ~/.local/bin
cp target/release/wedit ~/.local/bin/wedit
```

## 致谢

wedit 的编辑体验构建在 [Milkdown](https://github.com/Milkdown/milkdown) 与 [CodeMirror](https://codemirror.net/) 之上，包括项目中使用的各种开源库，感谢这些项目的维护者。

## License

[MIT](LICENSE)
