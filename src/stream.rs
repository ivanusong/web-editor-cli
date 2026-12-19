use axum::{
    body::Body,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use std::path::Path;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

pub fn can_embed(mime: &str) -> bool {
    mime == "application/pdf"
}

pub async fn serve_file(
    path: &Path,
    headers: &HeaderMap,
    mut out: HeaderMap,
    inline_original: bool,
) -> Response {
    let path = path.to_owned();
    let opened =
        tokio::task::spawn_blocking(move || web_editor_cli::file_kind::open_probed(&path)).await;
    let (file, info) = match opened {
        Ok(Ok(Some(opened))) => opened,
        Ok(Ok(None)) => return StatusCode::NOT_FOUND.into_response(),
        Ok(Err(err)) if err.kind() == std::io::ErrorKind::InvalidInput => {
            return StatusCode::NOT_FOUND.into_response()
        }
        err => {
            tracing::warn!(?err, "failed to open file for streaming");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    if inline_original && can_embed(info.mime) {
        // Browsers refuse to render PDFs inside a CSP sandbox.
        out.insert(
            header::CONTENT_SECURITY_POLICY,
            "frame-ancestors 'self'".parse().unwrap(),
        );
    }
    let mut file = tokio::fs::File::from_std(file);
    let size = info.size;
    out.entry(header::CONTENT_TYPE)
        .or_insert(info.mime.parse().unwrap());
    out.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    let (status, len) = if let Some(range) = headers.get(header::RANGE) {
        let Some((start, end)) = range.to_str().ok().and_then(|v| parse_byte_range(v, size)) else {
            return (
                StatusCode::RANGE_NOT_SATISFIABLE,
                [
                    (header::CONTENT_RANGE, format!("bytes */{size}")),
                    (header::ACCEPT_RANGES, "bytes".to_owned()),
                ],
            )
                .into_response();
        };
        if start != 0 {
            if let Err(err) = file.seek(std::io::SeekFrom::Start(start)).await {
                tracing::warn!(error = %err, "failed to seek file for streaming");
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
        }
        out.insert(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{size}").parse().unwrap(),
        );
        (StatusCode::PARTIAL_CONTENT, end - start + 1)
    } else {
        (StatusCode::OK, size)
    };
    out.insert(header::CONTENT_LENGTH, len.into());
    let stream = ReaderStream::with_capacity(file.take(len), 64 * 1024);
    (status, out, Body::from_stream(stream)).into_response()
}

fn parse_byte_range(header_val: &str, file_len: u64) -> Option<(u64, u64)> {
    if file_len == 0 {
        return None;
    }
    let (unit, ranges) = header_val.trim().split_once('=')?;
    if !unit.trim().eq_ignore_ascii_case("bytes") {
        return None;
    }
    let first = ranges.split(',').next()?.trim();
    let (start_str, end_str) = first.split_once('-')?;
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    if start_str.is_empty() {
        let suffix_len: u64 = end_str.parse().ok()?;
        if suffix_len == 0 {
            return None;
        }
        let start = file_len.saturating_sub(suffix_len);
        Some((start, file_len - 1))
    } else {
        let start: u64 = start_str.parse().ok()?;
        if start >= file_len {
            return None;
        }
        let end = if end_str.is_empty() {
            file_len - 1
        } else {
            end_str.parse::<u64>().ok()?.min(file_len - 1)
        };
        if end < start {
            return None;
        }
        Some((start, end))
    }
}

#[cfg(test)]
mod tests {
    use super::parse_byte_range;

    #[test]
    fn parses_single_suffix_and_open_ranges() {
        assert_eq!(parse_byte_range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(parse_byte_range("bytes=10-", 100), Some((10, 99)));
        assert_eq!(parse_byte_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_byte_range("bytes=-1000", 100), Some((0, 99)));
        assert_eq!(parse_byte_range("bytes=90-1000", 100), Some((90, 99)));
        assert_eq!(parse_byte_range(" bytes=0-0 ", 100), Some((0, 0)));
        assert_eq!(parse_byte_range("bytes=0-1, 3-4", 100), Some((0, 1)));
    }

    #[test]
    fn rejects_invalid_or_unsatisfiable_ranges() {
        assert_eq!(parse_byte_range("bytes=0-0", 0), None);
        assert_eq!(parse_byte_range("bytes=100-", 100), None);
        assert_eq!(parse_byte_range("bytes=10-9", 100), None);
        assert_eq!(parse_byte_range("bytes=-0", 100), None);
        assert_eq!(parse_byte_range("bytes=a-b", 100), None);
        assert_eq!(parse_byte_range("items=0-1", 100), None);
        assert_eq!(parse_byte_range("bytes=0-1-2", 100), None);
    }
}
