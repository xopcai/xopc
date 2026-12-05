FROM node:24.14.1-bookworm@sha256:80fc934952c8f1b2b4d39907af7211f8a9fff1a4c2cf673fb49099292c251cec

RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 install -y --no-install-recommends \
       adwaita-icon-theme at-spi2-core dbus-x11 fonts-crosextra-carlito libreoffice-gtk3 libreoffice-writer \
       openbox python3-flask python3-lxml python3-pyatspi python3-requests python3-venv python3-xlib \
       wmctrl x11-utils xauth xdg-utils xvfb \
    && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv --system-site-packages /opt/osworld-python \
    && /opt/osworld-python/bin/pip install --disable-pip-version-check --no-cache-dir PyAutoGUI==0.9.54 Pillow==10.1.0

RUN useradd --create-home --shell /bin/sh user
RUN apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 install -y --no-install-recommends python3-tk python3-numpy scrot \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 1777 /tmp/.X11-unix \
    && install -d -m 0700 -o user -g user /tmp/osworld-runtime
COPY --from=osworld-server --chown=user:user main.py pyxcursor.py screen_recording.py /home/user/server/
COPY --chmod=0555 start.sh /usr/local/bin/start-osworld-writer-lab
ENV DISPLAY=:99 XDG_SESSION_TYPE=x11 XDG_RUNTIME_DIR=/tmp/osworld-runtime XAUTHORITY=/tmp/osworld-runtime/Xauthority \
    SAL_USE_VCLPLUGIN=gtk3 PATH=/opt/osworld-python/bin:$PATH
WORKDIR /home/user/server
USER user
ENTRYPOINT ["dbus-run-session", "--", "/usr/local/bin/start-osworld-writer-lab"]
