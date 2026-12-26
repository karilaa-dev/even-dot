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

FROM --platform=$BUILDPLATFORM debian:trixie-slim AS speech
ARG BUILDARCH
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates cmake curl g++ make
RUN set -eu; \
    curl -fsSL --retry 3 https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.6 -o /source.tar.gz; \
    echo "7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445  /source.tar.gz" | sha256sum -c -; \
    mkdir /source; tar -xzf /source.tar.gz --strip-components=1 -C /source
RUN set -eu; if [ "$TARGETARCH" != "$BUILDARCH" ]; then \
      case "$TARGETARCH" in amd64) arch=x86_64; cross=x86-64 ;; arm64) arch=aarch64; cross=aarch64 ;; *) exit 1 ;; esac; \
      apt-get install -y --no-install-recommends "g++-$cross-linux-gnu"; \
      set -- -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR="$arch" \
        -DCMAKE_C_COMPILER="$arch-linux-gnu-gcc" -DCMAKE_CXX_COMPILER="$arch-linux-gnu-g++"; \
    fi; \
    cmake -S /source -B /build "$@" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF; \
    cmake --build /build --target whisper-cli --parallel 4
RUN curl -fsSL --retry 3 https://huggingface.co/ggerganov/whisper.cpp/resolve/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-base-q5_1.bin -o /base.bin \
    && echo "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898  /base.bin" | sha256sum -c -

FROM --platform=$BUILDPLATFORM debian:trixie-slim AS compiler
ARG BUILDARCH
ENV PATH="/opt/blood:${PATH}" BLOOD_CPU=generic
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates clang curl git libcurl4-openssl-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; case "$BUILDARCH" in \
      amd64) arch=x86_64; sha=22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a ;; \
      arm64) arch=arm64; sha=d91624e00ac7560d213b17b6e0e44bd147710971a15a4fbd6985bf6efb506d7e ;; \
      *) exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 "https://github.com/anomalyco/blood/releases/download/v0.0.23/blood-0.0.23-linux-$arch.tar.gz" -o /blood.tar.gz; \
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
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcurl4t64 libssl3t64 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /even-dot /even-dot
COPY --from=build --chown=10001:10001 --chmod=0700 /data /data
COPY LICENSE NOTICE /licenses/
COPY licenses/ /licenses/
COPY --from=auth /codex-app-server /usr/local/bin/codex-app-server
COPY --from=speech /build/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=speech /base.bin /opt/whisper/base.bin
ENV WHISPER_MODEL=/opt/whisper/base.bin
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/even-dot"]
