#!/usr/bin/env bash
# Atualiza o Controle de Brindes a partir do GitHub: backup -> git pull -> rebuild.
# Uso, de dentro da pasta do projeto:   bash deploy/atualizar.sh
set -euo pipefail
cd "$(dirname "$0")/.."

verde() { printf '\033[1;32m%s\033[0m\n' "$*"; }
vermelho() { printf '\033[1;31m%s\033[0m\n' "$*"; }

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  vermelho "Há arquivos do projeto alterados direto no servidor:"
  git status --short --untracked-files=no
  vermelho "Desfaça com 'git checkout -- .' (ou faça a alteração no repositório) e rode de novo."
  exit 1
fi

ANTES="$(git rev-parse --short HEAD)"
git fetch --quiet origin
if [ "$(git rev-parse HEAD)" = "$(git rev-parse '@{u}')" ]; then
  verde "Já está na versão mais recente ($ANTES)."
  exit 0
fi

verde "[1/3] Backup do banco antes de atualizar…"
sudo bash deploy/backup.sh

verde "[2/3] Baixando a nova versão…"
git pull --ff-only
echo "Alterações:"
git log --oneline "$ANTES..HEAD"

verde "[3/3] Reconstruindo e reiniciando os containers…"
docker compose up -d --build
docker image prune -f >/dev/null

printf 'Aguardando a API'
PORTA_WEB="$(grep -E '^PORTA_WEB=' .env 2>/dev/null | cut -d= -f2 | tr -d '"' || true)"
for _ in $(seq 1 30); do
  if curl -fsS "http://localhost:${PORTA_WEB:-8080}/api/saude" >/dev/null 2>&1; then
    echo; verde "Atualizado: $ANTES -> $(git rev-parse --short HEAD)"; exit 0
  fi
  printf '.'; sleep 2
done
echo; vermelho "A API não respondeu após a atualização. Veja: docker compose logs api"
vermelho "Para voltar à versão anterior: git checkout $ANTES && docker compose up -d --build"
exit 1
