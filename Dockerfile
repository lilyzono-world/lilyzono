FROM rust:1.96-slim-bookworm AS web-build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY server/src ./server/src
# Every workspace member must be present for Cargo to read the workspace.
COPY crates ./crates
COPY desktop ./desktop
COPY site/_headers ./site/_headers
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --locked --release --bin lilyzono-web && cp target/release/lilyzono-web /usr/local/bin/lilyzono-web

FROM debian:bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=web-build /usr/local/bin/lilyzono-web /usr/local/bin/lilyzono-web
# Run `npm ci && npm run build` before `docker build`.
COPY dist/site ./docs
ENV PORT=8000
ENV LILYZONO_HOST=0.0.0.0
EXPOSE 8000
CMD ["lilyzono-web"]
