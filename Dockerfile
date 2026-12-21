FROM --platform=$BUILDPLATFORM alpine:3.23 AS auth
ARG TARGETARCH
RUN set -eu; case "$TARGETARCH" in \
      amd64) arch=x86_64; sha=e217d147b50ce8a155c67e390a0cc7aa4668b834c182059e6552d01841fb2277 ;; \
      arm64) arch=aarch64; sha=faaf1c37b18793c02904490791e5d091a5a9f31e2f8c571bde97bf1c13b90d9f ;; \
      *) exit 1 ;; \
    esac; \
    name=codex-app-server-${arch}-unknown-linux-musl; \
    wget -q "https://github.com/openai/codex/releases/download/rust-v0.177.1/$name.tar.gz" -O /server.tar.gz; \
    echo "$sha  /server.tar.gz" | sha256sum -c -; \
    tar -xzf /server.tar.gz "$name"; mv "$name" /codex-app-server

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go login.html login.js ./
ARG TARGETOS
ARG TARGETARCH
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /even-dot . \
    && test -s /etc/ssl/certs/ca-certificates.crt && mkdir -m 0700 /data

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /even-dot /even-dot
COPY --from=build --chown=10001:10001 --chmod=0700 /data /data
COPY LICENSE NOTICE /licenses/
COPY licenses/ /licenses/
COPY --from=auth /codex-app-server /usr/local/bin/codex-app-server
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/even-dot"]
