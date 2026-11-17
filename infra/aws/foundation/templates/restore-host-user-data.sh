#!/bin/bash
# sb12-restore first boot: PostgreSQL 17 client tools and zstd. Contains no secrets;
# the restore operator reads the Aurora master secret at run time via the instance role.
set -euxo pipefail

dnf -y install postgresql17 zstd

psql --version
pg_restore --version
zstd --version

date -Is > /var/lib/sb12-restore-bootstrap.done
