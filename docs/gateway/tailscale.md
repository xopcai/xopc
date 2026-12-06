# Access with Tailscale

Tailscale Serve lets devices in your Tailnet reach a Gateway that remains bound to the local computer. It is the recommended remote-access method for personal devices.

## Set up

In the gateway console, open **Settings → Remote access → Tailscale Serve**:

1. Check the detected status. Detection runs on the gateway host, which may differ from the computer running your browser.
2. If Tailscale is already installed, do not reinstall it. Open the Tailscale app on Windows or macOS, sign in, and connect. On Linux, start `tailscaled` and run `sudo tailscale up`, then follow the terminal's login instructions. Ask your network administrator if device approval is required.
3. Click **Check again**. Once connected, click **Enable Serve**. If Tailscale requests HTTPS authorization, complete its setup in the Tailscale admin console and retry. See the [official Serve guide](https://tailscale.com/docs/features/tailscale-serve).
4. Copy or open the HTTPS URL. Connect the other device to the same Tailscale network with permission to access the gateway, and use your gateway token to sign in.

Windows detection includes Program Files installations and PATH; Linux includes standard binary directories, Snap, and PATH; macOS includes Homebrew, the Tailscale app, and PATH. After a new installation, **Check again** first; restart the gateway if its environment still contains an old PATH. For containerized gateways, the CLI and Tailscale service must be available inside the gateway's environment.

The console controls the current gateway process. To enable Serve automatically on future starts, configure `gateway.tailscale.mode` as `serve` (and keep `gateway.bind` as `loopback`) or use the CLI flag below.

### CLI setup

1. Install and sign in to Tailscale on the Gateway host and client device.
2. Confirm both devices appear in the same Tailnet.
3. Generate a Gateway token.
4. Start:

```bash
xopc gateway --tailscale serve --tailscale-reset-on-exit
```

5. Connect with the Tailscale HTTPS address shown by the command and the Gateway token.

Check status:

```bash
xopc tailscale status
xopc gateway health
```

## Serve or Funnel?

**Serve** is limited to Tailnet devices and suits normal personal access. **Funnel** creates a public entry point and is much higher risk; do not use it unless you specifically need a public service and have configured strong authentication.

## Troubleshooting

- Confirm host and client are signed in to the intended Tailnet.
- Check Tailscale DNS, ACLs, and device status.
- Keep the Gateway on loopback and use a valid token.
- Disable another auto-starting tunnel if it conflicts with Tailscale exposure.

See [Remote access](../remote-access.md) for the complete security checklist.
