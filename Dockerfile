FROM rust:1-bookworm AS build
WORKDIR /src
# nasm — для быстрого кодирования AV1 (AVIF)
RUN apt-get update && apt-get install -y --no-install-recommends nasm && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/target/release/MY_DIA /usr/local/bin/mydia
COPY static ./static
COPY config.toml ./
RUN useradd --uid 1000 --create-home mydia && mkdir /data && chown mydia /data
USER mydia
ENV MYDIA_DATA=/data MYDIA_BIND=0.0.0.0
EXPOSE 8090 8095
CMD ["mydia"]
