#![cfg(unix)]
mod common;
use common::http;
use hyper::StatusCode;
use std::io::{Read, Seek, SeekFrom, Write};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

const SIZE: u64 = 10 << 30;

fn read_at(path: &std::path::Path, offset: u64, len: usize) -> Vec<u8> {
    let mut buf = vec![0; len];
    let mut file = std::fs::File::open(path).unwrap();
    file.seek(SeekFrom::Start(offset)).unwrap();
    file.read_exact(&mut buf).unwrap();
    buf
}

#[tokio::test]
async fn binary_target_is_read_only_and_raw_streams_ranges() {
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
    const TAIL: &[u8] = b"TAILMARK";
    tokio::time::timeout(Duration::from_secs(20), async {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shot.png");
        {
            let mut file = std::fs::File::create(&path).unwrap();
            file.write_all(PNG).unwrap();
            file.seek(SeekFrom::Start(SIZE - TAIL.len() as u64))
                .unwrap();
            file.write_all(TAIL).unwrap();
            file.set_len(SIZE).unwrap();
        }
        let config = dir.path().join("config.toml");
        std::fs::write(
            &config,
            "[[web.sources]]\nurl = \"https://cdn.example.com/editor/\"\n",
        )
        .unwrap();
        let before_mtime = std::fs::metadata(&path).unwrap().modified().unwrap();
        let before_entries = std::fs::read_dir(dir.path()).unwrap().count();

        let mut child = Command::new(env!("CARGO_BIN_EXE_wedit"))
            .current_dir(dir.path())
            .env("WEDIT_CONFIG", &config)
            .env("RUST_LOG", "warn")
            .args([
                "--json",
                "--no-open",
                "--host",
                "127.0.0.1",
                "-p",
                "0",
                "--timeout",
                "0",
            ])
            .arg(&path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        stdout.read_line(&mut line).await.unwrap();
        tokio::spawn(async move {
            let _ = tokio::io::copy(&mut stdout, &mut tokio::io::sink()).await;
        });
        let ready: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(ready["event"], "ready", "{ready}");
        let local = ready["local_url"].as_str().unwrap();
        let (addr, key) = local
            .strip_prefix("http://")
            .unwrap()
            .split_once("/#")
            .unwrap();
        let port = addr.parse::<std::net::SocketAddr>().unwrap().port();

        let (status, _, body) = http(port, "GET", "/", &[], vec![]).await;
        assert_eq!(status, StatusCode::OK);
        let page = std::str::from_utf8(&body).unwrap();
        assert!(page.contains(r#"data-web-sources="https://cdn.example.com/editor/""#));
        assert!(page.contains(r#"data-read-only="true""#));

        let (status, _, body) =
            http(port, "GET", "/api/file", &[("x-wedit-key", key)], vec![]).await;
        assert_eq!(status, StatusCode::OK);
        let file: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(file["kind"], "binary");
        assert_eq!(file["mime"], "image/png");
        assert_eq!(file["size"], SIZE);
        let version = file["version"].as_str().expect("version missing");
        assert!(!version.is_empty() && version != "missing");
        let asset_key = file["asset_key"].as_str().expect("asset_key missing");
        assert!(!asset_key.is_empty());
        assert!(
            file.get("content").is_none(),
            "binary response leaked content"
        );

        let raw = format!("/api/raw?s={asset_key}&v={version}");
        let (status, headers, body) = http(port, "HEAD", &raw, &[], vec![]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            headers["content-length"].to_str().unwrap(),
            SIZE.to_string()
        );
        assert_eq!(headers["accept-ranges"], "bytes");
        assert_eq!(headers["content-type"], "image/png");
        assert!(body.is_empty());

        let (status, headers, body) =
            http(port, "GET", &raw, &[("range", "bytes=-8")], vec![]).await;
        assert_eq!(status, StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            headers["content-range"].to_str().unwrap(),
            format!("bytes {}-{}/{}", SIZE - 8, SIZE - 1, SIZE)
        );
        assert_eq!(headers["content-length"], "8");
        assert_eq!(&body[..], TAIL);

        let range = format!("bytes={}-", SIZE - 4);
        let (status, headers, body) =
            http(port, "GET", &raw, &[("range", range.as_str())], vec![]).await;
        assert_eq!(status, StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            headers["content-range"].to_str().unwrap(),
            format!("bytes {}-{}/{}", SIZE - 4, SIZE - 1, SIZE)
        );
        assert_eq!(&body[..], b"MARK");

        let range = format!("bytes={SIZE}-");
        let (status, headers, body) =
            http(port, "GET", &raw, &[("range", range.as_str())], vec![]).await;
        assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            headers["content-range"].to_str().unwrap(),
            format!("bytes */{SIZE}")
        );
        assert!(body.is_empty());

        for method in ["GET", "HEAD"] {
            for target in ["/api/raw", "/api/raw?s=wrong"] {
                let (status, _, _) =
                    http(port, method, target, &[("x-wedit-key", key)], vec![]).await;
                assert_eq!(status, StatusCode::FORBIDDEN, "{method} {target}");
            }
        }

        let download = format!("{raw}&download=1");
        let (status, headers, body) =
            http(port, "GET", &download, &[("range", "bytes=0-7")], vec![]).await;
        assert_eq!(status, StatusCode::PARTIAL_CONTENT);
        assert_eq!(&body[..], PNG);
        let disposition = headers["content-disposition"].to_str().unwrap();
        assert!(disposition.contains("attachment"), "{disposition}");
        assert!(disposition.contains("shot.png"), "{disposition}");

        let put_headers = [("x-wedit-key", key), ("content-type", "application/json")];
        let payloads = [
            serde_json::json!({"base_version": version, "content": "replacement"}),
            serde_json::json!({
                "base_version": version,
                "patch": {"start": 0, "delete": 0, "insert": "x"},
                "target_hash": "0".repeat(64),
            }),
        ];
        for payload in payloads {
            let (status, _, _) = http(
                port,
                "PUT",
                "/api/file",
                &put_headers,
                payload.to_string().into_bytes(),
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN);
        }

        let (status, _, _) = http(
            port,
            "POST",
            "/api/upload?filename=evil.png",
            &[("x-wedit-key", key), ("content-type", "image/png")],
            b"evil".to_vec(),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);

        let meta = std::fs::metadata(&path).unwrap();
        assert_eq!(meta.len(), SIZE);
        assert_eq!(meta.modified().unwrap(), before_mtime);
        assert_eq!(read_at(&path, 0, PNG.len()), PNG);
        assert_eq!(read_at(&path, SIZE - TAIL.len() as u64, TAIL.len()), TAIL);
        assert_eq!(
            std::fs::read_dir(dir.path()).unwrap().count(),
            before_entries
        );
        child.kill().await.unwrap();
    })
    .await
    .expect("binary integration test timed out");
}
