# Browser acceptance

Confirm the intended Chrome with the user. Explain that the Gateway will open an independent
demo tab, read a marker, click a test button, enter a generated sample without submitting,
and close the demo. No other tabs are part of this test.

Use xopc_use in browser_setup mode with begin_verification {setupId, endpointId, expectedRevision}.
Read verification_report {setupId}. Only a completed, non-stale report with configured, read,
clicked, filled and released all true proves success. A connected extension alone proves less.
For normal browsing after setup, use browser({code}) within the Agent's permissions.

If the test stopped or expired, inspect the stored report and use browser_setup release for
any outstanding demo before rechecking. Report partial checks and uncertain cleanup. Never
retry a cancelled test without a new user request or operate another page as a substitute.
