#!/usr/bin/env bash
# Restaura um backup (.db) gerado pelo deploy/backup.sh — usado também para migrar para outro servidor.
# ATENÇÃO: substitui todos os dados atuais do sistema.
# Uso, de dentro da pasta do projeto:   bash deploy/restaurar.sh backups/brindes-2026-11-13_0230.db
set -euo pipefail
cd "$(dirname "$0")/.."

ARQ="${1:-}"
if [ -z "$ARQ" ] || [ ! -f "$ARQ" ]; then
  echo "Informe o arquivo de backup:  bash deploy/restaurar.sh caminho/do/backup.db"
  exit 1
fi
ARQ="$(realpath "$ARQ")"

read -r -p "Isso SUBSTITUI todos os dados atuais pelo backup $(basename "$ARQ"). Digite SIM para continuar: " OK
[ "$OK" = "SIM" ] || { echo "Cancelado."; exit 1; }

# Garante que a imagem e o volume existam, e para a API antes de mexer no banco.
docker compose up -d --build >/dev/null
docker compose stop api

docker compose run --rm --no-deps --user root -v "$ARQ:/restaurar.db:ro" --entrypoint sh api -c \
  'rm -f /data/brindes.db /data/brindes.db-wal /data/brindes.db-shm && cp /restaurar.db /data/brindes.db && chown node:node /data/brindes.db'

docker compose start api
echo "Backup restaurado. Confira o sistema no navegador."
