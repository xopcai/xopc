use std::{
    future::Future,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    pin::Pin,
    time::Duration,
};

use iroh::dns::{BoxIter, DNS_TIMEOUT, DnsError, DnsResolver, Resolver, TxtRecordData};

type Lookup<T> = Pin<Box<dyn Future<Output = Result<BoxIter<T>, DnsError>> + Send>>;

/// Leave headroom within iroh's `DNS_TIMEOUT` (3s) so DoH fallback can still complete
/// when HarmonyOS's active-network `getaddrinfo` hangs.
const SYSTEM_LOOKUP_TIMEOUT: Duration = Duration::from_millis(1200);

/// HarmonyOS resolves through the active network in getaddrinfo. A resolver
/// built only from fixed DoH hosts can miss that network's working DNS path.
#[derive(Debug)]
pub(super) struct HarmonyDns {
    fallback: DnsResolver,
}

impl HarmonyDns {
    pub(super) fn new(fallback: DnsResolver) -> Self {
        Self { fallback }
    }
}

async fn lookup_system_ips(host: &str) -> Option<Vec<IpAddr>> {
    let result = tokio::time::timeout(
        SYSTEM_LOOKUP_TIMEOUT,
        tokio::net::lookup_host((host, 0)),
    )
    .await;
    match result {
        Ok(Ok(addresses)) => {
            let ips: Vec<IpAddr> = addresses.map(|addr| addr.ip()).collect();
            if ips.is_empty() { None } else { Some(ips) }
        }
        Ok(Err(_)) | Err(_) => None,
    }
}

impl Resolver for HarmonyDns {
    fn lookup_ipv4(&self, host: String) -> Lookup<Ipv4Addr> {
        let fallback = self.fallback.clone();
        Box::pin(async move {
            let addresses: BoxIter<_> = match lookup_system_ips(&host).await {
                Some(ips) => Box::new(ips.into_iter().filter_map(ipv4)),
                None => Box::new(
                    fallback
                        .lookup_ipv4(host.clone(), DNS_TIMEOUT)
                        .await?
                        .filter_map(ipv4),
                ),
            };
            Ok(addresses)
        })
    }

    fn lookup_ipv6(&self, host: String) -> Lookup<Ipv6Addr> {
        let fallback = self.fallback.clone();
        Box::pin(async move {
            let addresses: BoxIter<_> = match lookup_system_ips(&host).await {
                Some(ips) => Box::new(ips.into_iter().filter_map(ipv6)),
                None => Box::new(
                    fallback
                        .lookup_ipv6(host.clone(), DNS_TIMEOUT)
                        .await?
                        .filter_map(ipv6),
                ),
            };
            Ok(addresses)
        })
    }

    fn lookup_txt(&self, host: String) -> Lookup<TxtRecordData> {
        let fallback = self.fallback.clone();
        Box::pin(async move {
            let records = fallback
                .lookup_txt(host, DNS_TIMEOUT)
                .await?
                .collect::<Vec<_>>();
            Ok(Box::new(records.into_iter()) as BoxIter<_>)
        })
    }

    fn clear_cache(&self) {
        self.fallback.clear_cache();
    }

    fn reset(&self) -> Box<dyn Resolver> {
        Box::new(Self::new(super::build_resilient_dns_resolver()))
    }
}

fn ipv4(address: IpAddr) -> Option<Ipv4Addr> {
    match address.to_canonical() {
        IpAddr::V4(address) => Some(address),
        IpAddr::V6(_) => None,
    }
}

fn ipv6(address: IpAddr) -> Option<Ipv6Addr> {
    match address.to_canonical() {
        IpAddr::V4(_) => None,
        IpAddr::V6(address) => Some(address),
    }
}
