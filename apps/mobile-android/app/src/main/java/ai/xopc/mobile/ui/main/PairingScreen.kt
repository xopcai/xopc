package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CloudSocialAuthInbox
import ai.xopc.mobile.theme.themedCorners
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal enum class PairingStartMode {
  Welcome,
  CloudSignIn,
  SelfHosted,
  PasteLink,
}

private enum class PairingStep {
  Welcome,
  CloudSignIn,
  SelfHosted,
  PasteLink,
  Help,
}

@Composable
internal fun PairingScreen(
  title: String,
  connection: ConnectionUiState,
  onPair: (String) -> Unit,
  onCancelPairing: () -> Unit,
  onScanPairing: () -> Unit,
  scanning: Boolean,
  scanError: Boolean,
  insets: PaddingValues,
  onBack: (() -> Unit)? = null,
  onSettings: (() -> Unit)? = null,
  startMode: PairingStartMode = if (onBack == null) PairingStartMode.Welcome else PairingStartMode.SelfHosted,
  hasCloudAccount: Boolean = false,
  onCloudSignedIn: (() -> Unit)? = onBack,
) {
  val cloudActions = LocalCloudAuthActions.current
  val initialStep = remember(startMode, cloudActions.enabled) {
    when (startMode) {
      PairingStartMode.Welcome -> if (cloudActions.enabled) PairingStep.Welcome else PairingStep.SelfHosted
      PairingStartMode.CloudSignIn -> PairingStep.CloudSignIn
      PairingStartMode.SelfHosted -> PairingStep.SelfHosted
      PairingStartMode.PasteLink -> PairingStep.PasteLink
    }
  }
  var step by rememberSaveable(startMode, cloudActions.enabled) { mutableStateOf(initialStep) }
  var invitation by remember { mutableStateOf("") }
  var cloudEmail by rememberSaveable { mutableStateOf("") }
  var cloudOtp by remember { mutableStateOf("") }
  var cloudOtpSent by rememberSaveable { mutableStateOf(false) }
  var cloudBusyAction by remember { mutableStateOf<String?>(null) }
  var lastSocialLaunchAtMs by remember { mutableStateOf(0L) }
  var cloudResendSeconds by remember { mutableIntStateOf(0) }
  var cloudError by remember { mutableStateOf<String?>(null) }
  var pendingSocialProvider by rememberSaveable { mutableStateOf<String?>(null) }
  var discoveredProviders by remember { mutableStateOf<List<String>>(listOf("google", "github")) }
  var discoveredAccessMode by remember { mutableStateOf<String?>(null) }
  var dismissedError by remember { mutableStateOf<String?>(null) }

  val context = LocalContext.current
  val uriHandler = LocalUriHandler.current
  val scope = rememberCoroutineScope()
  val cloudBusy = cloudBusyAction != null
  val busy = connection.pairing || connection.restoring || scanning || cloudBusy
  val socialUnavailableText = stringResource(R.string.cloud_auth_social_unavailable)
  val currentCloudActions by rememberUpdatedState(cloudActions)
  val currentOnCloudSignedIn by rememberUpdatedState(onCloudSignedIn)
  val currentSocialUnavailableText by rememberUpdatedState(socialUnavailableText)

  LaunchedEffect(cloudResendSeconds) {
    if (cloudResendSeconds > 0) {
      delay(1_000L)
      cloudResendSeconds = (cloudResendSeconds - 1).coerceAtLeast(0)
    }
  }

  LaunchedEffect(step) {
    if (step == PairingStep.CloudSignIn && cloudActions.enabled) {
      val fetched = cloudActions.fetchAuthProviders()
      if (fetched != null) {
        discoveredAccessMode = fetched.accessMode
        if (fetched.providers.isNotEmpty()) {
          val supported = fetched.providers.filter { it == "google" || it == "github" }
          if (supported.isNotEmpty()) discoveredProviders = supported
        }
      }
    }
  }

  LaunchedEffect(Unit) {
    CloudSocialAuthInbox.callbackUri.collect { uri ->
      if (uri.isNullOrBlank()) return@collect
      val consumed = CloudSocialAuthInbox.consume() ?: return@collect
      val provider = pendingSocialProvider
      pendingSocialProvider = null
      cloudBusyAction = "social:${provider ?: "oauth"}"
      cloudError = null
      val res = try {
        currentCloudActions.completeSocialSignIn(provider, consumed)
      } finally {
        cloudBusyAction = null
      }
      res.onSuccess {
        currentOnCloudSignedIn?.invoke()
      }.onFailure { err ->
        if (err !is CancellationException) {
          cloudError = err.message ?: currentSocialUnavailableText
        }
      }
    }
  }

  val navigateBack: () -> Unit = {
    if (!busy) {
      pendingSocialProvider = null
      when (step) {
        PairingStep.PasteLink, PairingStep.Help -> {
          if (initialStep == PairingStep.PasteLink) {
            onBack?.invoke()
          } else {
            step = PairingStep.SelfHosted
            dismissedError = connection.error
          }
        }
        PairingStep.CloudSignIn -> {
          if (cloudOtpSent) {
            cloudOtpSent = false
            cloudOtp = ""
            cloudResendSeconds = 0
            cloudError = null
          } else if (initialStep == PairingStep.Welcome) {
            step = PairingStep.Welcome
            cloudError = null
          } else {
            onBack?.invoke()
          }
        }
        PairingStep.SelfHosted -> {
          if (initialStep == PairingStep.Welcome) {
            step = PairingStep.Welcome
            dismissedError = connection.error
          } else {
            onBack?.invoke()
          }
        }
        PairingStep.Welcome -> onBack?.invoke()
      }
    }
  }

  val canHandleBack = step != PairingStep.Welcome || onBack != null
  BackHandler(enabled = canHandleBack && !busy, onBack = navigateBack)

  val isWelcomeRoot = step == PairingStep.Welcome && onBack == null && !connection.pairing && !connection.restoring
  val isTopLevelSelfHosted = step == PairingStep.SelfHosted && initialStep == PairingStep.SelfHosted && onBack == null && !connection.pairing && !connection.restoring
  XopcFloatingHeaderScaffold(
    modifier = Modifier
      .fillMaxSize()
      .background(MaterialTheme.colorScheme.background)
      .padding(insets),
    header = {
      if (isWelcomeRoot || isTopLevelSelfHosted) {
        val scheme = MaterialTheme.colorScheme
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp)
            .heightIn(min = XopcDesignTokens.ButtonHeightMd),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Surface(
            shape = CircleShape,
            color = floatingPillSurfaceColor(scheme),
            modifier = Modifier.heightIn(min = XopcDesignTokens.ButtonHeightMd),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Image(
                painterResource(R.drawable.brand_mark),
                contentDescription = "xopc",
                modifier = Modifier.size(24.dp),
              )
              Text(
                "xopc",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurface,
              )
            }
          }
          Spacer(modifier = Modifier.weight(1f))
          if (onSettings != null) {
            XopcHeaderIconButton(
              onClick = onSettings,
              enabled = !busy,
              modifier = Modifier.testTag("pairing-settings"),
            ) {
              Icon(
                painterResource(R.drawable.action_settings),
                contentDescription = stringResource(R.string.settings_title),
                tint = scheme.onSurface,
              )
            }
          }
        }
      } else {
        val headerTitle = when {
          connection.pairing || connection.restoring -> ""
          step == PairingStep.CloudSignIn -> "XOPC Cloud"
          step == PairingStep.SelfHosted -> stringResource(R.string.connections_section_self_hosted)
          step == PairingStep.PasteLink -> stringResource(R.string.pairing_manual_title)
          step == PairingStep.Help -> stringResource(R.string.pairing_help_title)
          else -> title
        }
        XopcPageHeader(
          backTag = "pairing-back",
          onBack = navigateBack,
          backEnabled = !busy,
          title = headerTitle,
        )
      }
    },
  ) {
    // Body
    when {
      connection.pairing || connection.restoring -> {
        PairingInProgressContent(
          connection = connection,
          onCancelPairing = onCancelPairing,
        )
      }
      step == PairingStep.Welcome -> {
        WelcomeSplitContent(
          cloudEnabled = cloudActions.enabled,
          onStartCloud = {
            cloudError = null
            cloudOtpSent = false
            step = PairingStep.CloudSignIn
          },
          onStartSelfHosted = {
            dismissedError = connection.error
            step = PairingStep.SelfHosted
          },
        )
      }
      step == PairingStep.CloudSignIn -> {
        CloudSignInContent(
          email = cloudEmail,
          otp = cloudOtp,
          otpSent = cloudOtpSent,
          busyAction = cloudBusyAction,
          resendSeconds = cloudResendSeconds,
          error = cloudError,
          providers = discoveredProviders,
          accessMode = discoveredAccessMode,
          onEmailChange = { cloudEmail = it; cloudError = null },
          onOtpChange = { cloudOtp = it.filter(Char::isDigit).take(6); cloudError = null },
          onChangeEmail = {
            cloudOtpSent = false
            cloudOtp = ""
            cloudResendSeconds = 0
            cloudError = null
          },
          onSocialClick = { provider ->
            val nowMs = System.currentTimeMillis()
            if (cloudBusyAction != null || nowMs - lastSocialLaunchAtMs < 1_500L) return@CloudSignInContent
            lastSocialLaunchAtMs = nowMs
            cloudBusyAction = "social:$provider"
            cloudError = null
            scope.launch {
              val res = cloudActions.startSocialSignIn(provider)
              cloudBusyAction = null
              res.onSuccess { authUrl ->
                pendingSocialProvider = provider
                val opened = runCatching {
                  val customTabsIntent = android.content.Intent(
                    android.content.Intent.ACTION_VIEW,
                    android.net.Uri.parse(authUrl),
                  ).apply {
                    putExtras(
                      android.os.Bundle().apply {
                        putBinder("android.support.customtabs.extra.SESSION", null)
                      },
                    )
                    putExtra("android.support.customtabs.extra.SHARE_MENU_ITEM", false)
                    addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                  }
                  context.startActivity(customTabsIntent)
                }.isSuccess
                if (!opened) {
                  runCatching { uriHandler.openUri(authUrl) }
                    .onFailure {
                      pendingSocialProvider = null
                      cloudError = socialUnavailableText
                    }
                }
              }.onFailure { err ->
                cloudError = if (err.message == "SOCIAL_UNAVAILABLE") socialUnavailableText else (err.message ?: socialUnavailableText)
              }
            }
          },
          onSendOtp = {
            pendingSocialProvider = null
            cloudBusyAction = "sendOtp"
            cloudError = null
            scope.launch {
              val res = cloudActions.sendOtp(cloudEmail.trim())
              cloudBusyAction = null
              res.onSuccess {
                cloudOtpSent = true
                cloudResendSeconds = 60
              }.onFailure { cloudError = it.message ?: "SEND_OTP_FAILED" }
            }
          },
          onVerifyOtp = {
            pendingSocialProvider = null
            cloudBusyAction = "verifyOtp"
            cloudError = null
            scope.launch {
              val res = cloudActions.signInWithOtp(cloudEmail.trim(), cloudOtp.trim())
              cloudBusyAction = null
              res.onSuccess {
                cloudOtpSent = false
                cloudOtp = ""
                cloudResendSeconds = 0
                onCloudSignedIn?.invoke()
              }.onFailure { cloudError = it.message ?: "SIGN_IN_FAILED" }
            }
          },
        )
      }
      step == PairingStep.SelfHosted -> {
        SelfHostedPairingContent(
          connection = connection,
          hasCloudAccount = hasCloudAccount,
          scanning = scanning,
          scanError = scanError,
          dismissedError = dismissedError,
          onScan = {
            dismissedError = connection.error
            onScanPairing()
          },
          onOpenPasteLink = {
            dismissedError = connection.error
            step = PairingStep.PasteLink
          },
          onOpenHelp = {
            dismissedError = connection.error
            step = PairingStep.Help
          },
        )
      }
      step == PairingStep.PasteLink -> {
        PastePairingLinkContent(
          invitation = invitation,
          scanning = scanning,
          connection = connection,
          dismissedError = dismissedError,
          onInvitationChange = { invitation = it },
          onSubmit = {
            dismissedError = null
            onPair(invitation.trim())
          },
        )
      }
      step == PairingStep.Help -> {
        PairingHelpContent(onReady = navigateBack)
      }
    }
  }
}

@Composable
private fun WelcomeSplitContent(
  cloudEnabled: Boolean,
  onStartCloud: () -> Unit,
  onStartSelfHosted: () -> Unit,
) {
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(
    modifier = Modifier
      .fillMaxSize()
      .verticalScroll(rememberScrollState())
      .padding(start = 20.dp, end = 20.dp, top = headerTopPadding + 16.dp, bottom = 16.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text(
      text = stringResource(R.string.onboarding_welcome_title),
      style = MaterialTheme.typography.headlineLarge,
      fontWeight = FontWeight.Bold,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.padding(top = 12.dp).testTag("pairing-title"),
    )
    Text(
      text = stringResource(R.string.onboarding_welcome_subtitle),
      style = MaterialTheme.typography.bodyLarge,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(bottom = 14.dp),
    )

    if (cloudEnabled) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .clip(themedCorners(20))
          .background(MaterialTheme.colorScheme.surfaceContainerLow)
          .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(13.dp),
          verticalAlignment = Alignment.Top,
        ) {
          Box(
            modifier = Modifier
              .size(40.dp)
              .clip(themedCorners(12))
              .background(MaterialTheme.colorScheme.primaryContainer),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(R.drawable.ic_cloud_outline),
              contentDescription = null,
              tint = MaterialTheme.colorScheme.primary,
              modifier = Modifier.size(21.dp),
            )
          }
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
              Text(
                text = "XOPC Cloud",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
              )
              Text(
                text = stringResource(R.string.onboarding_recommended_badge),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier
                  .clip(CircleShape)
                  .background(MaterialTheme.colorScheme.primaryContainer)
                  .padding(horizontal = 7.dp, vertical = 2.dp),
              )
            }
            Text(
              text = stringResource(R.string.onboarding_cloud_card_desc),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        Button(
          onClick = onStartCloud,
          shape = themedCorners(14),
          modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .testTag("pairing-cloud"),
        ) {
          Text(
            text = stringResource(R.string.onboarding_cloud_cta),
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }
    }

    Row(
      modifier = Modifier
        .fillMaxWidth()
        .clip(themedCorners(20))
        .background(MaterialTheme.colorScheme.surfaceContainerLow)
        .clickable(onClick = onStartSelfHosted)
        .padding(18.dp)
        .testTag("welcome-self-hosted-card"),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(13.dp),
    ) {
      Box(
        modifier = Modifier
          .size(40.dp)
          .clip(themedCorners(12))
          .background(MaterialTheme.colorScheme.surfaceContainer),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painter = painterResource(R.drawable.material_laptop_mac),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurface,
          modifier = Modifier.size(20.dp),
        )
      }
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(
          text = stringResource(R.string.onboarding_self_hosted_title),
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
          text = stringResource(R.string.onboarding_self_hosted_subtitle),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      ActionIcon(
        R.drawable.action_chevron_right,
        size = 16.dp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }

    Spacer(modifier = Modifier.weight(1f))
    Text(
      text = stringResource(R.string.onboarding_legal_footer),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
      modifier = Modifier.fillMaxWidth().padding(top = 24.dp, bottom = 12.dp),
    )
  }
}

@Composable
private fun CloudSignInContent(
  email: String,
  otp: String,
  otpSent: Boolean,
  busyAction: String?,
  resendSeconds: Int,
  error: String?,
  providers: List<String>,
  accessMode: String? = null,
  onEmailChange: (String) -> Unit,
  onOtpChange: (String) -> Unit,
  onChangeEmail: () -> Unit,
  onSocialClick: (String) -> Unit,
  onSendOtp: () -> Unit,
  onVerifyOtp: () -> Unit,
) {
  val busy = busyAction != null
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(
    modifier = Modifier
      .fillMaxSize()
      .verticalScroll(rememberScrollState())
      .padding(start = 20.dp, end = 20.dp, top = headerTopPadding + 16.dp, bottom = 16.dp),
    verticalArrangement = Arrangement.spacedBy(16.dp),
  ) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Text(
        text = stringResource(if (otpSent) R.string.cloud_otp_title else R.string.cloud_signin_title),
        style = MaterialTheme.typography.headlineLarge,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.padding(top = 8.dp).testTag("pairing-title"),
      )
      val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0].language == "zh"
      Text(
        text = if (otpSent) {
          stringResource(R.string.cloud_otp_sent_subtitle, email.trim())
        } else if (accessMode == "invite_only") {
          if (isZh) {
            "当前处于受邀内测阶段，登录后输入邀请码或白名单邮箱即可开启云端工作空间。"
          } else {
            "Currently in invite-only beta. Sign in with a whitelisted email or redeem an invite code after sign-in."
          }
        } else {
          stringResource(R.string.cloud_signin_hint)
        },
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }

    Column(
      modifier = Modifier
        .fillMaxWidth()
        .clip(themedCorners(20))
        .background(MaterialTheme.colorScheme.surfaceContainerLow)
        .padding(18.dp),
      verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
      if (!otpSent && providers.isNotEmpty()) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          providers.forEach { provider ->
            Row(
              modifier = Modifier
                .weight(1f)
                .height(48.dp)
                .clip(themedCorners(14))
                .background(MaterialTheme.colorScheme.surfaceContainer)
                .clickable(enabled = !busy) { onSocialClick(provider) }
                .padding(horizontal = 10.dp)
                .testTag("cloud-oauth-$provider"),
              horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              if (busyAction == "social:$provider") {
                CircularProgressIndicator(
                  modifier = Modifier.size(16.dp),
                  strokeWidth = 2.dp,
                  color = MaterialTheme.colorScheme.primary,
                )
              } else if (provider == "google") {
                Image(
                  painter = painterResource(R.drawable.ic_provider_google),
                  contentDescription = null,
                  modifier = Modifier.size(17.dp),
                )
              } else {
                Icon(
                  painter = painterResource(R.drawable.ic_provider_github),
                  contentDescription = null,
                  tint = MaterialTheme.colorScheme.onSurface,
                  modifier = Modifier.size(17.dp),
                )
              }
              Text(
                text = if (provider == "google") "Google" else "GitHub",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
              )
            }
          }
        }

        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          HorizontalDivider(modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.outlineVariant)
          Text(
            text = stringResource(R.string.cloud_or_email),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          HorizontalDivider(modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.outlineVariant)
        }
      }

      if (!otpSent) {
        BasicTextField(
          value = email,
          onValueChange = onEmailChange,
          enabled = !busy,
          singleLine = true,
          keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(13))
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .padding(horizontal = 14.dp, vertical = 14.dp)
            .testTag("cloud-email-input"),
          textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
          decorationBox = { inner ->
            Box {
              if (email.isEmpty()) {
                Text(
                  stringResource(R.string.cloud_email_placeholder),
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
              inner()
            }
          },
        )
        Button(
          onClick = onSendOtp,
          enabled = email.contains("@") && !busy,
          shape = themedCorners(14),
          modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .testTag("cloud-send-otp"),
        ) {
          Text(
            stringResource(if (busyAction == "sendOtp") R.string.cloud_sending_otp else R.string.cloud_send_otp),
            fontWeight = FontWeight.SemiBold,
          )
        }
      } else {
        BasicTextField(
          value = otp,
          onValueChange = onOtpChange,
          enabled = !busy,
          singleLine = true,
          keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(13))
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .padding(horizontal = 14.dp, vertical = 14.dp)
            .testTag("cloud-otp-input"),
          textStyle = MaterialTheme.typography.titleMedium.copy(
            color = MaterialTheme.colorScheme.onSurface,
            letterSpacing = 4.sp,
            textAlign = TextAlign.Center,
          ),
          decorationBox = { inner ->
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
              if (otp.isEmpty()) {
                Text(
                  stringResource(R.string.cloud_otp_placeholder),
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
              inner()
            }
          },
        )
        Button(
          onClick = onVerifyOtp,
          enabled = otp.length >= 6 && !busy,
          shape = themedCorners(14),
          modifier = Modifier
            .fillMaxWidth()
            .height(48.dp)
            .testTag("cloud-verify-otp"),
        ) {
          Text(
            stringResource(if (busyAction == "verifyOtp") R.string.cloud_signing_in else R.string.cloud_verify_and_start),
            fontWeight = FontWeight.SemiBold,
          )
        }
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          TextButton(
            onClick = onChangeEmail,
            enabled = !busy,
          ) {
            Text(stringResource(R.string.cloud_change_email))
          }
          TextButton(
            onClick = onSendOtp,
            enabled = !busy && resendSeconds == 0,
            modifier = Modifier.testTag("cloud-resend-otp"),
          ) {
            Text(
              if (resendSeconds > 0) {
                stringResource(R.string.cloud_resend_in, resendSeconds)
              } else {
                stringResource(R.string.cloud_resend_code)
              },
            )
          }
        }
      }

      if (!error.isNullOrBlank()) {
        Text(
          text = error,
          color = MaterialTheme.colorScheme.error,
          style = MaterialTheme.typography.bodySmall,
          modifier = Modifier.testTag("cloud-signin-error"),
        )
      }
    }
  }
}

@Composable
private fun SelfHostedPairingContent(
  connection: ConnectionUiState,
  hasCloudAccount: Boolean,
  scanning: Boolean,
  scanError: Boolean,
  dismissedError: String?,
  onScan: () -> Unit,
  onOpenPasteLink: () -> Unit,
  onOpenHelp: () -> Unit,
) {
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(modifier = Modifier.fillMaxSize()) {
    Column(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .padding(start = 24.dp, end = 24.dp, top = headerTopPadding),
    ) {
      Text(
        text = stringResource(R.string.pairing_title),
        style = MaterialTheme.typography.headlineLarge,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.fillMaxWidth().padding(top = 24.dp).testTag("pairing-title"),
      )
      Text(
        text = stringResource(R.string.pairing_hint),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
      )

      if (hasCloudAccount) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(top = 18.dp)
            .clip(themedCorners(14))
            .background(MaterialTheme.colorScheme.primaryContainer)
            .padding(13.dp),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
          verticalAlignment = Alignment.Top,
        ) {
          Icon(
            painter = painterResource(R.drawable.ic_info_circle),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(18.dp),
          )
          Text(
            text = stringResource(R.string.pair_cloud_companion_callout),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onPrimaryContainer,
          )
        }
      }

      PairingErrorText(connection = connection, scanError = scanError, dismissedError = dismissedError)
    }

    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Button(
        onClick = onScan,
        enabled = !scanning,
        shape = themedCorners(14),
        modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-scan"),
      ) {
        Text(
          text = if (scanning) stringResource(R.string.pairing_scanning) else stringResource(R.string.pairing_scan),
          fontWeight = FontWeight.SemiBold,
        )
      }
      TextButton(
        onClick = onOpenPasteLink,
        enabled = !scanning,
        modifier = Modifier.fillMaxWidth().height(44.dp).testTag("pairing-manual"),
      ) {
        Text(stringResource(R.string.pairing_manual))
      }
      TextButton(
        onClick = onOpenHelp,
        enabled = !scanning,
        modifier = Modifier.fillMaxWidth().height(40.dp).testTag("pairing-help"),
      ) {
        Text(
          stringResource(R.string.pairing_help),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      Text(
        text = stringResource(R.string.pairing_requirement),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(top = 8.dp),
      )
    }
  }
}

@Composable
private fun PastePairingLinkContent(
  invitation: String,
  scanning: Boolean,
  connection: ConnectionUiState,
  dismissedError: String?,
  onInvitationChange: (String) -> Unit,
  onSubmit: () -> Unit,
) {
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(modifier = Modifier.fillMaxSize()) {
    Column(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .padding(start = 24.dp, end = 24.dp, top = headerTopPadding),
    ) {
      Text(
        text = stringResource(R.string.pairing_manual_title),
        style = MaterialTheme.typography.headlineLarge,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.fillMaxWidth().padding(top = 24.dp).testTag("pairing-title"),
      )
      Text(
        text = stringResource(R.string.pairing_manual_hint),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
      )
      BasicTextField(
        value = invitation,
        onValueChange = onInvitationChange,
        enabled = !scanning,
        modifier = Modifier
          .fillMaxWidth()
          .height(112.dp)
          .padding(top = 20.dp)
          .clip(themedCorners(16))
          .background(MaterialTheme.colorScheme.surfaceContainer)
          .padding(16.dp)
          .testTag("pairing-link"),
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
        maxLines = 5,
        decorationBox = { inner ->
          Box {
            if (invitation.isEmpty()) {
              Text(
                stringResource(R.string.pairing_link_label),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            inner()
          }
        },
      )
      PairingErrorText(connection = connection, scanError = false, dismissedError = dismissedError)
    }
    Column(
      modifier = Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Button(
        onClick = onSubmit,
        enabled = invitation.isNotBlank() && !scanning,
        shape = themedCorners(14),
        modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-submit"),
      ) {
        Text(stringResource(R.string.pairing_connect), fontWeight = FontWeight.SemiBold)
      }
    }
  }
}

@Composable
private fun PairingHelpContent(onReady: () -> Unit) {
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(modifier = Modifier.fillMaxSize()) {
    Column(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .padding(start = 24.dp, end = 24.dp, top = headerTopPadding),
    ) {
      Text(
        text = stringResource(R.string.pairing_help_title),
        style = MaterialTheme.typography.headlineLarge,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.fillMaxWidth().padding(top = 24.dp).testTag("pairing-title"),
      )
      Text(
        text = stringResource(R.string.pairing_help_steps),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(top = 14.dp),
      )
    }
    Column(modifier = Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 24.dp)) {
      Button(
        onClick = onReady,
        shape = themedCorners(14),
        modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-ready"),
      ) {
        Text(stringResource(R.string.pairing_ready), fontWeight = FontWeight.SemiBold)
      }
    }
  }
}

@Composable
private fun PairingInProgressContent(
  connection: ConnectionUiState,
  onCancelPairing: () -> Unit,
) {
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(modifier = Modifier.fillMaxSize()) {
    Column(
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .padding(start = 24.dp, end = 24.dp, top = headerTopPadding),
    ) {
      Text(
        text = stringResource(if (connection.confirmationCode != null) R.string.pairing_waiting else R.string.pairing_connecting),
        style = MaterialTheme.typography.headlineLarge,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.fillMaxWidth().padding(top = 24.dp).testTag("pairing-title"),
      )
      Text(
        text = stringResource(if (connection.confirmationCode != null) R.string.pairing_approve_hint else R.string.pairing_connecting_hint),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
      )
      connection.confirmationCode?.let { code ->
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(top = 28.dp)
            .clip(themedCorners(20))
            .background(MaterialTheme.colorScheme.surfaceContainerLow)
            .padding(24.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Text(
            text = code,
            style = MaterialTheme.typography.headlineLarge,
            letterSpacing = 6.sp,
            modifier = Modifier.testTag("pairing-confirmation-code"),
          )
          Text(
            text = stringResource(R.string.pairing_compare),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
    }
    Column(
      modifier = Modifier.fillMaxWidth().padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      if (connection.pairing) {
        TextButton(
          onClick = onCancelPairing,
          modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-cancel"),
        ) {
          Text(stringResource(R.string.progress_cancel))
        }
      } else {
        BrandLoadingIndicator(modifier = Modifier.testTag("pairing-progress"))
      }
    }
  }
}

@Composable
private fun PairingErrorText(
  connection: ConnectionUiState,
  scanError: Boolean,
  dismissedError: String?,
) {
  if ((connection.error != null && connection.error != dismissedError) || scanError) {
    Text(
      text = stringResource(
        when {
          connection.error == "CLOUD_DOWNLOAD_QR" -> R.string.pairing_error_cloud_download_qr
          connection.error == "GATEWAY_OPERATION_BUSY" -> R.string.pairing_error_busy
          scanError -> R.string.pairing_scan_error
          connection.error == "PAIRING_EXPIRED" -> R.string.pairing_error_expired
          connection.error == "PAIRING_REJECTED" -> R.string.pairing_error_rejected
          connection.error == "GATEWAY_IDENTITY_MISMATCH" -> R.string.pairing_error_identity
          connection.error == "INVALID_INVITATION" || connection.error == "INVALID_SECURE_ORIGIN" -> R.string.pairing_error_link
          else -> R.string.pairing_error
        },
      ),
      color = MaterialTheme.colorScheme.error,
      modifier = Modifier.fillMaxWidth().padding(top = 20.dp).testTag("pairing-error"),
    )
  }
}
