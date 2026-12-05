#!/bin/sh
set -eu

mkdir -p "$HOME/Desktop" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"
touch "$XAUTHORITY"
xauth add "$DISPLAY" . "$(mcookie)"
Xvfb "$DISPLAY" -screen 0 1920x1080x24 -noreset -nolisten tcp -auth "$XAUTHORITY" &
ready=0
for attempt in $(seq 1 30); do
    if xdpyinfo >/dev/null 2>&1; then
        ready=1
        break
    fi
    sleep 1
done
test "$ready" -eq 1
openbox >/tmp/osworld-openbox.log 2>&1 &
xdg-mime default libreoffice-writer.desktop application/vnd.openxmlformats-officedocument.wordprocessingml.document
exec python -c 'from main import app; app.run(host="0.0.0.0", port=5000, debug=False, threaded=False)'
