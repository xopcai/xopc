use std::{
    fs,
    net::{IpAddr, Ipv4Addr},
    path::Path,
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

/// Loads a persisted 32-byte Ed25519 transport secret key or creates a new one (`0600` on Unix).
pub fn load_or_create_secret_key(path: &Path) -> Result<SecretKey> {
    if path.exists() {
        let raw = fs::read(path)
            .with_context(|| format!("failed to read secret key at {}", path.display()))?;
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
        return Ok(SecretKey::from_bytes(&bytes));
    }

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .with_context(|| format!("failed to create key directory {}", parent.display()))?;
    }
    let key = generate_secret_key();
    let encoded = hex::encode(key.to_bytes());
    fs::write(path, encoded.as_bytes())
        .with_context(|| format!("failed to write secret key to {}", path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .with_context(|| format!("failed to chmod 0600 on {}", path.display()))?;
    }

    Ok(key)
}

/// Builds a DoH-first DNS resolver that bypasses Fake-IP UDP/53 proxy hijacking
/// (e.g. Clash/Surge/Shadowrocket TUN mode) and works reliably both inside China and globally.
pub fn build_resilient_dns_resolver() -> DnsResolver {
    DnsResolver::builder()
        .add_nameserver_config(
            NameserverConfig::https(IpAddr::V4(Ipv4Addr::new(223, 5, 5, 5)))
                .with_tls_server_name("dns.alidns.com"),
        )
        .add_nameserver_config(NameserverConfig::https(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1))))
        .add_nameserver_config(NameserverConfig::https(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))))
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
