use std::{
    io::{self, Read},
    path::Path,
};
use web_editor_cli::file_kind::{open_probed, FileKind};

// Bound a text-looking prefix before allocating for the rest of an unknown file.
pub const MAX_TEXT_BYTES: usize = 100 * 1024 * 1024;

#[derive(serde::Serialize)]
pub struct Snapshot {
    pub kind: FileKind,
    pub mime: &'static str,
    pub size: u64,
    pub mtime_ms: u64,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}

pub fn version(content: &str) -> String {
    use std::hash::{DefaultHasher, Hasher};
    let mut hash = DefaultHasher::new();
    hash.write(content.as_bytes());
    format!("{:016x}", hash.finish())
}

pub async fn snapshot(path: &Path) -> io::Result<Snapshot> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || read(&path)).await?
}

fn read(path: &Path) -> io::Result<Snapshot> {
    let Some((file, mut info)) = open_probed(path)? else {
        return Ok(Snapshot {
            kind: FileKind::Text,
            mime: "text/plain",
            size: 0,
            mtime_ms: 0,
            version: "missing".into(),
            content: Some(String::new()),
        });
    };

    let mut content = None;
    if info.kind == FileKind::Text && info.size <= MAX_TEXT_BYTES as u64 {
        let mut bytes = Vec::new();
        file.take(MAX_TEXT_BYTES as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() <= MAX_TEXT_BYTES {
            info.size = bytes.len() as u64;
            if !bytes.contains(&0) {
                content = String::from_utf8(bytes).ok();
            }
            if content.is_none() {
                info.kind = FileKind::Binary;
                info.mime = "application/octet-stream";
            }
        }
    }
    let version = match &content {
        Some(text) => version(text),
        None => format!("raw-{}-{}", info.size, info.mtime_ms),
    };
    Ok(Snapshot {
        kind: info.kind,
        mime: info.mime,
        size: info.size,
        mtime_ms: info.mtime_ms,
        version,
        content,
    })
}

// The target can become binary between a successful GET and a save.
pub fn text_for_save(path: &Path) -> io::Result<(String, String)> {
    let current = read(path)?;
    if current.version == "missing" {
        return Err(io::ErrorKind::NotFound.into());
    }
    current
        .content
        .map(|text| (text, current.version))
        .ok_or_else(|| io::ErrorKind::InvalidData.into())
}
