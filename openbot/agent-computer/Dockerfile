# The Bot's computer installs only the Playwright browser it launches.
#
# The image tag and Playwright dependency must be pinned to the same exact version. Bump both or
# neither.
FROM node:24.18.1-bookworm-slim AS node-toolchain
FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS bun-toolchain

FROM ubuntu:24.04

# The Bun image digest pins the amd64/arm64 release bytes, including if its tag changes.
ARG PLAYWRIGHT_VERSION=1.62.1
ENV BUN_INSTALL=/usr/local
ENV PATH="/usr/local/bin:${PATH}"
ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=node-toolchain /usr/local /usr/local
COPY --from=bun-toolchain /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip xz-utils \
  && ln -s bun /usr/local/bin/bunx \
  && bunx --bun "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
  && rm -rf /root/.cache /tmp/* /var/lib/apt/lists/*

RUN apt-get update && apt-get install -y --no-install-recommends \
      git python-is-python3 python3 python3-venv strace ffmpeg \
      poppler-utils libreoffice-writer libreoffice-calc libreoffice-impress \
      fonts-dejavu-core fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

COPY agent-computer/office-requirements.txt /opt/office-requirements.txt
RUN python3 -m venv /opt/openduet-office \
  && /opt/openduet-office/bin/pip install --no-cache-dir -r /opt/office-requirements.txt
ENV PATH="/opt/openduet-office/bin:${PATH}"

ARG INSTALL_REEL_AUDIO=false
COPY agent-computer/reel-audio-requirements.txt /opt/reel-audio-requirements.txt
RUN if [ "$INSTALL_REEL_AUDIO" = true ]; then \
      python3 -m venv /opt/openduet-reels-v1 \
      && /opt/openduet-reels-v1/bin/pip install --no-cache-dir -r /opt/reel-audio-requirements.txt \
      && /opt/openduet-reels-v1/bin/python -c "from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-base', revision='ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66', local_dir='/opt/openduet-reel-whisper-base', allow_patterns=['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'])" \
      && echo 'd01c3014881c9c6f3133c182f3d2887eb6ca1c789a7538c5c007196857a0a6a9  /opt/openduet-reel-whisper-base/model.bin' | sha256sum -c -; \
    fi

WORKDIR /app
# The lockfile as well as the manifest: `--frozen-lockfile` with no lockfile present resolves afresh
# and exits 0, so the file has to be here for the flag to mean anything.
COPY agent-computer/package.json agent-computer/bun.lock ./
RUN bun install --frozen-lockfile

COPY agent-computer/src ./src
# Runtime helpers resolve from /app/src to /shared in this independent deployable.
COPY shared/browser-viewport.ts shared/file-download.ts shared/file-read.ts shared/file-list.ts /shared/

# Durable working directory. Bot-produced files that must survive replacement live here.
RUN mkdir -p /workspace
ENV WORKSPACE_DIR=/workspace

# Use GitHub's signed package repository for device authorization support.
RUN install -d -m 0755 /etc/apt/keyrings \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && echo "6084d5d7bd8e288441e0e94fc6275570895da18e6751f70f057485dc2d1a811b  /etc/apt/keyrings/githubcli-archive-keyring.gpg" | sha256sum -c - \
  && printf '%s\n' "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends gh \
  && rm -rf /var/lib/apt/lists/*

ENV PORT=4100
EXPOSE 4100
# Readiness is exposed through Docker health so the supervisor need not know the network route.
HEALTHCHECK --interval=2s --timeout=3s --start-period=2s --retries=30 \
  CMD bun -e "const r = await fetch('http://localhost:4100/health'); process.exit(r.ok ? 0 : 1)"

CMD ["bun", "src/index.ts"]
