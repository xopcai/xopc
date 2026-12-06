package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Test

class ApprovalPolicySummaryTest {
  @Test
  fun formatsLocalizedApprovalTierPlanModeAndGrantCount() {
    assertEquals("谨慎确认", formatApprovalPolicySummary("ask", "default", 0, isZh = true))
    assertEquals("替我审批 · 2 项已记住", formatApprovalPolicySummary("auto", "default", 2, isZh = true))
    assertEquals("完全放行", formatApprovalPolicySummary("full", "default", 0, isZh = true))
    assertEquals("只读规划", formatApprovalPolicySummary("full", "plan", 0, isZh = true))
    assertEquals("Approve for me · 1 remembered", formatApprovalPolicySummary("auto", "default", 1, isZh = false))
    assertEquals("Plan", formatApprovalPolicySummary("ask", "plan", 0, isZh = false))
  }
}
