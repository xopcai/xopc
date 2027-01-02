package ai.xopc.mobile.ui.main

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CompanionJobsTest {
  @Test
  fun localNonExecutableDesktopIsNotShown() {
    val localDesktop = JSONObject()
      .put("kind", "desktop")
      .put("displayName", "xopc Desktop")
      .put("capabilities", JSONArray())
      .put("workspaces", JSONArray())
    assertFalse(isExecutableDesktopDevice(localDesktop))
    assertFalse(shouldShowExecutionControl(true, listOf(localDesktop), JSONObject(), emptyList()))
  }

  @Test
  fun cloudSandboxAloneIsNotShownWithoutExecutableDesktopOrJob() {
    val sandbox = JSONObject()
      .put("kind", "sandbox")
      .put("displayName", "Cloud Workspace")
      .put("capabilities", JSONArray(listOf("read", "edit", "exec")))
      .put("workspaces", JSONArray())
    assertFalse(shouldShowExecutionControl(true, listOf(sandbox), JSONObject(), emptyList()))
  }

  @Test
  fun executableDesktopOrPinnedTargetOrJobShowsControl() {
    val companionDesktop = JSONObject()
      .put("kind", "desktop")
      .put("displayName", "MacBook Pro")
      .put("capabilities", JSONArray(listOf("read", "coding_agent")))
      .put("workspaces", JSONArray())
    assertTrue(isExecutableDesktopDevice(companionDesktop))
    assertTrue(shouldShowExecutionControl(true, listOf(companionDesktop), JSONObject(), emptyList()))
    assertFalse(shouldShowExecutionControl(false, listOf(companionDesktop), JSONObject(), emptyList()))
    assertTrue(shouldShowExecutionControl(true, emptyList(), JSONObject().put("endpointId", "mac:ep"), emptyList()))
    assertFalse(shouldShowExecutionControl(true, emptyList(), JSONObject().put("endpointId", JSONObject.NULL), emptyList()))
    assertTrue(shouldShowExecutionControl(true, emptyList(), JSONObject(), listOf(JSONObject().put("jobId", "job-1"))))
  }
}
