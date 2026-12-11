# qwe/sandbox — obraz piaskownicy dla poleceń sima: node + python + git + podstawowe narzędzia, user bez roota.
# Kontener startuje z niego `qwe-sandboxd` (apps/sandbox): jeden na rozmowę, folder plików rozmowy jako /workspace.
#
# Build (kontekst = folder docker/):
#   qwe sandbox build      albo      docker build -f docker/sandbox.Dockerfile -t qwe/sandbox:1 docker

ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends bash ca-certificates curl git jq less procps python3 python3-pip python3-venv ripgrep unzip zip \
 && rm -rf /var/lib/apt/lists/* \
 && ln -sf /usr/bin/python3 /usr/local/bin/python \
 && usermod -l sandbox -d /home/sandbox node && groupmod -n sandbox node \
 && mkdir -p /workspace /runs /home/sandbox && chown 1000:1000 /workspace /runs /home/sandbox

COPY sandbox-run.sh /usr/local/bin/qwe-run
RUN chmod 755 /usr/local/bin/qwe-run

ENV HOME=/home/sandbox \
    LANG=C.UTF-8 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    npm_config_update_notifier=false

USER 1000:1000
WORKDIR /workspace
CMD ["sleep", "infinity"]
