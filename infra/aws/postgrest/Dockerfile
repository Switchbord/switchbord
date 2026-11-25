# Switchbord PostgREST bridge: PostgREST (BORD-1108, ADR data §3.1).
#
# Supabase's own PostgREST build, pinned by its multi-arch index digest, plus the Amazon RDS
# eu-south-1 CA bundle for sslmode=verify-full. No RUN step: the image builds for linux/arm64
# (Fargate ARM64) and linux/amd64 without emulation.
#
# Version: v14.18, not production's v14.4. 14.17 fixed "JWT validation uses wrong current time"
# (PostgREST #5159/#5164: auto-update < 0.2.7 can hand request threads a stale clock, so exp,
# nbf and iat are checked against the wrong time); the v14.4 binary embeds auto-update-0.2.6.
# 14.18 fixed the sporadic "PGRST303 JWT issued at future" that follows from it (#5196).
# Behaviour deltas 14.5..14.18 and the parity evidence: README "PostgREST version".
#
# Index digests read 2026-11-18 (docker buildx imagetools inspect):
#   v14.18 sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf
#   v14.4  sha256:00c1ec8a9339f52a7e765cb3bd3ab5b001f0b5dd954cfb69b43b9de494a9a0aa (Supabase prod)
# The parity tests override POSTGREST_BASE to compare versions; build-and-push.sh never does.
ARG POSTGREST_BASE=public.ecr.aws/supabase/postgrest:v14.18@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf
FROM ${POSTGREST_BASE}

# https://truststore.pki.rds.amazonaws.com/eu-south-1/eu-south-1-bundle.pem (3 certificates,
# 4584 bytes, Last-Modified 2024-11-09). BuildKit refuses the build if the bytes change.
ADD --checksum=sha256:00adfd11173589929fe6ed4bce883142778c5ab5200ad3cec7717be9f4aabc24 --chmod=0444 \
    https://truststore.pki.rds.amazonaws.com/eu-south-1/eu-south-1-bundle.pem /etc/ssl/rds/eu-south-1-bundle.pem

# Runs as the base image's user 1000 with the base image's CMD (/bin/postgrest).
# Configuration is environment only: see postgrest.env.example.
EXPOSE 3000 3001
