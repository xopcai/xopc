# Signed Electron → HarmonyOS media probe

The probe publishes only the AppKit color fixture that it starts. It is a transport
and presentation diagnostic. The phone uses its system browser and signaling
travels through the HDC USB reverse port. Native xopc Link pairing, the app's ArkWeb
surface, native driver input and Agent execution need their own acceptance run.

Run from the repository root with an available Developer ID Application signing
identity. To use an already authorized Screen Recording identity, set
`XOPC_MEDIA_PROBE_BUNDLE_ID` to that app ID. The script builds the probe in a
disposable directory and verifies its signature before launch.

```sh
XOPC_MEDIA_PROBE_SIGN_IDENTITY='Developer ID Application: …' \
XOPC_MEDIA_PROBE_SOFTWARE=1 \
node scripts/computer-takeover-media/run.mjs
hdc rport tcp:47383 tcp:47383
```

Open the local URL printed by the probe, with its one-time fragment, on the phone.
Select **Measure 30 clicks** once video and control are ready. The probe reports
H.264, selected ICE candidates, visible resolution, first-frame delay, thirty
request-to-fixture-update samples and acknowledged DataChannel commands. The
samples use the same phone clock and the frame callback. Optical display latency
and touch sampling before the handler are outside this measurement.

For forced TURN, set `XOPC_MEDIA_PROBE_MODE=relay`, plus
`XOPC_MEDIA_PROBE_TURN` to a TURN URI reachable from both endpoints, with
`XOPC_MEDIA_PROBE_TURN_USER` and `XOPC_MEDIA_PROBE_TURN_PASSWORD` from an isolated
test relay. The probe requires two relay candidates before reporting a pass.

## Physical-device baseline

2026-12-09, HBN-AL00 with HarmonyOS API 26. Electron 45 Developer ID probe,
software H.264, 640 × 392, 30 acknowledged actions per route.

| Path | First frame | Action to presented update P50 | P95 | Max |
| --- | ---: | ---: | ---: | ---: |
| LAN direct, host ↔ prflx | 726 ms | 131.3 ms | 157.9 ms | 202.3 ms |
| Local coturn, relay ↔ relay | 552 ms | 115.3 ms | 166.2 ms | 170.7 ms |

These are single-session LAN probes. They used a moving marker in the fixture
to stimulate fresh frames and do not establish static-window startup reliability,
hardware-encoding performance or public relay performance.

A separate run with Chromium's default encoding path negotiated H.264 and
exchanged a bidirectional control probe but had zero encoded video frames at the
three-second sender sample. The baseline above explicitly disabled accelerated
video encoding. Treat default-encoder first-frame reliability as unresolved.
