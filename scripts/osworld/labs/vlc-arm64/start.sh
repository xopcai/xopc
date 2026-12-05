#!/bin/sh
set -eu

if [ "${OSWORLD_VLC_PANEL:-0}" = 1 ]; then
    (
        for attempt in $(seq 1 30); do
            if xdpyinfo >/dev/null 2>&1; then
                exec tint2 -c /etc/xdg/osworld-tint2rc
            fi
            sleep 1
        done
    ) >/tmp/osworld-tint2.log 2>&1 &
fi

exec /usr/local/bin/start-osworld-writer-lab
