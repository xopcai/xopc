use std::time::Duration;

use anyhow::{Result, bail};
use hyper::{HeaderMap, header::HeaderName};
use rand::RngCore;
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    time::timeout,
};

use crate::protocol::LOCAL_GUARD_HEADER;

const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;
const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(15);

/// Per-process 256-bit random token guarding local loopback proxy ports on mobile/desktop.
#[derive(Clone)]
pub struct LocalGuardToken(String);

impl std::fmt::Debug for LocalGuardToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("LocalGuardToken([redacted])")
    }
}

impl LocalGuardToken {
    pub fn generate() -> Self {
        let mut bytes = [0u8; 32];
        rand::rng().fill_bytes(&mut bytes);
        Self(hex::encode(bytes))
    }

    pub fn from_raw(value: String) -> Self {
        Self(value)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn verify(&self, candidate: &str) -> bool {
        let expected = self.0.as_bytes();
        let actual = candidate.as_bytes();
        expected.len() == actual.len() && bool::from(expected.ct_eq(actual))
    }
}

/// Validates `X-Xopc-Link-Guard` on a parsed HTTP `HeaderMap` in constant time and strips it.
/// Rejects missing, invalid, non-UTF8, or duplicate `X-Xopc-Link-Guard` headers.
pub fn verify_and_strip_local_guard(
    headers: &mut HeaderMap,
    expected: &LocalGuardToken,
) -> Result<()> {
    let header_name = HeaderName::from_static(LOCAL_GUARD_HEADER);
    let mut count = 0usize;
    let mut authorized = false;

    for value in headers.get_all(&header_name) {
        count += 1;
        if count == 1
            && let Ok(text) = value.to_str()
            && expected.verify(text.trim())
        {
            authorized = true;
        }
    }

    // Always strip the local guard header before returning (even on error) so it never leaks.
    headers.remove(&header_name);

    if count == 0 {
        bail!("missing {LOCAL_GUARD_HEADER} header");
    }
    if count > 1 {
        bail!("duplicate {LOCAL_GUARD_HEADER} header");
    }
    if !authorized {
        bail!("invalid {LOCAL_GUARD_HEADER} header");
    }
    Ok(())
}

/// Reads an HTTP/1.1 request head from `reader`, validates `X-Xopc-Link-Guard` in constant time,
/// rejects duplicate guard headers, strips that header, and returns the sanitized head plus any
/// already-read body bytes.
pub async fn read_and_strip_local_guard<R: AsyncRead + Unpin>(
    reader: &mut R,
    expected: &LocalGuardToken,
) -> Result<Vec<u8>> {
    let raw = timeout(
        HEADER_READ_TIMEOUT,
        read_http_head(reader, MAX_HTTP_HEADER_BYTES),
    )
    .await
    .map_err(|_| anyhow::anyhow!("timed out reading HTTP request head"))??;
    let header_end = find_header_end(&raw, 0)
        .ok_or_else(|| anyhow::anyhow!("malformed HTTP request before header terminator"))?;

    let head_str = std::str::from_utf8(&raw[..header_end])
        .map_err(|_| anyhow::anyhow!("HTTP request head is not valid UTF-8"))?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| anyhow::anyhow!("empty HTTP request"))?;

    let mut sanitized = Vec::with_capacity(raw.len());
    sanitized.extend_from_slice(request_line.as_bytes());
    sanitized.extend_from_slice(b"\r\n");

    let mut guard_count = 0usize;
    let mut authorized = false;
    for line in lines {
        if let Some((name, value)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case(LOCAL_GUARD_HEADER)
        {
            guard_count += 1;
            if guard_count == 1 && expected.verify(value.trim()) {
                authorized = true;
            }
            // Always strip the local guard header before forwarding over QUIC.
            continue;
        }
        sanitized.extend_from_slice(line.as_bytes());
        sanitized.extend_from_slice(b"\r\n");
    }

    if guard_count == 0 {
        bail!("missing {LOCAL_GUARD_HEADER} header");
    }
    if guard_count > 1 {
        bail!("duplicate {LOCAL_GUARD_HEADER} header");
    }
    if !authorized {
        bail!("invalid {LOCAL_GUARD_HEADER} header");
    }

    sanitized.extend_from_slice(b"\r\n");
    sanitized.extend_from_slice(&raw[header_end + 4..]);
    Ok(sanitized)
}

async fn read_http_head<R: AsyncRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Vec<u8>> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        let n = reader.read(&mut chunk).await?;
        if n == 0 {
            bail!("EOF before completing HTTP header");
        }
        let scan_start = buf.len().saturating_sub(3);
        buf.extend_from_slice(&chunk[..n]);
        if find_header_end(&buf, scan_start).is_some() {
            return Ok(buf);
        }
        if buf.len() > max_bytes {
            bail!("HTTP header exceeded {max_bytes} bytes");
        }
    }
}

fn find_header_end(buf: &[u8], start: usize) -> Option<usize> {
    if buf.len() < 4 || start >= buf.len() {
        return None;
    }
    buf[start..]
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| start + pos)
}

#[cfg(test)]
mod tests {
    use hyper::header::HeaderValue;

    use super::*;

    #[test]
    fn header_map_guard_validates_strips_and_rejects_duplicates() {
        let token = LocalGuardToken::generate();
        let header_name = HeaderName::from_static(LOCAL_GUARD_HEADER);

        let mut valid = HeaderMap::new();
        valid.insert(header_name.clone(), HeaderValue::from_str(token.as_str()).unwrap());
        valid.insert("x-other", HeaderValue::from_static("keep"));
        verify_and_strip_local_guard(&mut valid, &token).expect("valid guard should pass");
        assert!(!valid.contains_key(&header_name));
        assert_eq!(valid.get("x-other").unwrap(), "keep");

        let mut missing = HeaderMap::new();
        assert!(verify_and_strip_local_guard(&mut missing, &token).is_err());

        let mut wrong = HeaderMap::new();
        wrong.insert(header_name.clone(), HeaderValue::from_static("deadbeef"));
        assert!(verify_and_strip_local_guard(&mut wrong, &token).is_err());
        assert!(!wrong.contains_key(&header_name));

        let mut duplicate = HeaderMap::new();
        duplicate.append(header_name.clone(), HeaderValue::from_str(token.as_str()).unwrap());
        duplicate.append(header_name.clone(), HeaderValue::from_str(token.as_str()).unwrap());
        assert!(verify_and_strip_local_guard(&mut duplicate, &token).is_err());
        assert!(!duplicate.contains_key(&header_name));

        let mut mixed_duplicate = HeaderMap::new();
        mixed_duplicate.append(header_name.clone(), HeaderValue::from_str(token.as_str()).unwrap());
        mixed_duplicate.append(header_name.clone(), HeaderValue::from_static("wrong"));
        assert!(verify_and_strip_local_guard(&mut mixed_duplicate, &token).is_err());
        assert!(!mixed_duplicate.contains_key(&header_name));
    }

    #[tokio::test]
    async fn strips_valid_guard_and_preserves_body() {
        let token = LocalGuardToken::generate();
        let req = format!(
            "POST /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {}\r\nContent-Length: 4\r\n\r\nping",
            token.as_str()
        );
        let mut cursor = std::io::Cursor::new(req.into_bytes());
        let out = read_and_strip_local_guard(&mut cursor, &token)
            .await
            .expect("should pass");
        let text = String::from_utf8(out).unwrap();
        assert!(!text.to_lowercase().contains(LOCAL_GUARD_HEADER));
        assert!(text.ends_with("\r\n\r\nping"));
        assert!(text.starts_with("POST /api/health HTTP/1.1\r\n"));
    }

    #[tokio::test]
    async fn rejects_missing_wrong_or_duplicate_guard() {
        let token = LocalGuardToken::generate();
        let wrong = "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: deadbeef\r\n\r\n";
        let mut cursor = std::io::Cursor::new(wrong.as_bytes().to_vec());
        assert!(read_and_strip_local_guard(&mut cursor, &token).await.is_err());

        let dup = format!(
            "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: {}\r\nX-Xopc-Link-Guard: {}\r\n\r\n",
            token.as_str(),
            token.as_str()
        );
        let mut cursor = std::io::Cursor::new(dup.into_bytes());
        assert!(read_and_strip_local_guard(&mut cursor, &token).await.is_err());
    }
}
