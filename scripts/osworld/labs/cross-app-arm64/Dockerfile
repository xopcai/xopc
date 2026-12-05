ARG DESKTOP_LAB=xopc-osworld-arm-vlc-shortcut-lab
FROM ${DESKTOP_LAB}

USER root
RUN apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 install -y --no-install-recommends \
       gimp libreoffice-calc libreoffice-impress thunar-archive-plugin xarchiver zip \
    && rm -rf /var/lib/apt/lists/*
USER user
