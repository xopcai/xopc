package ai.xopc.mobile.gateway

import ai.xopc.mobile.ui.main.isChatConnectionError
import android.content.Context
import android.content.SharedPreferences
import java.io.IOException
import java.lang.reflect.Proxy
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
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
        assertEquals("android", headers["X-Xopc-Client-Kind"])
        assertEquals("android", headers["X-Xopc-Client-Platform"])
        assertTrue(!headers["X-Xopc-Client-Version"].isNullOrBlank())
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
              """{"user":{"id":"u1","email":"ada@example.com","name":"Ada"},"credits":{"availableCreditMicro":"328280000","grantedCreditMicro":"100000000","purchasedCreditMicro":"228280000"},"cell":{"state":"running","ready":true}}""",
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
    assertEquals(32828L, boot.creditsBalance)
    assertEquals(10000L, boot.grantedCredits)
    assertEquals(22828L, boot.purchasedCredits)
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
        assertEquals("android", headers["X-Xopc-Client-Kind"])
        assertEquals("android", headers["X-Xopc-Client-Platform"])
        assertTrue(!headers["X-Xopc-Client-Version"].isNullOrBlank())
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
    assertEquals("android", wsHeaders["X-Xopc-Client-Kind"])
    assertEquals("android", wsHeaders["X-Xopc-Client-Platform"])
    assertTrue(!wsHeaders["X-Xopc-Client-Version"].isNullOrBlank())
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
    var exchangedBody: JSONObject? = null
    val client = CloudAuthClient(
      transport = CloudHttpTransport { _, path, _, body, _ ->
        when (path) {
          "/api/cloud/auth/providers" -> CloudHttpResponse(
            200,
            """{"ok":true,"emailOtp":true,"passkey":false,"providers":["google","github"],"accessMode":"invite_only"}""",
          )
          "/api/cloud/mobile/auth/oauth-exchange" -> {
            exchangedBody = JSONObject(body!!)
            CloudHttpResponse(
              200,
              """{"accessToken":"acc-oauth","refreshToken":"ref-oauth","expiresIn":3600,"refreshExpiresAt":1702592000000,"user":{"id":"u2","email":"dev@gmail.com"}}""",
            )
          }
          else -> CloudHttpResponse(404, "{}")
        }
      },
    )

    val discovered = client.fetchAuthProviders()
    assertEquals(listOf("google", "github"), discovered?.providers)
    assertEquals("invite_only", discovered?.accessMode)

    val req = client.createSocialSignInRequest(
      provider = "google",
      redirectUri = "xopc://auth/callback",
      state = "st_123",
      codeVerifier = "ver_456",
    )
    assertTrue(req.authorizeUrl.startsWith("$DEFAULT_CLOUD_ORIGIN/api/cloud/mobile/auth/social/start?"))
    assertTrue(req.authorizeUrl.contains("provider=google"))
    assertTrue(req.authorizeUrl.contains("clientKind=android"))
    assertTrue(req.authorizeUrl.contains("state=st_123"))
    assertTrue(req.authorizeUrl.contains("codeChallengeMethod=S256"))
    assertEquals(CloudAuthClient.pkceChallenge("ver_456"), req.codeChallenge)

    val exchanged = client.completeSocialSignIn(
      provider = "google",
      callbackUri = "xopc://auth/callback?code=code_123&state=st_123",
      expectedState = req.state,
      codeVerifier = req.codeVerifier,
      redirectUri = req.redirectUri,
      deviceName = "Pixel 9",
    )
    assertEquals("acc-oauth", exchanged.accessToken)
    assertEquals("ref-oauth", exchanged.refreshToken)
    assertEquals(1702592000000L, exchanged.refreshTokenExpiresAt)
    assertEquals("dev@gmail.com", exchanged.email)
    assertEquals("ver_456", exchangedBody?.optString("codeVerifier"))
    assertEquals("xopc://auth/callback", exchangedBody?.optString("redirectUri"))

    try {
      client.completeSocialSignIn(
        provider = "google",
        callbackUri = "xopc://auth/callback?code=code_123&state=wrong",
        expectedState = req.state,
        codeVerifier = req.codeVerifier,
        redirectUri = req.redirectUri,
      )
      fail("Expected STATE_MISMATCH")
    } catch (expected: CloudAuthException) {
      assertEquals("STATE_MISMATCH", expected.code)
    }
  }

  @Test
  fun cloudSessionRetriesTransientIoAndEdge5xxOnSafeRequestsOnly() {
    val (ctx, store) = memoryStoreAndContext()
    val cloudClient = CloudAuthClient(
      transport = CloudHttpTransport { _, _, _, _, _ -> CloudHttpResponse(200, """{"ok":true}""") },
    )
    val ioGetAttempts = AtomicInteger(0)
    val proxy502Attempts = AtomicInteger(0)
    val domain503Attempts = AtomicInteger(0)
    val nonIdempotentPostAttempts = AtomicInteger(0)
    val idempotentPostAttempts = AtomicInteger(0)
    val retryAfter503Attempts = AtomicInteger(0)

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
      ): String = when (path) {
        "/api/models" -> {
          if (ioGetAttempts.incrementAndGet() <= 2) throw IOException("unexpected end of stream")
          """{"ok":true,"payload":{"models":[]}}"""
        }
        "/api/agents" -> {
          if (proxy502Attempts.incrementAndGet() == 1) throw GatewayHttpException(502, null, "Bad Gateway")
          """{"ok":true,"agents":[]}"""
        }
        "/api/voice/check" -> {
          domain503Attempts.incrementAndGet()
          throw GatewayHttpException(503, "VOICE_DISABLED", "Disabled")
        }
        "/api/sessions/abc/inputs" -> {
          if (headers.containsKey("Idempotency-Key")) {
            if (idempotentPostAttempts.incrementAndGet() == 1) throw IOException("connection reset")
            """{"ok":true,"retried":true}"""
          } else {
            nonIdempotentPostAttempts.incrementAndGet()
            throw IOException("connection reset")
          }
        }
        "/api/retry-after-wake" -> {
          if (retryAfter503Attempts.incrementAndGet() == 1) {
            throw GatewayHttpException(503, null, null, "", retryAfterMs = 1_500L)
          }
          """{"ok":true,"wokeByHeader":true}"""
        }
        else -> """{"ok":true}"""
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
      cloudWakeDelaysMs = longArrayOf(0L, 0L),
      transientRetryDelaysMs = longArrayOf(0L, 0L),
    )
    val futureExp = System.currentTimeMillis() + 3_600_000L
    session.activateCloudSession(
      tokens = CloudTokens("acc-1", "ref-1", futureExp, futureExp + 86_400_000L),
      email = "ada@example.com",
    )

    // Stale keep-alive IOException on GET retries transparently up to 2 times
    assertTrue(session.request("/api/models").contains("models"))
    assertEquals(3, ioGetAttempts.get())

    // Transient edge 502 without domain error code retries transparently on GET
    assertTrue(session.request("/api/agents").contains("agents"))
    assertEquals(2, proxy502Attempts.get())

    // Explicit application-level 503 (e.g. VOICE_DISABLED) is NOT retried
    try {
      session.request("/api/voice/check")
      fail("Expected VOICE_DISABLED 503")
    } catch (expected: GatewayHttpException) {
      assertEquals("VOICE_DISABLED", expected.code)
      assertEquals(1, domain503Attempts.get())
    }

    // Non-idempotent POST without Idempotency-Key fails immediately without duplicating write
    try {
      session.request("/api/sessions/abc/inputs", "POST", "{}")
      fail("Expected IOException")
    } catch (_: IOException) {
      assertEquals(1, nonIdempotentPostAttempts.get())
    }

    // POST with Idempotency-Key retries transparently on IOException
    val idempotentRes = session.request(
      "/api/sessions/abc/inputs",
      "POST",
      "{}",
      headers = mapOf("Idempotency-Key" to UUID.randomUUID().toString()),
    )
    assertTrue(idempotentRes.contains("retried"))
    assertEquals(2, idempotentPostAttempts.get())

    // 503 with Retry-After header triggers Cloud waking retry even without waking body
    assertTrue(session.request("/api/retry-after-wake").contains("wokeByHeader"))
    assertEquals(2, retryAfter503Attempts.get())
    assertFalse(CloudRuntimeStatus.state.value.isWaking)

    // Offline network fails fast without transient retries
    session.updateNetworkEnvironment(NetworkEnvironment.OFFLINE)
    ioGetAttempts.set(0)
    try {
      session.request("/api/models")
      fail("Expected fast fail while offline")
    } catch (_: IOException) {
      assertEquals(1, ioGetAttempts.get())
    }
  }

  @Test
  fun cloudWakeClearsWhenRetriesExhaustAndConcurrent401PreservesRefreshedToken() {
    val (ctx, store) = memoryStoreAndContext()
    val refreshCalls = AtomicInteger(0)
    val cloudClient = CloudAuthClient(
      transport = CloudHttpTransport { _, path, _, _, _ ->
        when (path) {
          "/api/cloud/mobile/auth/refresh" -> {
            val n = refreshCalls.incrementAndGet()
            CloudHttpResponse(200, """{"accessToken":"acc-fresh-$n","refreshToken":"ref-fresh-$n","expiresIn":3600}""")
          }
          else -> CloudHttpResponse(200, """{"ok":true}""")
        }
      },
    )
    val bothSaw401 = CountDownLatch(2)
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
      ): String = when (path) {
        "/api/always-waking" -> throw GatewayHttpException(503, "instance_waking", "Still waking")
        "/api/race-401" -> {
          if (bearer == "acc-stale") {
            bothSaw401.countDown()
            assertTrue(bothSaw401.await(3, TimeUnit.SECONDS))
            throw GatewayHttpException(401, "unauthorized", "Expired")
          }
          """{"ok":true,"bearer":"$bearer"}"""
        }
        else -> """{"ok":true}"""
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
      cloudWakeDelaysMs = longArrayOf(0L, 0L),
      transientRetryDelaysMs = longArrayOf(),
    )
    val futureExp = System.currentTimeMillis() + 3_600_000L
    val profile = session.activateCloudSession(
      tokens = CloudTokens("acc-stale", "ref-initial", futureExp, futureExp + 86_400_000L),
      email = "ada@example.com",
    )

    // Exhausted 503 wake retries must NOT leave CloudRuntimeStatus.isWaking stuck true
    try {
      session.request("/api/always-waking")
      fail("Expected 503 after wake exhaustion")
    } catch (expected: GatewayHttpException) {
      assertEquals(503, expected.status)
    }
    assertFalse(CloudRuntimeStatus.state.value.isWaking)

    // Concurrent 401s must refresh only once and keep the refreshed token persisted in store
    val results = arrayOfNulls<String>(2)
    val t1 = Thread { results[0] = session.request("/api/race-401") }
    val t2 = Thread { results[1] = session.request("/api/race-401") }
    t1.start()
    t2.start()
    t1.join(5_000)
    t2.join(5_000)
    assertEquals(1, refreshCalls.get())
    assertTrue(results[0]?.contains("acc-fresh-1") == true)
    assertTrue(results[1]?.contains("acc-fresh-1") == true)
    assertEquals("acc-fresh-1", store.read("access.${profile.gatewayId}"))
    assertNotNull(store.read("access-exp.${profile.gatewayId}"))
  }

  @Test
  fun parseRetryAfterAndChatConnectionErrorClassification() {
    assertEquals(2_000L, parseRetryAfterMs("2"))
    assertEquals(1_500L, parseRetryAfterMs("1.5"))
    assertEquals(0L, parseRetryAfterMs("0"))
    assertNull(parseRetryAfterMs(null))
    assertNull(parseRetryAfterMs("   "))
    assertNull(parseRetryAfterMs("not-a-number"))

    assertTrue(IOException("reset").isChatConnectionError())
    assertTrue(GatewayHttpException(502).isChatConnectionError())
    assertTrue(GatewayHttpException(503).isChatConnectionError())
    assertTrue(GatewayHttpException(504).isChatConnectionError())
    assertTrue(GatewayHttpException(408).isChatConnectionError())
    assertTrue(CloudAuthException(503, "unavailable", "Busy").isChatConnectionError())
    assertFalse(GatewayHttpException(401).isChatConnectionError())
    assertFalse(GatewayHttpException(404).isChatConnectionError())
    assertFalse(CloudAuthException(401, "unauthorized", "Denied").isChatConnectionError())
    val connectorTarget = ai.xopc.mobile.ui.main.messageLinkTarget(
      "xopc://open?kind=settings&id=capabilities/connectors:composio-gmail",
    )
    assertEquals("capabilities", connectorTarget?.kind)
    assertEquals("connections", connectorTarget?.id)
  }

  @Test
  fun detectsCloudDownloadQrSeparatelyFromPairingLinks() {
    assertTrue(PairingProtocol.isPairingLink("https://link.xopc.ai/c#abc"))
    assertFalse(PairingProtocol.isPairingLink("https://xopc.ai/zh#download"))
    assertTrue(PairingProtocol.isCloudDownloadUrl("https://xopc.ai/zh#download"))
    assertTrue(PairingProtocol.isCloudDownloadUrl("https://xopc.ai/en#download"))
    assertTrue(PairingProtocol.isCloudDownloadUrl("https://www.xopc.ai/zh#download"))
    assertFalse(PairingProtocol.isCloudDownloadUrl("https://link.xopc.ai/c#abc"))
    assertFalse(PairingProtocol.isCloudDownloadUrl("https://example.com"))

    try {
      PairingProtocol.readInvitation("https://xopc.ai/zh#download")
      fail("Expected CLOUD_DOWNLOAD_QR")
    } catch (expected: IllegalArgumentException) {
      assertEquals("CLOUD_DOWNLOAD_QR", expected.message)
    }
  }

  @Test
  fun cloudAccountOperationsWorkWhileLocalProfileIsActiveAndRemoveResetsStatus() {
    val (ctx, store) = memoryStoreAndContext()
    var bootstrapCalls = 0
    var companionCalls = 0
    var pauseToggled = false
    val cloudClient = CloudAuthClient(
      transport = CloudHttpTransport { _, path, _, _, headers ->
        when {
          path == "/api/cloud/bootstrap" && headers["Authorization"] == "Bearer acc-cloud-expired" ->
            CloudHttpResponse(401, """{"error":{"code":"unauthorized"}}""")
          path == "/api/cloud/mobile/auth/refresh" ->
            CloudHttpResponse(200, """{"accessToken":"acc-cloud-fresh","refreshToken":"ref-cloud-2","expiresIn":3600}""")
          path == "/api/cloud/bootstrap" -> {
            bootstrapCalls++
            CloudHttpResponse(
              200,
              """{"user":{"id":"u1","email":"ada@example.com"},"credits":{"availableCreditMicro":"5000000","minWakeCreditMicro":"10000"},"cell":{"lifecycle":"online"},"access":{"allowed":false,"status":"waitlist"}}""",
            )
          }
          path == "/api/cloud/companion/devices" -> {
            companionCalls++
            CloudHttpResponse(200, """{"ok":true,"online":[{"deviceId":"mac-1","kind":"desktop","displayName":"MacBook","platform":"darwin","paused":false,"projects":[],"codingAgents":[]}]}""")
          }
          path == "/api/cloud/companion/devices/mac-1/pause" -> {
            pauseToggled = true
            CloudHttpResponse(200, """{"ok":true}""")
          }
          else -> CloudHttpResponse(200, """{"ok":true}""")
        }
      },
    )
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
      ): String = """{"status":"ok","version":"1.0.0"}"""
    }

    val session = GatewaySession(
      context = ctx,
      http = fakeHttp,
      identity = DeviceIdentity(),
      store = store,
      linkTransport = XopcLinkTransport(context = null, store = store),
      registerAsPrimary = false,
      cloudAuth = cloudClient,
      cloudWakeDelaysMs = longArrayOf(0L),
      transientRetryDelaysMs = longArrayOf(),
    )

    // Save Cloud profile first, then also store a Local profile and activate Local as the current workspace.
    val futureExp = System.currentTimeMillis() + 3_600_000L
    val cloudProfile = session.activateCloudSession(
      tokens = CloudTokens("acc-cloud-expired", "ref-cloud-1", futureExp, futureExp + 86_400_000L),
      email = "ada@example.com",
    )
    CloudRuntimeStatus.beginWake()
    CloudRuntimeStatus.markInsufficientCredits()
    CloudRuntimeStatus.markInviteRequired(revoked = false, reason = "beta")

    // Persist a local profile in catalog and switch active profile to Local directly in store, then restore.
    val localId = UUID.randomUUID().toString()
    val localPubKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    val localProfileJson = JSONObject()
      .put("gatewayId", localId)
      .put("name", "Office Mac")
      .put("gatewayPublicKey", localPubKey)
      .put("deviceId", UUID.randomUUID().toString())
      .put("activeRouteId", "r1")
      .put("kind", "self_hosted")
      .put(
        "routes",
        org.json.JSONArray().put(
          JSONObject().put("id", "r1").put("kind", "custom-https").put("url", "https://local.example.invalid"),
        ),
      )
    val catalogJson = JSONObject(store.read("gateway-catalog")!!)
    catalogJson.getJSONArray("profiles").put(localProfileJson)
    catalogJson.put("activeGatewayId", localId)
    store.write("gateway-catalog", catalogJson.toString())
    store.write("profile", localProfileJson.toString())
    store.write("identity.$localId", localPubKey)

    val restored = session.restore()
    assertEquals(localId, restored?.gatewayId)
    assertFalse(restored!!.isCloud)

    // Clear transient session state (as activate/pair does when switching to local)
    CloudRuntimeStatus.clearTransientSessionState()
    assertFalse(CloudRuntimeStatus.state.value.isWaking)
    assertFalse(CloudRuntimeStatus.state.value.insufficientCredits)

    // Cloud Account screen operations must still work while Local is active (including 401 refresh)!
    val refreshedBoot = session.refreshCloudBootstrap()
    assertNotNull(refreshedBoot)
    assertEquals(1, bootstrapCalls)
    assertEquals("acc-cloud-fresh", store.read("access.${cloudProfile.gatewayId}"))

    val companions = session.fetchCloudCompanionDevices()
    assertEquals(1, companionCalls)
    assertEquals(1, companions.size)
    assertEquals("MacBook", companions[0].displayName)

    session.setCloudCompanionPaused("mac-1", true)
    assertTrue(pauseToggled)

    // Removing the inactive Cloud profile must still reset CloudRuntimeStatus while keeping Local active
    val remaining = session.removeProfile(cloudProfile.gatewayId, skipCloudLogout = true)
    assertEquals(localId, remaining?.gatewayId)
    assertFalse(CloudRuntimeStatus.state.value.inviteRequired)
    assertNull(CloudRuntimeStatus.state.value.bootstrap)
  }

  @Test
  fun concurrentInactiveCloudOperationsSerializeOneShotRefreshToken() {
    val (ctx, store) = memoryStoreAndContext()
    val refreshCalls = java.util.concurrent.atomic.AtomicInteger(0)
    val startGate = java.util.concurrent.CountDownLatch(1)
    val refreshEntered = java.util.concurrent.CountDownLatch(1)
    val cloudClient = CloudAuthClient(
      transport = CloudHttpTransport { _, path, _, body, headers ->
        when {
          path == "/api/cloud/mobile/auth/refresh" -> {
            val attempt = refreshCalls.incrementAndGet()
            refreshEntered.countDown()
            Thread.sleep(60L)
            val sent = JSONObject(body ?: "{}").optString("refreshToken")
            if (attempt == 1 && sent == "ref-oneshot-1") {
              CloudHttpResponse(200, """{"accessToken":"acc-fresh-1","refreshToken":"ref-oneshot-2","expiresIn":3600}""")
            } else {
              CloudHttpResponse(401, """{"error":{"code":"invalid_refresh_token","message":"Replayed"}}""")
            }
          }
          path == "/api/cloud/bootstrap" && headers["Authorization"] == "Bearer acc-fresh-1" ->
            CloudHttpResponse(200, """{"user":{"id":"u1","email":"ada@example.com"},"cell":{"lifecycle":"online"}}""")
          path == "/api/cloud/companion/devices" && headers["Authorization"] == "Bearer acc-fresh-1" ->
            CloudHttpResponse(200, """{"ok":true,"online":[]}""")
          else ->
            CloudHttpResponse(401, """{"error":{"code":"unauthorized"}}""")
        }
      },
    )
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
      ): String = """{"status":"ok","version":"1.0.0"}"""
    }

    val session = GatewaySession(
      context = ctx,
      http = fakeHttp,
      identity = DeviceIdentity(),
      store = store,
      linkTransport = XopcLinkTransport(context = null, store = store),
      registerAsPrimary = false,
      cloudAuth = cloudClient,
      cloudWakeDelaysMs = longArrayOf(0L),
      transientRetryDelaysMs = longArrayOf(),
    )

    val expiredExp = System.currentTimeMillis() - 60_000L
    val cloudProfile = session.activateCloudSession(
      tokens = CloudTokens("acc-stale", "ref-oneshot-1", expiredExp, expiredExp + 86_400_000L),
      email = "ada@example.com",
    )

    // Switch active profile to a Local host so Cloud is inactive
    val localId = UUID.randomUUID().toString()
    val localPubKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    val localProfileJson = JSONObject()
      .put("gatewayId", localId)
      .put("name", "Office Mac")
      .put("gatewayPublicKey", localPubKey)
      .put("deviceId", UUID.randomUUID().toString())
      .put("activeRouteId", "r1")
      .put("kind", "self_hosted")
      .put(
        "routes",
        org.json.JSONArray().put(
          JSONObject().put("id", "r1").put("kind", "custom-https").put("url", "https://local.example.invalid"),
        ),
      )
    val catalogJson = JSONObject(store.read("gateway-catalog")!!)
    catalogJson.getJSONArray("profiles").put(localProfileJson)
    catalogJson.put("activeGatewayId", localId)
    store.write("gateway-catalog", catalogJson.toString())
    store.write("profile", localProfileJson.toString())
    store.write("identity.$localId", localPubKey)
    assertEquals(localId, session.restore()?.gatewayId)

    // Reset expired access token after activateCloudSession's initial bootstrap
    store.write("access.${cloudProfile.gatewayId}", "acc-stale")
    store.write("access-exp.${cloudProfile.gatewayId}", expiredExp.toString())
    store.write("refresh.${cloudProfile.gatewayId}", "ref-oneshot-1")

    val pool = java.util.concurrent.Executors.newFixedThreadPool(3)
    try {
      val f1 = pool.submit<CloudBootstrap?> {
        startGate.await()
        session.refreshCloudBootstrap()
      }
      val f2 = pool.submit<List<CloudCompanionDevice>> {
        startGate.await()
        session.fetchCloudCompanionDevices()
      }
      val f3 = pool.submit<GatewayProbe> {
        startGate.await()
        session.probeProfile(cloudProfile.gatewayId)
      }
      startGate.countDown()
      assertNotNull(f1.get())
      assertEquals(0, f2.get().size)
      assertEquals("ok", f3.get().status)
      assertEquals(1, refreshCalls.get())
      assertEquals("ref-oneshot-2", store.read("refresh.${cloudProfile.gatewayId}"))
    } finally {
      pool.shutdownNow()
    }
  }
}
