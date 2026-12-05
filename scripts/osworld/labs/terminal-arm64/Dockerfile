ARG WRITER_LAB=xopc-osworld-arm-writer-lab
FROM ${WRITER_LAB}

USER root
RUN apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 install -y --no-install-recommends \
       gnome-terminal thunar \
    && install -d -o user -g user -m 0700 /run/user/1000 \
    && sed -i 's|exo-open --working-directory %f --launch TerminalEmulator|gnome-terminal --working-directory %f|' /etc/xdg/Thunar/uca.xml \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=0555 start.sh /usr/local/bin/start-osworld-terminal-lab
ENV LANG=C.UTF-8
USER user
ENTRYPOINT ["dbus-run-session", "--", "/usr/local/bin/start-osworld-terminal-lab"]
