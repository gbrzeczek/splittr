# Nightly online SQLite (VACUUM INTO) + media backup encrypted with restic to
# Cloudflare R2 (or any S3-compatible bucket). Runs as UID 10001 matching the
# splittr app container.
ARG RESTIC_VERSION=0.19.1
FROM restic/restic:${RESTIC_VERSION} AS restic

FROM alpine:3.21
RUN apk add --no-cache sqlite ca-certificates tzdata \
 && mkdir -p /state /var/lib/splittr \
 && chown 10001:10001 /state /var/lib/splittr \
 && chmod 700 /state /var/lib/splittr

COPY --from=restic /usr/bin/restic /usr/local/bin/restic
COPY --chmod=755 backup.sh restore.sh schedule.sh /usr/local/bin/

ENV RESTIC_CACHE_DIR=/state/cache
USER 10001:10001
CMD ["schedule.sh"]
