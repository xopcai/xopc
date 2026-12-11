package ai.xopc.mobile.gateway

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged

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

internal fun ConnectivityManager.defaultNetworkChanges(): Flow<Network?> = callbackFlow {
  val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) { trySend(network) }
    override fun onLost(network: Network) { trySend(null) }
  }
  registerDefaultNetworkCallback(callback)
  trySend(activeNetwork)
  awaitClose { unregisterNetworkCallback(callback) }
}.distinctUntilChanged()
