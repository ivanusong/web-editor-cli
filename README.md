# Fast Markdown Editor for Remote Terminal

[简体中文](README.zh-CN.md)

## Overview

> One command to bring a comfortable Markdown editing experience from your remote terminal to your desktop.

### **Replace Heavy Markdown Apps**

You probably love Neovim (me too—I'm a heavy terminal + nvim user), but Markdown really needs at least a web-grade app for a complete editing and preview experience. wedit was originally designed to solve nvim's limited Markdown support in remote Rex terminal workflows.

### Edit Files Across Any Machine Right From Your Current Device

More recently, remote-first agentic development environments (ADEs) like T3 Code, Hermes, and Orca have moved away from built-in editors while adding remote port forwarding to their integrated terminals, making it effortless for a local browser to reach ports on remote machines—whether at home, in the office, or in the cloud on AWS. Yet there are always lightweight editing tasks that still need a human touch. With wedit, you can spin up a full editor anywhere, anytime—all you need is a browser.

wedit is network-optimized for these workflows, and machines behind NAT can still be reached from any network via a self-hosted relay.

## Features

<https://github.com/user-attachments/assets/1611ecfa-fe2d-4d78-bb94-1bef85ca1dc0>

<br />

- ✍️ **Complete Markdown Editing Experience -** WYSIWYG editing powered by [Milkdown](https://github.com/Milkdown/milkdown), with drag-and-drop and paste uploads for attachments plus common editing shortcuts
- 🌎 **Remote Editing -** Edit files on remote servers directly in your local browser, with automatic browser launch locally and in [Rex](https://www.superlogical.com/rex), URL access for directly reachable remote hosts, and relay support for devices behind NAT
- 📱 **Mobile-Friendly -** Responsive layout for mobile browsers, with caching and incremental edits to keep things smooth on slow networks
- 🤖 **Agent Integration -** Integrates via a Skill so your agent harness can hand off files that need human input (such as `.env`) directly to you for editing

## Installation & Usage

### Installation

One-line install script for macOS / Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/ivanusong/web-editor-cli/master/scripts/install.sh | sh
```

Or install with Homebrew / mise:

```bash
brew install ivanusong/tap/wedit
mise use -g github:ivanusong/web-editor-cli
```

On Windows, download the `wedit-x86_64-pc-windows-msvc.zip` archive from the
GitHub Release page, extract `wedit.exe`, and add its directory to `PATH`.

### Updating

```bash
wedit update          # Upgrade to the latest version
wedit update --check  # Check for updates without installing
```

Both commands use `curl` to check GitHub Releases and skip installation if wedit is up to date. On Linux and macOS, wedit uses Homebrew or mise for managed installations and the bundled install script otherwise. On Windows, download the new release manually.

### Usage

```bash
wedit                                 # Pick a file from the current directory (same as wedit .)
wedit notes.md                        # Edit a single file
wedit notes.md --port 8080 --no-open  # Specify a port and only print the URL without opening a browser
wedit .env -d --no-open --json        # Run in the background and emit JSONL events for agent or script integration
wedit draft.md --host 127.0.0.1       # Local access only
```

Pass any directory to browse and pick a file in the terminal: move with arrow keys or `hjkl`, open with Enter or `o`, go up with Backspace or `-`, filter with `/`, and quit with `q`.

By default, `wedit` listens on `127.0.0.1` and picks the first free port from `4101`–`4199`. In remote sessions it also binds a Tailscale or LAN address for direct access from other devices, or you can use `--share` to create a public link through a relay (see [Relay](#relay)). Run `wedit --help` for all options.

**Anyone with the full link can read and edit the document.** Avoid sharing links publicly; use localhost, SSH port forwarding, or Tailscale for private files.

### Configuration

Reads `~/.config/wedit/config.toml` by default (or `$XDG_CONFIG_HOME/wedit/config.toml`, overridable via `WEDIT_CONFIG`). Precedence: **CLI flags > config file > defaults**. Run `wedit --config` to open the config file directly—if it doesn't exist yet, a fully commented template is created automatically.

```toml
# Typography
font_family = '"Inter", system-ui, sans-serif'
font_size = 16
line_height = 1.65
content_width = 760
text_align = "justify"       # "left" (default) or "justify"
# custom_css = "~/.config/wedit/custom.css"

assets_dir = ""              # Attachment upload directory; empty = same directory as the document, or set a subdir like "assets"

# Behavior
# host = "127.0.0.1"        # Setting this explicitly disables automatic remote listening
tailscale = "auto"           # "auto" | "off" | "on" ("on" forces Tailscale)
lan = true                   # false disables LAN fallback
# port = 4101                # Omit to auto-pick from 4101–4199, 0 for random
open = true                  # false only prints the URL without opening a browser
rex = "auto"                 # "auto" | "on" | "off"
# close_grace_ms = 500       # Close grace period (ms); adapts to network latency by default
```

Adjust typography, theme, or source line wrapping in the **Appearance** panel. Preferences are stored in a browser cookie shared across ports on the same hostname. Panel typography overrides the config file; click **Reset typography** to restore your configured defaults.

## Relay

For devices behind NAT that cannot be reached directly, you can use a relay service to generate a public editing link.

### Client

```bash
wedit notes.md --share  # Use the built-in official relay out of the box
wedit notes.md --relay https://edit.example.com --relay-token "$TOKEN"  # Use a custom relay
```

The official relay (`https://relay.wedit.app`) can read document content and automatically disconnects links after 1 hour—self-host a relay for long-lived or private use. You can also append one or more `[[relays]]` entries at the end of your config file to replace the official relay; `--share` races them to connect, and `token` is optional:

```toml
[[relays]]
url = "https://a.example.com"
token = "token-a"
```

### Server

The relay server is built into the same binary and starts with a single command. Pair it with a domain, TLS, and a reverse proxy:

```bash
wedit relay --token "$TOKEN"
```

Listens on `127.0.0.1:4201` by default (override with `--listen`). `--ttl` sets the tunnel lifetime in seconds (no timeout by default). `--token` sets the registration token—omitting it allows anyone who can reach the relay to register a tunnel, so setting a token is recommended for private deployments.

The relay can see file contents and auth headers, so only allow trusted clients. See [Relay Privacy](docs/relay-privacy.md) for details.

## Neovim Plugin

Press `<leader>M` to open or close the current document. The browser follows your Neovim cursor and pauses scrolling while you type in the browser. Saving in the browser automatically reloads the buffer as long as it has no local unsaved changes.

Make sure `wedit` is on your `PATH`, then load the plugin with [lazy.nvim](https://github.com/folke/lazy.nvim):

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

Commands: `:WeditOpen [file]`, `:WeditToggle`, and `:WeditStop`. Use `:WeditStop!` to stop all instances.

## Build from Source

Requires Rust and Bun.

```bash
git clone https://github.com/ivanusong/web-editor-cli.git
cd web-editor-cli
cargo build --release
mkdir -p ~/.local/bin
cp target/release/wedit ~/.local/bin/wedit
```

## Acknowledgments

wedit's editing experience is built on [Milkdown](https://github.com/Milkdown/milkdown) and [CodeMirror](https://codemirror.net/), along with many other open-source libraries used in this project. Huge thanks to all their maintainers.

## License

[MIT](LICENSE)
