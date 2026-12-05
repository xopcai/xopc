#!/bin/sh
set -eu

# The upstream setup opens the file manager through this session bus path.
case "$DBUS_SESSION_BUS_ADDRESS" in
    unix:path=*)
        address=${DBUS_SESSION_BUS_ADDRESS#unix:path=}
        socket=${address%%,*}
        test -S "$socket"
        ln -s "$socket" /run/user/1000/bus
        ;;
esac
xdg-mime default thunar.desktop inode/directory

# A running file-manager service lets the upstream synchronous xdg-open return.
(
    for attempt in $(seq 1 30); do
        if xdpyinfo >/dev/null 2>&1; then
            exec thunar --daemon
        fi
        sleep 1
    done
) >/tmp/osworld-thunar.log 2>&1 &

exec /usr/local/bin/start-osworld-writer-lab
