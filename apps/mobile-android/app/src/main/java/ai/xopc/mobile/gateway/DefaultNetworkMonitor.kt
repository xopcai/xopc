package ai.xopc.mobile.gateway

import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

enum class NetworkEnvironment(val happyEyeballsStaggerMs: Long) {
  OFFLINE(1_500L),
  WIFI(1_500L),
  CELLULAR(700L),
  OTHER(1_500L),
}

internal fun ConnectivityManager.classifyNetworkEnvironment(network: Network?): NetworkEnvironment {
  if (network == null) return NetworkEnvironment.OFFLINE
  val caps = runCatching { getNetworkCapabilities(network) }.getOrNull() ?: return NetworkEnvironment.OTHER
  return when {
    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> NetworkEnvironment.WIFI
    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> NetworkEnvironment.CELLULAR
    else -> NetworkEnvironment.OTHER
  }
}

internal data class DefaultNetworkEvent(val network: Network?, val pathChanged: Boolean)

// The first properties and capabilities after onAvailable establish a baseline.
// Subsequent callbacks can change the usable path without replacing the Network.
internal class DefaultPathTracker<N : Any> {
  private var active: N? = null
  private var capabilities: Set<Int>? = null
  private var properties: Set<String>? = null

  fun available(network: N): Boolean {
    if (active == network) return false
    active = network
    capabilities = null
    properties = null
    return true
  }

  fun lost(network: N): Boolean {
    if (active != network) return false
    active = null
    return true
  }

  fun updateCapabilities(network: N, next: Set<Int>): Boolean {
    if (network != active) return false
    val previous = capabilities
    capabilities = next
    return previous != null && previous != next
  }

  fun updateProperties(network: N, next: Set<String>): Boolean {
    if (network != active) return false
    val previous = properties
    properties = next
    return previous != null && previous != next
  }
}

internal fun defaultPathCallback(onChange: (DefaultNetworkEvent) -> Unit) =
  object : ConnectivityManager.NetworkCallback() {
    private val tracker = DefaultPathTracker<Network>()

    override fun onAvailable(network: Network) {
      if (tracker.available(network)) onChange(DefaultNetworkEvent(network, false))
    }

    override fun onLost(network: Network) {
      if (tracker.lost(network)) onChange(DefaultNetworkEvent(null, false))
    }

    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
      val path = buildSet {
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) add(NetworkCapabilities.TRANSPORT_WIFI)
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) add(NetworkCapabilities.TRANSPORT_CELLULAR)
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) add(NetworkCapabilities.TRANSPORT_ETHERNET)
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) add(NetworkCapabilities.TRANSPORT_VPN)
        if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) add(-1)
      }
      if (tracker.updateCapabilities(network, path)) onChange(DefaultNetworkEvent(network, true))
    }

    override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
      val path = buildSet {
        add("interface=${properties.interfaceName}")
        properties.linkAddresses
          .filterNot { it.address.isLinkLocalAddress }
          .forEach { add("ip=${it.address.hostAddress}/${it.prefixLength}") }
        properties.routes.filter { it.isDefaultRoute }.forEach { add("gateway=${it.gateway?.hostAddress}") }
        properties.dnsServers.forEach { add("dns=${it.hostAddress}") }
      }
      if (tracker.updateProperties(network, path)) onChange(DefaultNetworkEvent(network, true))
    }
  }

internal fun ConnectivityManager.defaultNetworkChanges(): Flow<DefaultNetworkEvent> = callbackFlow {
  val callback = defaultPathCallback { trySend(it) }
  registerDefaultNetworkCallback(callback)
  trySend(DefaultNetworkEvent(activeNetwork, false))
  awaitClose { unregisterNetworkCallback(callback) }
}
