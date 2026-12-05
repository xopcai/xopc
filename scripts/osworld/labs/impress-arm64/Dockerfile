ARG WRITER_LAB=xopc-osworld-arm-writer-lab
FROM ${WRITER_LAB}

USER root
RUN apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 install -y --no-install-recommends libreoffice-impress \
    && rm -rf /var/lib/apt/lists/*
USER user
