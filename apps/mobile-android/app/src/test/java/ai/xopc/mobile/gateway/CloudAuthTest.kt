package ai.xopc.mobile.gateway

import android.content.Context
import android.content.SharedPreferences
import java.lang.reflect.Proxy
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class CloudAuthTest {
  @Before
  fun setUp() {
    CloudRuntimeStatus.reset()
  }

  @After
  fun tearDown() {
    CloudRuntimeStatus.reset()
  }

  private fun memoryStoreAndContext(): Pair<Context, AndroidSecureStore> {
    val map = ConcurrentHashMap<String, String>()
    val editor = Proxy.newProxyInstance(
      SharedPreferences.Editor::class.java.classLoader,
      arrayOf(SharedPreferences.Editor::class.java),
    ) { proxy, method, args ->
      when (method.name) {
        "putString" -> {
          map[args!![0] as String] = args[1] as String
          proxy
        }
        "remove" -> {
          map.remove(args!![0] as String)
          proxy
        }
        "apply" -> null
        "commit" -> true
        else -> proxy
      }
    } as SharedPreferences.Editor
    val prefs = Proxy.newProxyInstance(
      SharedPreferences::class.java.classLoader,
      arrayOf(SharedPreferences::class.java),
    ) { _, method, args ->
      when (method.name) {
        "getString" -> map[args!![0] as String] ?: args[1] as String?
        "getAll" -> map
        "edit" -> editor
        else -> null
      }
    } as SharedPreferences
    val ctx: Context = object : android.content.ContextWrapper(null) {
      override fun getApplicationContext(): Context = this
      override fun getPackageName(): String = "ai.xopc.mobile.test"
      override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences = prefs
      override fun getSystemService(name: String): Any? = null
    }
    val store = AndroidSecureStore(ctx)
    val keyField = AndroidSecureStore::class.java.getDeclaredField("cachedKey")
    keyField.isAccessible = true
    keyField.set(store, javax.crypto.spec.SecretKeySpec(ByteArray(32) { 7 }, "AES"))
    return ctx to store
  }

  @Test
  fun cloudAuthClientSendsOtpSignsInRefreshesBootstrapsAndDeletes() {
    val calls = mutableListOf<Triple<String, String, String?>>()
    val client = CloudAuthClient(
      transport = CloudHttpTransport { _, path, method, body, headers ->
        calls += Triple(method, path, body)
        assertEquals("android", headers["x-xopc-client-kind"])
        when (path) {
          "/api/auth/email-otp/send-verification-otp" -> CloudHttpResponse(200, """{"ok":true}""")
          "/api/cloud/mobile/auth/email-otp" -> {
            val req = JSONObject(body!!)
            assertEquals("android", req.getString("clientKind"))
            CloudHttpResponse(
              200,
              """{"accessToken":"acc-1","refreshToken":"ref-1","expiresIn":3600,"user":{"id":"u1","email":"ada@example.com","name":"Ada"}}""",
            )
          }
          "/api/cloud/mobile/auth/refresh" -> CloudHttpResponse(
            200,
            """{"accessToken":"acc-2","refreshToken":"ref-2","expiresIn":3600}""",
          )
          "/api/cloud/bootstrap" -> {
            assertEquals("Bearer acc-2", headers["Authorization"])
            CloudHttpResponse(
              200,
              """{"user":{"id":"u1","email":"ada@example.com","name":"Ada"},"credits":{"balance":4200},"cell":{"state":"running","ready":true}}""",
            )
          }
          "/api/cloud/account/delete" -> {
            assertEquals("DELETE", JSONObject(body!!).getString("confirm"))
            CloudHttpResponse(200, """{"deleted":true}""")
          }
          else -> CloudHttpResponse(404, """{"error":"not_found"}""")
        }
      },
      clockMs = { 1_700_000_000_000L },
    )

    client.sendEmailOtp(email = "Ada@Example.com")
    val tokens = client.signInWithEmailOtp(email = "ada@example.com", otp = "123456", deviceName = "Pixel 9")
    assertEquals("acc-1", tokens.accessToken)
    assertEquals("ref-1", tokens.refreshToken)
    assertEquals("Ada", tokens.displayName)

    val refreshed = client.refresh(refreshToken = "ref-1")
    assertEquals("acc-2", refreshed.accessToken)
    assertEquals("ref-2", refreshed.refreshToken)

    val boot = client.bootstrap(accessToken = refreshed.accessToken)
    assertEquals(4200L, boot.creditsBalance)
    assertTrue(boot.cellReady)

    client.deleteAccount(accessToken = refreshed.accessToken)
    assertEquals(5, calls.size)
  }

  @Test
  fun gatewaySessionSupportsCloudProfileWakeRetryCreditsAnd401Refresh() {
    val (ctx, store) = memoryStoreAndContext()
    val cloudCalls = mutableListOf<String>()
    val cloudClient = CloudAuthClient(
      transport = CloudHttpTransport { _, path, _, _, _ ->
        cloudCalls += path
        when (path) {
          "/api/cloud/prewarm?wait=false" -> CloudHttpResponse(200, """{"ok":true}""")
          "/api/cloud/bootstrap" -> CloudHttpResponse(
            200,
            """{"user":{"id":"u1","email":"ada@example.com"},"credits":{"balance":900},"cell":{"state":"sleeping","ready":false}}""",
          )
          "/api/cloud/mobile/auth/refresh" -> CloudHttpResponse(
            200,
            """{"accessToken":"acc-refreshed","refreshToken":"ref-rotated","expiresIn":3600}""",
          )
          "/api/cloud/account/delete" -> CloudHttpResponse(200, """{"deleted":true}""")
          else -> CloudHttpResponse(200, """{"ok":true}""")
        }
      },
    )

    val wakeAttempts = AtomicInteger(0)
    val authAttempts = AtomicInteger(0)
    val fakeHttp = object : GatewayHttp {
      override fun request(origin: String, path: String, method: String, body: String, bearer: String): String =
        requestWithHeaders(origin, path, method, body, bearer, emptyMap())

      override fun requestWithHeaders(
        origin: String,
        path: String,
        method: String,
        body: String,
        bearer: String,
        headers: Map<String, String>,
      ): String {
        assertEquals("android", headers["x-xopc-client-kind"])
        return when (path) {
          "/api/wake-test" -> {
            if (wakeAttempts.incrementAndGet() < 3) {
              throw GatewayHttpException(503, "instance_waking", "Waking", """{"code":"instance_waking"}""")
            }
            """{"ok":true,"woke":true}"""
          }
          "/api/credits-test" -> {
            throw GatewayHttpException(402, "insufficient_credits", "No credits", """{"code":"insufficient_credits"}""")
          }
          "/api/refresh-test" -> {
            if (authAttempts.incrementAndGet() == 1) {
              assertEquals("acc-initial", bearer)
              throw GatewayHttpException(401, "unauthorized", "Expired", """{"error":"unauthorized"}""")
            }
            assertEquals("acc-refreshed", bearer)
            """{"ok":true,"refreshed":true}"""
          }
          else -> """{"ok":true}"""
        }
      }
    }

    val session = GatewaySession(
      context = ctx,
      http = fakeHttp,
      identity = DeviceIdentity(),
      store = store,
      linkTransport = XopcLinkTransport(context = null, store = store),
      registerAsPrimary = false,
      cloudAuth = cloudClient,
      cloudWakeDelaysMs = longArrayOf(0L, 0L, 0L),
    )

    val futureExp = System.currentTimeMillis() + 3_600_000L
    val profile = session.activateCloudSession(
      tokens = CloudTokens("acc-initial", "ref-initial", futureExp, futureExp + 86_400_000L),
      email = "ada@example.com",
    )
    assertTrue(profile.isCloud)
    assertEquals("ada@example.com", profile.cloudEmail)
    assertTrue(cloudCalls.contains("/api/cloud/prewarm?wait=false"))

    // Restore from secure storage without gatewayPublicKey pin failure
    val restoredSession = GatewaySession(
      context = ctx,
      http = fakeHttp,
      identity = DeviceIdentity(),
      store = store,
      linkTransport = XopcLinkTransport(context = null, store = store),
      registerAsPrimary = false,
      cloudAuth = cloudClient,
      cloudWakeDelaysMs = longArrayOf(0L, 0L, 0L),
    )
    val restored = restoredSession.restore()
    assertNotNull(restored)
    assertTrue(restored!!.isCloud)
    assertEquals(profile.gatewayId, restored.gatewayId)

    // Zero-Cell probe uses /api/cloud/bootstrap
    val probe = restoredSession.probeProfile(profile.gatewayId)
    assertEquals("ok", probe.status)
    assertEquals("cloud", probe.version)
    assertEquals(900L, CloudRuntimeStatus.state.value.bootstrap?.creditsBalance)

    // 503 instance_waking retries automatically and clears waking flag on success
    val woke = restoredSession.request("/api/wake-test")
    assertTrue(woke.contains("woke"))
    assertEquals(3, wakeAttempts.get())
    assertFalse(CloudRuntimeStatus.state.value.isWaking)

    // 402 insufficient_credits surfaces immediately and marks CloudRuntimeStatus
    try {
      restoredSession.request("/api/credits-test")
      fail("Expected 402 GatewayHttpException")
    } catch (expected: GatewayHttpException) {
      assertEquals(402, expected.status)
      assertTrue(CloudRuntimeStatus.state.value.insufficientCredits)
    }

    // 401 refreshes via /api/cloud/mobile/auth/refresh and retries once
    val refreshedRes = restoredSession.request("/api/refresh-test")
    assertTrue(refreshedRes.contains("refreshed"))
    assertEquals("ref-rotated", store.read("refresh.${profile.gatewayId}"))

    // Cloud WebSocket headers carry Bearer + x-xopc-client-kind (no X-Xopc-Proof)
    val wsHeaders = restoredSession.webSocketHeaders(DEFAULT_CLOUD_ORIGIN, "/api/realtime/v1/ws", "tkt")
    assertEquals("Bearer acc-refreshed", wsHeaders["Authorization"])
    assertEquals("android", wsHeaders["x-xopc-client-kind"])
    assertNull(wsHeaders["X-Xopc-Proof"])

    // Delete account calls /api/cloud/account/delete and clears profile
    val afterDelete = restoredSession.deleteCloudAccount(profile.gatewayId)
    assertNull(afterDelete)
    assertTrue(cloudCalls.contains("/api/cloud/account/delete"))
    assertNull(store.read("refresh.${profile.gatewayId}"))
  }

  @Test
  fun bootstrapParsesAvailableCreditMicroUsingTenThousandMicroPerCredit() {
    CloudRuntimeStatus.reset()
    CloudRuntimeStatus.markInsufficientCredits()

    val responses = ArrayDeque(listOf(
      """{"user":{"id":"u1","email":"ada@example.com"},"credits":{"availableCreditMicro":"20000","minWakeCreditMicro":"30000"},"cell":{"lifecycle":"wakeable"}}""",
      """{"user":{"id":"u1","email":"ada@example.com"},"credits":{"availableCreditMicro":"7010000","minWakeCreditMicro":"30000"},"cell":{"lifecycle":"online"}}""",
      """{"user":{"id":"u1","email":"ada@example.com"},"credits":{"availableCreditMicro":"84320","minWakeCreditMicro":"30000"},"cell":{"lifecycle":"online"}}""",
    ))
    val client = CloudAuthClient(
      transport = CloudHttpTransport { _, _, _, _, _ -> CloudHttpResponse(200, responses.removeFirst()) },
    )

    val low = client.bootstrap(accessToken = "acc-1")
    assertEquals(2L, low.creditsBalance)
    assertEquals(20_000L, low.availableCreditMicro)
    CloudRuntimeStatus.updateBootstrap(low)
    assertTrue(CloudRuntimeStatus.state.value.insufficientCredits)

    val toppedUp = client.bootstrap(accessToken = "acc-1")
    assertEquals(701L, toppedUp.creditsBalance)
    assertEquals(7_010_000L, toppedUp.availableCreditMicro)
    CloudRuntimeStatus.updateBootstrap(toppedUp)
    assertFalse(CloudRuntimeStatus.state.value.insufficientCredits)

    val fractional = client.bootstrap(accessToken = "acc-1")
    assertEquals(8L, fractional.creditsBalance)
    assertEquals(84_320L, fractional.availableCreditMicro)
  }

  @Test
  fun discoversSocialProvidersAndCompletesSocialOAuthCallback() {
    val client = CloudAuthClient(
      transport = CloudHttpTransport { _, path, _, _, _ ->
        when (path) {
          "/api/cloud/auth/providers" -> CloudHttpResponse(
            200,
            """{"ok":true,"emailOtp":true,"passkey":false,"providers":["google","github"]}""",
          )
          "/api/auth/sign-in/social" -> CloudHttpResponse(
            200,
            """{"url":"https://accounts.google.com/o/oauth2/v2/auth?client_id=test"}""",
          )
          "/api/cloud/mobile/auth/oauth-exchange" -> CloudHttpResponse(
            200,
            """{"accessToken":"acc-oauth","refreshToken":"ref-oauth","expiresIn":3600,"user":{"id":"u2","email":"dev@gmail.com"}}""",
          )
          else -> CloudHttpResponse(404, "{}")
        }
      },
    )

    val discovered = client.fetchAuthProviders()
    assertEquals(listOf("google", "github"), discovered?.providers)

    val authUrl = client.startSocialSignInUrl(provider = "google")
    assertTrue(authUrl.startsWith("https://accounts.google.com"))

    val exchanged = client.completeSocialSignIn(
      provider = "google",
      callbackUri = "xopc://auth/callback?code=code_123",
      deviceName = "Pixel 9",
    )
    assertEquals("acc-oauth", exchanged.accessToken)
    assertEquals("ref-oauth", exchanged.refreshToken)
    assertEquals("dev@gmail.com", exchanged.email)

    val direct = client.completeSocialSignIn(
      provider = "github",
      callbackUri = "xopc://auth/callback?accessToken=direct_a&refreshToken=direct_r&email=gh@example.com",
    )
    assertEquals("direct_a", direct.accessToken)
    assertEquals("direct_r", direct.refreshToken)
    assertEquals("gh@example.com", direct.email)
  }
}
