package ai.xopc.mobile.gateway

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserInteractionModelsTest {
  private val conversationId = "11111111-1111-1111-1111-111111111111"
  private val idempotencyKey = "22222222-2222-2222-2222-222222222222"

  private fun sampleFormJson(
    formId: String = "bform_1",
    revision: Int = 1,
    status: String = "init",
    mode: String = "selection",
  ): String = """
    {
      "formId": "$formId",
      "conversationId": "$conversationId",
      "runId": "run-1",
      "toolCallId": "call-1",
      "revision": $revision,
      "title": "登录 12306",
      "message": "请选择要填入的账号",
      "siteOrigin": "https://kyfw.12306.cn",
      "siteHost": "kyfw.12306.cn",
      "category": "credential",
      "mode": "$mode",
      "status": "$status",
      "saveOffered": true,
      "pickedSummary": [
        { "label": "账号", "hint": "a***@example.com", "detail": "kyfw.12306.cn" }
      ],
      "expiresAt": 9000000,
      "createdAt": 1000,
      "updatedAt": 2000
    }
  """.trimIndent()

  private fun sampleTakeoverJson(
    assistanceId: String = "wait-1",
    revision: Int = 1,
    phase: String = "pending",
  ): String = """
    {
      "assistanceId": "$assistanceId",
      "conversationId": "$conversationId",
      "runId": "run-1",
      "toolCallId": "call-2",
      "revision": $revision,
      "kind": "payment",
      "title": "确认支付订单",
      "message": "请核对金额后完成支付",
      "amountText": "¥553.00",
      "phase": "$phase",
      "site": "kyfw.12306.cn",
      "url": "https://kyfw.12306.cn/pay",
      "driver": "playwright",
      "browserSessionId": "bsess-1",
      "expiresAt": 9000000,
      "createdAt": 1000,
      "updatedAt": 2000
    }
  """.trimIndent()

  @Test
  fun parsesInteractionsFormsTakeoversAndStartData() {
    val raw = """
      {
        "ok": true,
        "payload": {
          "inputForms": [${sampleFormJson()}],
          "takeovers": [${sampleTakeoverJson()}]
        }
      }
    """.trimIndent()
    val payload = parseConversationBrowserInteractionsPayload(raw)
    assertEquals(1, payload.inputForms.size)
    assertEquals(1, payload.takeovers.size)

    val form = payload.inputForms[0]
    assertEquals("bform_1", form.formId)
    assertEquals("kyfw.12306.cn", form.siteHost)
    assertTrue(form.isInit)
    assertTrue(form.isCredential)
    assertEquals("a***@example.com", form.pickedSummary[0].hint)

    val takeover = payload.takeovers[0]
    assertEquals("wait-1", takeover.assistanceId)
    assertEquals("¥553.00", takeover.amountText)
    assertTrue(takeover.isPayment)
    assertFalse(takeover.isTerminal)

    val startData = parseBrowserInputFormStartData(
      JSONObject(
        """
        {
          "formId": "bform_1",
          "revision": 1,
          "title": "填写收件信息",
          "siteOrigin": "https://shop.example.com",
          "siteHost": "shop.example.com",
          "category": "personal_info",
          "mode": "selection",
          "saveOffered": true,
          "sensitiveOrigin": false,
          "expiresAt": 9000000,
          "fields": [
            { "key": "name", "purpose": "name", "control": "text", "label": "姓名", "required": true },
            { "key": "phone", "purpose": "phone", "control": "text", "label": "手机号", "required": true, "keyboard": "phone" }
          ],
          "savedAccounts": [
            { "itemId": "login-1", "revision": 2, "label": "个人号", "hint": "138****8000", "hasTotp": true, "policy": "ask" }
          ],
          "vaultCredentials": [
            { "itemId": "cred-1", "revision": 3, "title": "公司邮箱", "accountHint": "a***@corp.cn", "website": "mail.corp.cn", "owner": "本人", "hasTotp": false }
          ],
          "selectionPages": [
            {
              "pageId": "name",
              "purpose": "name",
              "prompt": "请选择收件人姓名",
              "otherLabel": "填写其他姓名",
              "fieldKeys": ["name"],
              "options": [
                { "optionId": "vault:pi-1:r1", "hint": "张*", "detail": "本人" }
              ],
              "staged": { "optionId": "staged.1", "hint": "李*", "staged": true }
            }
          ]
        }
        """.trimIndent(),
      ),
    )
    assertNotNull(startData)
    assertEquals(2, startData!!.fields.size)
    assertEquals(1, startData.savedAccounts.size)
    assertTrue(startData.savedAccounts[0].hasTotp)
    assertEquals(1, startData.vaultCredentials.size)
    assertEquals("cred-1", startData.vaultCredentials[0].itemId)
    assertEquals(1, startData.selectionPages.size)
    assertEquals("staged.1", startData.selectionPages[0].staged?.optionId)
  }

  @Test
  fun revisionGuardedUpsertsIgnoreStaleRevisions() {
    val formV2 = parseBrowserInputFormView(JSONObject(sampleFormJson(revision = 2, status = "filled")))!!
    val formV1 = parseBrowserInputFormView(JSONObject(sampleFormJson(revision = 1, status = "init")))!!
    val formV3 = parseBrowserInputFormView(JSONObject(sampleFormJson(revision = 3, status = "expired")))!!

    val listAfterV2 = upsertBrowserInputForm(emptyList(), formV2)
    assertEquals(1, listAfterV2.size)
    assertEquals("filled", listAfterV2[0].status)

    val listAfterStaleV1 = upsertBrowserInputForm(listAfterV2, formV1)
    assertEquals(2, listAfterStaleV1[0].revision)
    assertEquals("filled", listAfterStaleV1[0].status)

    val listAfterV3 = upsertBrowserInputForm(listAfterStaleV1, formV3)
    assertEquals(3, listAfterV3[0].revision)
    assertEquals("expired", listAfterV3[0].status)

    val tkV2 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 2, phase = "controlling")))!!
    val tkV1 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 1, phase = "pending")))!!
    val tkV3 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 3, phase = "completed")))!!

    val tkList = upsertBrowserTakeover(upsertBrowserTakeover(emptyList(), tkV2), tkV1)
    assertEquals(2, tkList[0].revision)
    assertEquals("controlling", tkList[0].phase)

    val tkCompleted = upsertBrowserTakeover(tkList, tkV3)
    assertEquals(3, tkCompleted[0].revision)
    assertTrue(tkCompleted[0].isTerminal)
  }

  @Test
  fun upsertBrowserTakeoverDoesNotRegressCompletedToNonTerminal() {
    val completedV3 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 3, phase = "completed")))!!
    val controllingV4 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 4, phase = "controlling")))!!
    val inProgressV4 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 4, phase = "in_progress")))!!
    val pendingV5 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 5, phase = "pending")))!!
    val completedV4 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 4, phase = "completed")))!!
    val expiredV5 = parseBrowserTakeoverView(JSONObject(sampleTakeoverJson(revision = 5, phase = "expired")))!!

    val initial = upsertBrowserTakeover(emptyList(), completedV3)

    val afterControlling = upsertBrowserTakeover(initial, controllingV4)
    assertEquals(3, afterControlling[0].revision)
    assertEquals("completed", afterControlling[0].phase)

    val afterInProgress = upsertBrowserTakeover(afterControlling, inProgressV4)
    assertEquals(3, afterInProgress[0].revision)
    assertEquals("completed", afterInProgress[0].phase)

    val afterPending = upsertBrowserTakeover(afterInProgress, pendingV5)
    assertEquals(3, afterPending[0].revision)
    assertEquals("completed", afterPending[0].phase)

    val afterCompletedV4 = upsertBrowserTakeover(afterPending, completedV4)
    assertEquals(4, afterCompletedV4[0].revision)
    assertEquals("completed", afterCompletedV4[0].phase)

    val afterExpiredV5 = upsertBrowserTakeover(afterCompletedV4, expiredV5)
    assertEquals(5, afterExpiredV5[0].revision)
    assertEquals("expired", afterExpiredV5[0].phase)
  }

  @Test
  fun validatesFieldValuesMatchingGatewayContract() {
    val passField = BrowserInputFieldDefinition("pw", "password", "secret", "Password", required = true)
    assertTrue(validateBrowserInputFieldValue(passField, "   ").ok)
    assertEquals("required", validateBrowserInputFieldValue(passField, "").code)
    assertEquals("invalid_chars", validateBrowserInputFieldValue(passField, "abc\u0000def").code)

    val nameField = BrowserInputFieldDefinition("name", "name", "text", "Name", required = true, maxLength = 5)
    assertEquals("required", validateBrowserInputFieldValue(nameField, "   ").code)
    assertEquals("value_too_long", validateBrowserInputFieldValue(nameField, "123456").code)
    assertTrue(validateBrowserInputFieldValue(nameField, "Alice").ok)

    val optionalField = BrowserInputFieldDefinition("note", "custom", "text", "Note", required = false)
    assertTrue(validateBrowserInputFieldValue(optionalField, "   ").ok)

    val emailField = BrowserInputFieldDefinition("mail", "email", "text", "Email", required = true)
    assertTrue(validateBrowserInputFieldValue(emailField, "user@example.com").ok)
    assertEquals("invalid_email", validateBrowserInputFieldValue(emailField, " user@example.com ").code)
    assertEquals("invalid_email", validateBrowserInputFieldValue(emailField, "user@bad..example.com").code)
    assertEquals("invalid_email", validateBrowserInputFieldValue(emailField, "user@.example.com").code)

    val dateField = BrowserInputFieldDefinition("dob", "date", "date", "Date", required = true)
    assertTrue(validateBrowserInputFieldValue(dateField, "2026-04-15").ok)
    assertEquals("invalid_date", validateBrowserInputFieldValue(dateField, "2026/04/15").code)
    assertEquals("invalid_date", validateBrowserInputFieldValue(dateField, "2026-13-01").code)

    val choiceField = BrowserInputFieldDefinition(
      "seat",
      "choice",
      "choice",
      "Seat",
      required = true,
      options = listOf("二等座", "一等座"),
    )
    assertTrue(validateBrowserInputFieldValue(choiceField, "二等座").ok)
    assertEquals("invalid_choice", validateBrowserInputFieldValue(choiceField, "商务座").code)
  }

  @Test
  fun encodesSubmitPayloadsAndRedactsSecretValuesInToString() {
    val direct = BrowserInputSubmitPayload.Direct(
      values = mapOf("account" to "alice", "password" to "SuperSecret!99"),
      saveToVault = true,
    )
    val directJson = direct.toJson()
    assertEquals("direct", directJson.getString("mode"))
    assertEquals("SuperSecret!99", directJson.getJSONObject("values").getString("password"))
    assertTrue(directJson.getBoolean("saveToVault"))
    assertFalse(direct.toString().contains("SuperSecret!99"))
    assertFalse(direct.toString().contains("alice"))

    val saved = BrowserInputSubmitPayload.Saved("login-1", expectedRevision = 2, isTotp = true)
    val savedJson = saved.toJson()
    assertEquals("saved", savedJson.getString("mode"))
    assertEquals("login-1", savedJson.getString("itemId"))
    assertEquals(2, savedJson.getInt("expectedRevision"))
    assertTrue(savedJson.getBoolean("isTotp"))

    val bind = BrowserInputSubmitPayload.BindCredential("cred-7", expectedRevision = 4)
    val bindJson = bind.toJson()
    assertEquals("bind_credential", bindJson.getString("mode"))
    assertEquals("cred-7", bindJson.getString("credentialId"))
    assertEquals(4, bindJson.getInt("expectedRevision"))

    val selections = BrowserInputSubmitPayload.Selections(
      listOf(BrowserInputSelectionChoice("phone", "vault:pi-1:r1")),
    )
    val selJson = selections.toJson()
    assertEquals("selections", selJson.getString("mode"))
    assertEquals("phone", selJson.getJSONArray("selections").getJSONObject(0).getString("pageId"))
  }

  @Test
  fun httpWrappersSendExpectedPathsPayloadsAndIdempotencyKeyHeader() {
    var getCalled = false
    val draftPayload = listBrowserInteractionsWith(conversationId, isDraft = { true }) {
      getCalled = true
      "{}"
    }
    assertFalse(getCalled)
    assertTrue(draftPayload.inputForms.isEmpty())

    var capturedPath = ""
    val listed = listBrowserInteractionsWith(conversationId, isDraft = { false }) { path ->
      capturedPath = path
      """{"ok":true,"payload":{"inputForms":[${sampleFormJson()}],"takeovers":[${sampleTakeoverJson()}]}}"""
    }
    assertEquals("/api/browser/conversations/$conversationId/interactions", capturedPath)
    assertEquals(1, listed.inputForms.size)
    assertEquals(1, listed.takeovers.size)

    var stagePath = ""
    var stageBody = ""
    val staged = stageBrowserInputFormPageWith(
      formId = "bform_1",
      pageId = "phone",
      values = mapOf("phone" to "13800138000"),
      saveToVault = true,
    ) { path, method, body ->
      assertEquals("POST", method)
      stagePath = path
      stageBody = body
      """{"ok":true,"payload":{"pageId":"phone","optionId":"staged.1","hint":"138****8000"}}"""
    }
    assertEquals("/api/browser/input-forms/bform_1/stage", stagePath)
    assertEquals("phone", JSONObject(stageBody).getString("pageId"))
    assertEquals("staged.1", staged.optionId)

    var submitHeaders: Map<String, String> = emptyMap()
    val submitted = submitBrowserInputFormWith(
      formId = "bform_1",
      payload = BrowserInputSubmitPayload.Saved("login-1", expectedRevision = 2),
      idempotencyKey = idempotencyKey,
    ) { path, method, _, headers ->
      assertEquals("/api/browser/input-forms/bform_1/submit", path)
      assertEquals("POST", method)
      submitHeaders = headers
      """{"ok":true,"payload":{"state":"submitted","view":${sampleFormJson(revision = 2, status = "filled")},"fields":[{"key":"account","status":"filled"}]}}"""
    }
    assertEquals(idempotencyKey, submitHeaders["Idempotency-Key"])
    assertEquals("submitted", submitted.state)
    assertEquals("filled", submitted.view.status)

    val opened = openBrowserTakeoverWith("wait-1", conversationId, autoAcquireControl = false) { path, method, body ->
      assertEquals("/api/browser/takeover/wait-1/open", path)
      assertEquals("POST", method)
      assertFalse(JSONObject(body).getBoolean("autoAcquireControl"))
      """{"ok":true,"payload":{"takeover":${sampleTakeoverJson(revision = 2, phase = "controlling")}}}"""
    }
    assertEquals("controlling", opened.phase)

    val dismissedNull = dismissBrowserTakeoverWith("wait-1", conversationId) { path, _, _ ->
      assertEquals("/api/browser/takeover/wait-1/dismiss", path)
      """{"ok":true,"payload":{"takeover":null}}"""
    }
    assertNull(dismissedNull)

    val completed = completeBrowserTakeoverWith("wait-1", conversationId) { path, _, _ ->
      assertEquals("/api/browser/takeover/wait-1/complete", path)
      """{"ok":true,"payload":{"takeover":${sampleTakeoverJson(revision = 3, phase = "completed")}}}"""
    }
    assertEquals("completed", completed.phase)

    val mappedErr = assertThrows(BrowserInteractionApiException::class.java) {
      submitBrowserInputFormWith(
        formId = "bform_1",
        payload = BrowserInputSubmitPayload.Direct(mapOf("email" to "bad")),
        idempotencyKey = idempotencyKey,
      ) { _, _, _, _ ->
        throw GatewayHttpException(
          status = 400,
          code = "INVALID_VALUES",
          detail = null,
          body = """{"ok":false,"code":"INVALID_VALUES","fieldKey":"email","error":"Enter a valid email address."}""",
        )
      }
    }
    assertEquals(400, mappedErr.status)
    assertEquals("INVALID_VALUES", mappedErr.serverCode)
    assertEquals("email", mappedErr.fieldKey)
    assertEquals("Enter a valid email address.", mappedErr.message)
  }

  @Test
  fun parsesUnifiedVaultItemsPayload() {
    val payload = parseBrowserVaultItemsPayload(
      JSONObject(
        """
        {
          "logins": [
            {"id":"l1","label":"GitHub","usernameHint":"a***","hasTotp":true,"origin":"https://github.com","policy":"ask","sensitiveOrigin":false}
          ],
          "credentials": [
            {"id":"c1","revision":2,"title":"公司邮箱","owner":"本人","accountHint":"a***@corp.cn","website":"mail.corp.cn","boundOrigin":null,"hasPassword":true,"hasTotp":false,"createdAt":100,"updatedAt":200}
          ],
          "personalInfo": [
            {"id":"p1","revision":1,"detailKind":"phone","fieldLabel":"常用手机","owner":"本人","valueHint":"138****8000","createdAt":100,"updatedAt":200}
          ],
          "canManage": true,
          "keyProtection": {"backend":"os_keychain","detail":"Keychain"}
        }
        """.trimIndent(),
      ),
    )
    assertTrue(payload.canManage)
    assertEquals(1, payload.logins.size)
    assertEquals(1, payload.credentials.size)
    assertEquals("公司邮箱", payload.credentials[0].title)
    assertNull(payload.credentials[0].boundOrigin)
    assertEquals(1, payload.personalInfo.size)
    assertEquals("phone", payload.personalInfo[0].detailKind)
    assertEquals("138****8000", payload.personalInfo[0].valueHint)
  }
}
