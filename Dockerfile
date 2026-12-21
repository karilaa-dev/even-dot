FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go ./
ARG TARGETOS
ARG TARGETARCH
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /even-dot . \
    && test -s /etc/ssl/certs/ca-certificates.crt && mkdir -m 0700 /data

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /even-dot /even-dot
COPY --from=build --chown=10001:10001 --chmod=0700 /data /data
COPY LICENSE NOTICE /licenses/
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/even-dot"]
