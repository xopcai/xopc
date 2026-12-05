ARG WRITER_LAB=xopc-osworld-arm-writer-lab
FROM ${WRITER_LAB}

USER root
RUN apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 install -y --no-install-recommends \
       thunar tint2 vlc xdg-user-dirs \
    && rm -rf /var/lib/apt/lists/*
COPY tint2rc /etc/xdg/osworld-tint2rc
COPY --chmod=0555 start.sh /usr/local/bin/start-osworld-vlc-lab
ENV QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1
USER user
ENTRYPOINT ["dbus-run-session", "--", "/usr/local/bin/start-osworld-vlc-lab"]
