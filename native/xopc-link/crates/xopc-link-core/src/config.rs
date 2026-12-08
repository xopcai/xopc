use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{Context, Result};
use iroh::{
    Endpoint, RelayMap, RelayMode, RelayUrl, SecretKey,
    address_lookup::pkarr::{PkarrPublisher, PkarrResolver},
    dns::{DnsResolver, NameserverConfig},
    endpoint::presets,
};
use rand::RngCore;
use url::Url;

/// Endpoint configuration shared by desktop daemon, mobile SDK, and benchmarks.
#[derive(Debug, Clone)]
pub struct LinkEndpointConfig {
    pub secret_key: SecretKey,
    /// Custom relay URLs (e.g. `https://relay.xopc.ai/`). When empty and `disable_relays` is false,
    /// falls back to Iroh's default relay map.
    pub relay_urls: Vec<RelayUrl>,
    /// Optional custom Pkarr discovery URL (e.g. `https://discovery.xopc.ai/pkarr`).
    pub pkarr_relay_url: Option<Url>,
    /// Disables all relays (useful for deterministic localhost/LAN unit tests).
    pub disable_relays: bool,
    /// ALPN protocols advertised by this endpoint.
    pub alpns: Vec<Vec<u8>>,
}

impl LinkEndpointConfig {
    pub fn random_local_only(alpns: Vec<Vec<u8>>) -> Self {
        Self {
            secret_key: generate_secret_key(),
            relay_urls: Vec::new(),
            pkarr_relay_url: None,
            disable_relays: true,
            alpns,
        }
    }
}

pub fn generate_secret_key() -> SecretKey {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    SecretKey::from_bytes(&bytes)
}

fn parse_secret_key_bytes(raw: &[u8], path: &Path) -> Result<SecretKey> {
    let trimmed = raw.trim_ascii();
    let bytes: [u8; 32] = if raw.len() == 32 {
        raw.try_into().unwrap()
    } else {
        let decoded = hex::decode(trimmed)
            .with_context(|| format!("invalid secret key encoding in {}", path.display()))?;
        decoded
            .try_into()
            .map_err(|_| anyhow::anyhow!("secret key must be 32 bytes"))?
    };
    Ok(SecretKey::from_bytes(&bytes))
}

fn create_temp_key_path(path: &Path) -> PathBuf {
    let mut suffix = [0u8; 8];
    rand::rng().fill_bytes(&mut suffix);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("xopc-link.key");
    let tmp_name = format!(".{file_name}.tmp.{}", hex::encode(suffix));
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(tmp_name),
        _ => PathBuf::from(tmp_name),
    }
}

/// Loads a persisted 32-byte Ed25519 transport secret key or creates a new one atomically (`0600` on Unix).
pub fn load_or_create_secret_key(path: &Path) -> Result<SecretKey> {
    match fs::read(path) {
        Ok(raw) => return parse_secret_key_bytes(&raw, path),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => {
            return Err(err)
                .with_context(|| format!("failed to read secret key at {}", path.display()));
        }
    }

    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)
            .with_context(|| format!("failed to create key directory {}", parent.display()))?;
    }

    let key = generate_secret_key();
    let encoded = hex::encode(key.to_bytes());
    let tmp_path = create_temp_key_path(path);

    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }

    let write_res = (|| -> Result<()> {
        let mut file = options.open(&tmp_path).with_context(|| {
            format!("failed to create temporary secret key file {}", tmp_path.display())
        })?;
        file.write_all(encoded.as_bytes()).with_context(|| {
            format!("failed to write temporary secret key file {}", tmp_path.display())
        })?;
        file.sync_all().with_context(|| {
            format!("failed to sync temporary secret key file {}", tmp_path.display())
        })?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    // Atomically link into place without overwriting a key created concurrently by another process.
    match fs::hard_link(&tmp_path, path) {
        Ok(()) => {
            let _ = fs::remove_file(&tmp_path);
            Ok(key)
        }
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&tmp_path);
            let raw = fs::read(path)
                .with_context(|| format!("failed to read secret key at {}", path.display()))?;
            parse_secret_key_bytes(&raw, path)
        }
        Err(_) => {
            // Filesystems without hard-link support fall back to atomic rename of the 0600 temp file.
            if let Err(rename_err) = fs::rename(&tmp_path, path) {
                let _ = fs::remove_file(&tmp_path);
                return Err(rename_err).with_context(|| {
                    format!("failed to install secret key at {}", path.display())
                });
            }
            Ok(key)
        }
    }
}

/// Builds a dual-stack (IPv4 + IPv6) DoH-first DNS resolver that bypasses Fake-IP UDP/53 proxy
/// hijacking (e.g. Clash/Surge/Shadowrocket TUN mode) and works on IPv6-only mobile networks
/// (including App Store NAT64) as well as inside China and globally.
pub fn build_resilient_dns_resolver() -> DnsResolver {
    DnsResolver::builder()
        .add_nameserver_config(
            NameserverConfig::https(IpAddr::V4(Ipv4Addr::new(223, 5, 5, 5)))
                .with_tls_server_name("dns.alidns.com"),
        )
        .add_nameserver_config(
            NameserverConfig::https(IpAddr::V6(Ipv6Addr::new(0x2400, 0x3200, 0, 0, 0, 0, 0, 1)))
                .with_tls_server_name("dns.alidns.com"),
        )
        .add_nameserver_config(NameserverConfig::https(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))))
        .add_nameserver_config(NameserverConfig::https(IpAddr::V6(Ipv6Addr::new(
            0x2606, 0x4700, 0x4700, 0, 0, 0, 0, 0x1111,
        ))))
        .add_nameserver_config(NameserverConfig::https(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))))
        .add_nameserver_config(NameserverConfig::https(IpAddr::V6(Ipv6Addr::new(
            0x2001, 0x4860, 0x4860, 0, 0, 0, 0, 0x8888,
        ))))
        .build()
}

/// Builds and binds an Iroh 1.6 `Endpoint` configured for xopc-link.
pub async fn build_iroh_endpoint(cfg: &LinkEndpointConfig) -> Result<Endpoint> {
    let dns_resolver = build_resilient_dns_resolver();
    let mut builder = Endpoint::builder(presets::Minimal)
        .secret_key(cfg.secret_key.clone())
        .alpns(cfg.alpns.clone())
        .dns_resolver(dns_resolver.clone());

    if cfg.disable_relays {
        builder = builder.relay_mode(RelayMode::Disabled);
    } else if !cfg.relay_urls.is_empty() {
        let relay_map = RelayMap::from_iter(cfg.relay_urls.iter().cloned());
        builder = builder.relay_mode(RelayMode::Custom(relay_map));
    } else {
        builder = builder.relay_mode(RelayMode::Default);
    }

    if let Some(pkarr_url) = &cfg.pkarr_relay_url {
        builder = builder
            .address_lookup(
                PkarrPublisher::builder(pkarr_url.clone()).dns_resolver(dns_resolver.clone()),
            )
            .address_lookup(PkarrResolver::builder(pkarr_url.clone()).dns_resolver(dns_resolver));
    }

    let endpoint = builder.bind().await.context("failed to bind Iroh endpoint")?;
    Ok(endpoint)
}

pub fn shared_gatekeeper_arc() -> Arc<crate::gatekeeper::PeerGatekeeper> {
    Arc::new(crate::gatekeeper::PeerGatekeeper::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_or_create_secret_key_creates_0600_and_persists() {
        let mut suffix = [0u8; 8];
        rand::rng().fill_bytes(&mut suffix);
        let dir = std::env::temp_dir().join(format!("xopc-link-key-test-{}", hex::encode(suffix)));
        let key_path = dir.join("nested").join("transport.key");

        let created = load_or_create_secret_key(&key_path).expect("create key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&key_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "secret key file must be mode 0600");
        }

        let reloaded = load_or_create_secret_key(&key_path).expect("reload key");
        assert_eq!(created.to_bytes(), reloaded.to_bytes());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn resilient_dns_resolver_builds_cleanly() {
        let _resolver = build_resilient_dns_resolver();
    }
}
