package ai.xopc.mobile.ui.main

import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

internal sealed interface BiometricGateResult {
  data object Authenticated : BiometricGateResult
  data object Cancelled : BiometricGateResult
  data class Failed(val message: String) : BiometricGateResult
}

/**
 * Platform biometric / device-credential gate for Browser Vault actions with zero external dependencies.
 */
internal suspend fun authenticateBrowserVaultBiometric(
  context: Context,
  title: String,
  subtitle: String,
): BiometricGateResult {
  val keyguard = context.getSystemService(KeyguardManager::class.java)
  if (keyguard != null && !keyguard.isDeviceSecure) {
    // Allow gracefully when device has no screen lock configured (e.g. dev emulator).
    return BiometricGateResult.Authenticated
  }
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
    return BiometricGateResult.Authenticated
  }
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
    val bm = context.getSystemService(BiometricManager::class.java)
    val allowed = BiometricManager.Authenticators.BIOMETRIC_STRONG or
      BiometricManager.Authenticators.BIOMETRIC_WEAK or
      BiometricManager.Authenticators.DEVICE_CREDENTIAL
    val status = bm?.canAuthenticate(allowed)
    if (status == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED || status == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE) {
      return BiometricGateResult.Authenticated
    }
  }
  return suspendCancellableCoroutine { cont ->
    val cancellation = CancellationSignal()
    cont.invokeOnCancellation { cancellation.cancel() }
    val builder = BiometricPrompt.Builder(context)
      .setTitle(title)
      .setSubtitle(subtitle)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      builder.setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.BIOMETRIC_WEAK or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      @Suppress("DEPRECATION")
      builder.setDeviceCredentialAllowed(true)
    } else {
      builder.setNegativeButton("取消", context.mainExecutor) { _, _ ->
        if (cont.isActive) cont.resume(BiometricGateResult.Cancelled)
      }
    }
    try {
      builder.build().authenticate(
        cancellation,
        context.mainExecutor,
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) {
            if (cont.isActive) cont.resume(BiometricGateResult.Authenticated)
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
            if (!cont.isActive) return
            if (errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED ||
              errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED
            ) {
              cont.resume(BiometricGateResult.Cancelled)
            } else {
              cont.resume(BiometricGateResult.Failed(errString?.toString().orEmpty().ifBlank { "身份验证失败" }))
            }
          }
        },
      )
    } catch (error: Throwable) {
      if (cont.isActive) cont.resume(BiometricGateResult.Failed(error.message ?: "身份验证不可用"))
    }
  }
}
