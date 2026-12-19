//! Bounded file probe. A text sample does not guarantee the rest of the file is UTF-8.
use std::{
    fs::{self, File},
    io::{self, Read, Seek},
    path::Path,
    time::UNIX_EPOCH,
};

const SAMPLE_BYTES: usize = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    Text,
    Binary,
}

#[derive(Debug, PartialEq, Eq)]
pub struct FileInfo {
    pub kind: FileKind,
    /// If true, validate the remaining bytes before treating the whole file as text.
    pub prefix_only: bool,
    pub mime: &'static str,
    pub size: u64,
    pub mtime_ms: u64,
}

/// Missing files return None so the caller can keep the existing new-text-file workflow.
pub async fn probe_file(path: &Path) -> io::Result<Option<FileInfo>> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || {
        open_probed(&path).map(|result| result.map(|(_, info)| info))
    })
    .await?
}

/// Keep the same open file for subsequent reads, even across an atomic rename.
pub fn open_probed(path: &Path) -> io::Result<Option<(File, FileInfo)>> {
    // Opening a FIFO for reading can block until a writer connects.
    match fs::metadata(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if !meta.is_file() => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "not a regular file",
            ));
        }
        Err(err) => return Err(err),
        _ => {}
    }
    let mut file = File::open(path)?;
    let meta = file.metadata()?;
    let mut sample = Vec::with_capacity(SAMPLE_BYTES);
    (&file).take(SAMPLE_BYTES as u64).read_to_end(&mut sample)?;
    file.rewind()?;
    let prefix_only = meta.len() > sample.len() as u64;
    let (kind, mime) = classify(path, &sample, prefix_only);
    let mtime_ms = meta
        .modified()?
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok(Some((
        file,
        FileInfo {
            kind,
            prefix_only,
            mime,
            size: meta.len(),
            mtime_ms,
        },
    )))
}

fn classify(path: &Path, sample: &[u8], has_more: bool) -> (FileKind, &'static str) {
    let hint = mime_guess::from_path(path).first_raw();
    let utf8 = match std::str::from_utf8(sample) {
        Ok(_) => true,
        // An incomplete code point is only expected at a sampling boundary, never at EOF.
        Err(err) => has_more && err.error_len().is_none(),
    };
    // Short signatures like "BM" also match ordinary source code. Only strong
    // ASCII headers override a sample that otherwise looks like UTF-8 text.
    let header = sample.starts_with(b"%PDF-")
        || sample.starts_with(b"GIF87a")
        || sample.starts_with(b"GIF89a");
    if utf8 && !sample.contains(&0) && !header {
        let mime = hint.filter(|mime| {
            mime.starts_with("text/")
                || mime.ends_with("+xml")
                || matches!(
                    *mime,
                    "application/json" | "application/xml" | "application/javascript"
                )
        });
        return (FileKind::Text, mime.unwrap_or("text/plain"));
    }

    let signature = infer::get(sample)
        .filter(|ty| ty.matcher_type() != infer::MatcherType::Text)
        .map(|ty| ty.mime_type());
    let media = hint.filter(|mime| {
        mime.starts_with("image/")
            || mime.starts_with("video/")
            || mime.starts_with("audio/")
            || mime.starts_with("font/")
            || matches!(
                *mime,
                "application/pdf" | "application/font-woff" | "application/font-sfnt"
            )
    });
    (
        FileKind::Binary,
        signature.or(media).unwrap_or("application/octet-stream"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn valid_text_wins_over_misleading_names_and_short_signatures() {
        for (name, content, mime) in [
            ("README", "中文 🦀", "text/plain"),
            ("empty.png", "", "text/plain"),
            ("notes.png", "BM is a two-letter prefix", "text/plain"),
            ("data.json", "{\"key\":true}", "application/json"),
            ("icon.svg", "<svg/>", "image/svg+xml"),
            ("demo.ts", "const a = 1", "text/plain"),
        ] {
            assert_eq!(
                classify(Path::new(name), content.as_bytes(), false),
                (FileKind::Text, mime),
                "{name}"
            );
        }
    }

    #[test]
    fn signatures_override_extensions() {
        for (name, bytes, mime) in [
            ("image.txt", b"\x89PNG\r\n\x1a\n".as_slice(), "image/png"),
            ("animation", b"GIF89a", "image/gif"),
            ("photo.png", b"\xff\xd8\xff\xe0", "image/jpeg"),
            ("video", b"\0\0\0\x18ftypisom", "video/mp4"),
            ("sound", b"ID3\x04\0\0", "audio/mpeg"),
            ("notes.md", b"%PDF-1.7\n%%EOF", "application/pdf"),
            ("unknown.txt", b"a\0b", "application/octet-stream"),
            ("no-extension", b"\xff", "application/octet-stream"),
            ("font.woff", b"wOFFOTTO\0", "application/font-woff"),
            ("font.woff2", b"wOF2OTTO\0", "font/woff2"),
            ("font.ttf", b"\0\x01\0\0\0", "application/font-sfnt"),
            ("font.otf", b"OTTO\0", "application/font-sfnt"),
            ("clip.MP4", b"a\0b", "video/mp4"),
        ] {
            assert_eq!(
                classify(Path::new(name), bytes, false),
                (FileKind::Binary, mime),
                "{name}"
            );
        }
    }

    #[tokio::test]
    async fn missing_empty_and_non_regular_files_are_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.md");
        assert!(probe_file(&path).await.unwrap().is_none());
        assert!(!path.exists());
        assert_eq!(
            probe_file(dir.path()).await.unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        fs::write(&path, []).unwrap();
        let info = probe_file(&path).await.unwrap().unwrap();
        assert_eq!(info.kind, FileKind::Text);
        assert_eq!(info.size, 0);
        assert!(!info.prefix_only);
        assert_eq!(
            info.mtime_ms,
            fs::metadata(path)
                .unwrap()
                .modified()
                .unwrap()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64
        );
    }

    #[tokio::test]
    async fn utf8_split_at_sample_boundary_but_not_at_eof() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut bytes = vec![b'a'; SAMPLE_BYTES - 1];
        bytes.extend_from_slice("中".as_bytes());
        fs::write(file.path(), &bytes).unwrap();
        assert_eq!(
            probe_file(file.path()).await.unwrap().unwrap().kind,
            FileKind::Text
        );
        file.as_file().set_len(SAMPLE_BYTES as u64).unwrap();
        assert_eq!(
            probe_file(file.path()).await.unwrap().unwrap().kind,
            FileKind::Binary
        );
        assert_eq!(classify(file.path(), b"bad\xff", true).0, FileKind::Binary);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn large_sparse_file_reads_only_the_prefix() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let size = 10_u64 << 30;
        fs::write(file.path(), vec![b'x'; SAMPLE_BYTES]).unwrap();
        file.as_file().set_len(size).unwrap();
        let info = probe_file(file.path()).await.unwrap().unwrap();
        assert_eq!(info.size, size);
        assert!(info.prefix_only);
        // The zero-filled hole immediately following the sample must not be read.
        assert_eq!(info.kind, FileKind::Text);
    }
}
