#!/usr/bin/env bash
# Gera uma cópia consistente do banco em ./backups/brindes-AAAA-MM-DD_HHMM.db (mantém os últimos 30 dias).
# Uso, de dentro da pasta do projeto:   bash deploy/backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p backups
ARQ="backups/brindes-$(date +%F_%H%M).db"

# VACUUM INTO gera uma cópia íntegra mesmo com o sistema em uso.
docker compose exec -T api node src/backup.js /data/backup-tmp.db >/dev/null
docker compose cp api:/data/backup-tmp.db "$ARQ"
docker compose exec -T api rm -f /data/backup-tmp.db

find backups -name 'brindes-*.db' -mtime +30 -delete
echo "$(date '+%F %T') backup gerado: $ARQ ($(du -h "$ARQ" | cut -f1))"
