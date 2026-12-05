ARG WRITER_LAB=xopc-osworld-arm-writer-lab
FROM ${WRITER_LAB}

USER root
COPY --from=vscode-package /code.deb /tmp/osworld-code.deb
RUN printf '%s  %s\n' '80ec721ed5aacc13b45863e911b7263f2b417a95162be7899a6700442a721576' /tmp/osworld-code.deb | sha256sum -c - \
    && printf '%s\n' 'code code/add-microsoft-repo boolean false' | debconf-set-selections \
    && apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 update \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::https::Timeout=25 install -y --no-install-recommends /tmp/osworld-code.deb \
    && rm -rf /var/lib/apt/lists/* /tmp/osworld-code.deb
COPY --chmod=0555 code /usr/local/bin/code
USER user
