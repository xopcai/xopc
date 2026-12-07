use anyhow::{Result, bail};
use rand::RngCore;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::protocol::LOCAL_GUARD_HEADER;

const MAX_HTTP_HEADER_BYTES: usize = 64 * 1024;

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

/// Reads an HTTP/1.1 request head from `reader`, validates `X-Xopc-Link-Guard` in constant time,
/// strips that header, and returns the sanitized head plus any already-read body bytes.
pub async fn read_and_strip_local_guard<R: AsyncRead + Unpin>(
    reader: &mut R,
    expected: &LocalGuardToken,
) -> Result<Vec<u8>> {
    let raw = read_http_head(reader, MAX_HTTP_HEADER_BYTES).await?;
    let header_end = find_header_end(&raw)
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

    let mut authorized = false;
    for line in lines {
        if let Some((name, value)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case(LOCAL_GUARD_HEADER)
        {
            if expected.verify(value.trim()) {
                authorized = true;
            }
            // Always strip the local guard header before forwarding over QUIC.
            continue;
        }
        sanitized.extend_from_slice(line.as_bytes());
        sanitized.extend_from_slice(b"\r\n");
    }

    if !authorized {
        bail!("missing or invalid {LOCAL_GUARD_HEADER} header");
    }

    sanitized.extend_from_slice(b"\r\n");
    sanitized.extend_from_slice(&raw[header_end + 4..]);
    Ok(sanitized)
}

/// Reads the initial HTTP/1.1 head from a stream and returns `(request_line, raw_bytes_read)`.
pub async fn peek_http_request_head<R: AsyncRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<(String, Vec<u8>)> {
    let raw = read_http_head(reader, max_bytes).await?;
    let header_end = find_header_end(&raw)
        .ok_or_else(|| anyhow::anyhow!("malformed HTTP request before header terminator"))?;
    let first_line_end = raw[..header_end]
        .windows(2)
        .position(|w| w == b"\r\n")
        .unwrap_or(header_end);
    let request_line = std::str::from_utf8(&raw[..first_line_end])
        .map_err(|_| anyhow::anyhow!("non-UTF-8 HTTP request line"))?
        .to_string();
    Ok((request_line, raw))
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
        buf.extend_from_slice(&chunk[..n]);
        if find_header_end(&buf).is_some() {
            return Ok(buf);
        }
        if buf.len() > max_bytes {
            bail!("HTTP header exceeded {max_bytes} bytes");
        }
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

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
    async fn rejects_missing_or_wrong_guard() {
        let token = LocalGuardToken::generate();
        let wrong = "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Xopc-Link-Guard: deadbeef\r\n\r\n";
        let mut cursor = std::io::Cursor::new(wrong.as_bytes().to_vec());
        assert!(read_and_strip_local_guard(&mut cursor, &token).await.is_err());
    }
}
