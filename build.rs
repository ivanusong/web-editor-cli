use std::env;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::Command;

use flate2::write::GzEncoder;
use flate2::Compression;

fn main() {
    emit_version();

    println!("cargo:rerun-if-changed=web/dist");
    println!("cargo:rerun-if-changed=web/dist/assets");
    println!("cargo:rerun-if-env-changed=WEDIT_SKIP_WEB_BUILD");

    let dist_dir = Path::new("web/dist");
    ensure_web_dist(dist_dir);

    let out_dir =
        Path::new(&env::var("OUT_DIR").expect("OUT_DIR is set")).join("web_dist_embedded");
    prepare_embedded_dist(dist_dir, &out_dir);
}

fn ensure_web_dist(dist_dir: &Path) {
    let index_html = dist_dir.join("index.html");

    if index_html.exists() {
        return;
    }

    if env::var("WEDIT_SKIP_WEB_BUILD").as_deref() == Ok("1") {
        panic!(
            "web/dist/index.html is missing while WEDIT_SKIP_WEB_BUILD=1; run `cd web && bun run build` first"
        );
    }

    let web_dir = Path::new("web");
    if !web_dir.join("node_modules").exists() {
        let status = Command::new("bun")
            .args(["install", "--frozen-lockfile"])
            .current_dir(web_dir)
            .status()
            .expect("failed to execute `bun install --frozen-lockfile` in web/");
        if !status.success() {
            panic!("`bun install --frozen-lockfile` failed with status: {status}");
        }
    }

    let status = Command::new("bun")
        .args(["run", "build"])
        .current_dir(web_dir)
        .status()
        .expect("failed to execute `bun run build` in web/");
    if !status.success() {
        panic!("`bun run build` failed with status: {status}");
    }
}

fn is_compressible(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
            .as_deref(),
        Some("html" | "js" | "mjs" | "css" | "svg" | "json" | "txt" | "xml")
    )
}

fn prepare_embedded_dist(src_root: &Path, dst_root: &Path) {
    if dst_root.exists() {
        fs::remove_dir_all(dst_root).expect("failed to clean embedded web_dist dir");
    }
    fs::create_dir_all(dst_root).expect("failed to create embedded web_dist dir");

    if !src_root.exists() {
        return;
    }

    copy_and_compress_dir(src_root, src_root, dst_root);
}

fn copy_and_compress_dir(src_root: &Path, current: &Path, dst_root: &Path) {
    let entries = fs::read_dir(current).expect("failed to read web/dist directory");
    for entry in entries {
        let entry = entry.expect("failed to read web/dist entry");
        let path = entry.path();
        let rel = path
            .strip_prefix(src_root)
            .expect("entry path is inside src_root");

        if path.is_dir() {
            copy_and_compress_dir(src_root, &path, dst_root);
            continue;
        }

        let dst_path = dst_root.join(rel);
        if let Some(parent) = dst_path.parent() {
            fs::create_dir_all(parent).expect("failed to create embedded asset parent dir");
        }

        let raw = fs::read(&path).expect("failed to read web/dist asset");
        if is_compressible(&path) {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
            encoder
                .write_all(&raw)
                .expect("failed to gzip web/dist asset");
            let compressed = encoder.finish().expect("failed to finish gzip stream");
            if compressed.len() < raw.len() {
                let mut gz_name = dst_path.into_os_string();
                gz_name.push(".gz");
                fs::write(gz_name, compressed).expect("failed to write gzipped asset");
                continue;
            }
        }

        fs::write(dst_path, raw).expect("failed to copy asset");
    }
}

/// Injects the binary version; git tags are the single source of truth and `Cargo.toml`'s
/// version is only a placeholder.
///
/// Precedence:
/// 1. `WEDIT_VERSION` -- injected by CI on tag builds (release.yml) without mutating Cargo.toml.
/// 2. `git describe --tags` -- used by local `cargo build` / `build.sh`, with `-dirty` suffix.
/// 3. `CARGO_PKG_VERSION` -- fallback when git is unavailable (source tarball), yielding 0.0.0-dev.
fn emit_version() {
    println!("cargo:rerun-if-env-changed=WEDIT_VERSION");
    // commit 更新的是 ref 文件而非 HEAD，只监听 HEAD 会漏掉提交；refs 目录同时覆盖分支与 tag。
    // worktree 里 .git 是文件，真实 gitdir 路径必须用 --git-path 问 git。
    for name in ["HEAD", "refs", "packed-refs"] {
        if let Some(path) = git_output(&["rev-parse", "--git-path", name]) {
            if Path::new(&path).exists() {
                println!("cargo:rerun-if-changed={path}");
            }
        }
    }

    let version = env::var("WEDIT_VERSION")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(git_describe)
        .unwrap_or_else(|| env::var("CARGO_PKG_VERSION").expect("CARGO_PKG_VERSION is set"));

    println!("cargo:rustc-env=WEDIT_VERSION={version}");
}

fn git_output(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn git_describe() -> Option<String> {
    Some(
        git_output(&["describe", "--tags", "--always", "--dirty"])?
            .trim_start_matches('v')
            .to_string(),
    )
}
