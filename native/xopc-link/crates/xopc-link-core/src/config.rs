use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use anyhow::{Context, Result};
use iroh::{
    Endpoint, RelayMap, RelayMode, RelayUrl, SecretKey,
    address_lookup::pkarr::{PkarrPublisher, PkarrResolver},
    dns::{DnsResolver, NameserverConfig},
    endpoint::{IdleTimeout, QuicTransportConfig, presets},
};
use rand::RngCore;
use url::Url;

#[cfg(target_env = "ohos")]
mod harmony_dns;

/// QUIC keep-alive interval tuned to keep 4G/5G carrier NAT mappings alive.
pub const QUIC_KEEP_ALIVE_INTERVAL: Duration = Duration::from_secs(15);
/// QUIC max idle timeout preventing premature idle drops while avoiding zombie connections.
pub const QUIC_MAX_IDLE_TIMEOUT: Duration = Duration::from_secs(90);

/// Endpoint configuration shared by desktop daemon, mobile SDK, and benchmarks.
#[derive(Debug, Clone)]
pub struct LinkEndpointConfig {
    pub secret_key: SecretKey,
    /// Custom relay URLs (e.g. `https://relay.xopc.ai/`). When empty and `disable_relays` is false,
    /// falls back to Iroh's default relay map.
    pub relay_urls: Vec<RelayUrl>,
    /// Optional primary custom Pkarr discovery URL (e.g. `https://discovery.xopc.ai/pkarr`).
    /// Kept for backward compatibility; merged with `pkarr_relay_urls` without duplicates.
    pub pkarr_relay_url: Option<Url>,
    /// Additional custom Pkarr discovery URLs (e.g. primary + fallback discovery relays).
    pub pkarr_relay_urls: Vec<Url>,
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
            pkarr_relay_urls: Vec::new(),
            disable_relays: true,
            alpns,
        }
    }

    /// Returns the deduplicated Pkarr discovery URLs in priority order,
    /// combining the legacy `pkarr_relay_url` field with `pkarr_relay_urls`.
    pub fn effective_pkarr_relay_urls(&self) -> Vec<Url> {
        let mut urls = Vec::with_capacity(
            self.pkarr_relay_urls.len() + usize::from(self.pkarr_relay_url.is_some()),
        );
        for url in self
            .pkarr_relay_url
            .iter()
            .chain(self.pkarr_relay_urls.iter())
        {
            if !urls.contains(url) {
                urls.push(url.clone());
            }
        }
        urls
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

/// Builds the tuned QUIC transport configuration for xopc-link endpoints.
pub fn build_quic_transport_config() -> Result<QuicTransportConfig> {
    let max_idle_timeout: IdleTimeout = QUIC_MAX_IDLE_TIMEOUT
        .try_into()
        .context("invalid QUIC max_idle_timeout")?;
    Ok(QuicTransportConfig::builder()
        .keep_alive_interval(QUIC_KEEP_ALIVE_INTERVAL)
        .max_idle_timeout(Some(max_idle_timeout))
        .build())
}

/// Builds and binds an Iroh 1.6 `Endpoint` configured for xopc-link.
pub async fn build_iroh_endpoint(cfg: &LinkEndpointConfig) -> Result<Endpoint> {
    let dns_resolver = build_resilient_dns_resolver();
    #[cfg(target_env = "ohos")]
    let dns_resolver = DnsResolver::custom(harmony_dns::HarmonyDns::new(dns_resolver));
    let transport_config = build_quic_transport_config()?;
    let mut builder = Endpoint::builder(presets::Minimal)
        .secret_key(cfg.secret_key.clone())
        .alpns(cfg.alpns.clone())
        .dns_resolver(dns_resolver.clone())
        .transport_config(transport_config);

    if cfg.disable_relays {
        builder = builder.relay_mode(RelayMode::Disabled);
    } else if !cfg.relay_urls.is_empty() {
        let relay_map = RelayMap::from_iter(cfg.relay_urls.iter().cloned());
        builder = builder.relay_mode(RelayMode::Custom(relay_map));
    } else {
        builder = builder.relay_mode(RelayMode::Default);
    }

    for pkarr_url in cfg.effective_pkarr_relay_urls() {
        builder = builder
            .address_lookup(
                PkarrPublisher::builder(pkarr_url.clone()).dns_resolver(dns_resolver.clone()),
            )
            .address_lookup(
                PkarrResolver::builder(pkarr_url).dns_resolver(dns_resolver.clone()),
            );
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

    #[test]
    fn quic_transport_config_builds_with_tuned_timeouts() {
        assert_eq!(QUIC_KEEP_ALIVE_INTERVAL, Duration::from_secs(15));
        assert_eq!(QUIC_MAX_IDLE_TIMEOUT, Duration::from_secs(90));
        let _cfg = build_quic_transport_config().expect("QUIC transport config should build");
    }

    #[test]
    fn effective_pkarr_relay_urls_merges_and_deduplicates() {
        let primary = Url::parse("https://discovery-primary.example/pkarr").unwrap();
        let backup = Url::parse("https://discovery-backup.example/pkarr").unwrap();

        let mut cfg = LinkEndpointConfig::random_local_only(vec![]);
        assert!(cfg.effective_pkarr_relay_urls().is_empty());

        cfg.pkarr_relay_url = Some(primary.clone());
        assert_eq!(cfg.effective_pkarr_relay_urls(), vec![primary.clone()]);

        cfg.pkarr_relay_urls = vec![primary.clone(), backup.clone(), backup.clone()];
        assert_eq!(
            cfg.effective_pkarr_relay_urls(),
            vec![primary.clone(), backup.clone()]
        );

        cfg.pkarr_relay_url = None;
        cfg.pkarr_relay_urls = vec![backup.clone(), primary.clone()];
        assert_eq!(cfg.effective_pkarr_relay_urls(), vec![backup, primary]);
    }

    #[tokio::test]
    async fn build_iroh_endpoint_accepts_multiple_pkarr_urls() {
        let mut cfg = LinkEndpointConfig::random_local_only(vec![]);
        cfg.pkarr_relay_urls = vec![
            Url::parse("https://discovery-a.invalid/pkarr").unwrap(),
            Url::parse("https://discovery-b.invalid/pkarr").unwrap(),
        ];
        let endpoint = build_iroh_endpoint(&cfg)
            .await
            .expect("endpoint with multiple Pkarr URLs should bind");
        endpoint.close().await;
    }
}
