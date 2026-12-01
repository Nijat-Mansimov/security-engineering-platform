# syntax=docker/dockerfile:1
# Connector agent image: static Go binary on a distroless, non-root base.
# No shell, no package manager: nothing the agent could execute.
FROM golang:1.27.4-bookworm AS build
WORKDIR /src
COPY go.mod ./
COPY cmd cmd
COPY internal internal
RUN CGO_ENABLED=0 go test ./... \
 && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /out/sep-connector ./cmd/sep-connector \
 && mkdir -p /out/state

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/sep-connector /usr/local/bin/sep-connector
# State directory (key, certificate, pinned CA) owned by the non-root user.
COPY --from=build --chown=65532:65532 /out/state /var/lib/sep-connector
USER nonroot:nonroot
ENV SEP_STATE_DIR=/var/lib/sep-connector
ENTRYPOINT ["/usr/local/bin/sep-connector"]
CMD ["run"]
