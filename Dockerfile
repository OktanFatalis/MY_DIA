FROM rust:1-bookworm AS build
WORKDIR /src
# nasm — для быстрого кодирования AV1 (AVIF)
RUN apt-get update && apt-get install -y --no-install-recommends nasm && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN useradd --uid 1000 --create-home mydia && mkdir /data && chown mydia /data
# Claude Code внутри ноды (около 250 МБ). Без него: --build-arg WITH_CLAUDE=0. Вход: docker compose exec -it mydia claude
ARG WITH_CLAUDE=1
RUN [ "$WITH_CLAUDE" != 1 ] || su mydia -c "curl -fsSL https://claude.ai/install.sh | bash"
WORKDIR /app
COPY --from=build /src/target/release/MY_DIA /usr/local/bin/mydia
COPY static ./static
COPY config.toml ./
USER mydia
# Вход Claude Code хранится в томе с данными и переживает обновления.
ENV MYDIA_DATA=/data MYDIA_SPACES=/data/spaces MYDIA_BIND=0.0.0.0 CLAUDE_CONFIG_DIR=/data/claude DISABLE_AUTOUPDATER=1 PATH=/home/mydia/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
EXPOSE 8090 8095
CMD ["mydia"]
