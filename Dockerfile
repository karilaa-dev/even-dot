FROM --platform=$BUILDPLATFORM alpine:3.23 AS auth
ARG TARGETARCH
RUN set -eu; case "$TARGETARCH" in \
      amd64) arch=x86_64; sha=b753c409f23441075a02d01a30903f6f81297e85af0a2e53c6caed366800ce2b ;; \
      arm64) arch=aarch64; sha=4656fb9d58c4d1c575bca6562511eb20dbe752424a740b11a524fd2de6f90f38 ;; \
      *) exit 1 ;; \
    esac; \
    name=codex-app-server-${arch}-unknown-linux-musl; \
    wget -q "https://github.com/openai/codex/releases/download/rust-v0.180.0/$name.tar.gz" -O /server.tar.gz; \
    echo "$sha  /server.tar.gz" | sha256sum -c -; \
    tar -xzf /server.tar.gz "$name"; mv "$name" /codex-app-server

FROM --platform=$BUILDPLATFORM debian:trixie-slim AS compiler
ARG BUILDARCH
ENV PATH="/opt/blood:${PATH}" BLOOD_CPU=generic
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates clang curl git libcurl4-openssl-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; case "$BUILDARCH" in \
      amd64) arch=x86_64; sha=0c5e90877eda2a174500dbe02f37b35b0c5e771a7e60919b3eb42cb517fd7e84 ;; \
      arm64) arch=arm64; sha=68a0dd09f4386ee8a39c4120857e015fc94afa1830ca98341bb7a0fb294b2249 ;; \
      *) exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 "https://github.com/anomalyco/blood/releases/download/v0.0.25/blood-0.0.25-linux-$arch.tar.gz" -o /blood.tar.gz; \
    echo "$sha  /blood.tar.gz" | sha256sum -c -; \
    mkdir /opt/blood; tar -xzf /blood.tar.gz -C /opt/blood; rm /blood.tar.gz; blood --version
WORKDIR /src
COPY package.blood package.lock ./
RUN blood pkg fetch
ENV BLOOD_OFFLINE=1

FROM compiler AS test
RUN apt-get update && apt-get install -y --no-install-recommends libclang-rt-19-dev \
    && rm -rf /var/lib/apt/lists/*
COPY src/ src/
RUN --network=none blood check && blood lint && blood test && blood test --tsan --timeout 30

FROM compiler AS build
ARG BUILDARCH
ARG TARGETARCH
# Cross-compile with the build machine's Blood compiler and target libraries.
RUN set -eu; if [ "$TARGETARCH" != "$BUILDARCH" ]; then \
      case "$TARGETARCH" in amd64) cross=x86-64 ;; arm64) cross=aarch64 ;; *) exit 1 ;; esac; \
      dpkg --add-architecture "$TARGETARCH"; apt-get update; \
      apt-get install -y --no-install-recommends "gcc-$cross-linux-gnu" \
        "libcurl4-openssl-dev:$TARGETARCH" "libssl-dev:$TARGETARCH"; \
    fi
COPY src/ src/
RUN --network=none set -eu; case "$TARGETARCH" in amd64) target=linux-x64 ;; arm64) target=linux-arm64 ;; *) exit 1 ;; esac; \
    blood build --release --target "$target" -o /even-dot; mkdir -m 0700 /data

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcurl4t64 libssl3t64 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /even-dot /even-dot
COPY --from=build --chown=10001:10001 --chmod=0700 /data /data
COPY LICENSE NOTICE /licenses/
COPY licenses/ /licenses/
COPY --from=auth /codex-app-server /usr/local/bin/codex-app-server
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/even-dot"]
