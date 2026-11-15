#!/usr/bin/env bash
# Instala o Controle de Brindes em um Ubuntu (24.04 / 26.04) com Docker.
# Uso, de dentro da pasta do projeto:   sudo bash deploy/instalar-ubuntu.sh
set -euo pipefail

cd "$(dirname "$0")/.."
PASTA="$(pwd)"

verde() { printf '\033[1;32m%s\033[0m\n' "$*"; }
amarelo() { printf '\033[1;33m%s\033[0m\n' "$*"; }
vermelho() { printf '\033[1;31m%s\033[0m\n' "$*"; }

if [ "$(id -u)" -ne 0 ]; then
  vermelho "Execute com sudo:  sudo bash deploy/instalar-ubuntu.sh"
  exit 1
fi
if [ ! -f docker-compose.yml ]; then
  vermelho "docker-compose.yml não encontrado em $PASTA"
  exit 1
fi

# ---------------------------------------------------------------------------
# 1. Docker
# ---------------------------------------------------------------------------
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  verde "[1/4] Docker já instalado: $(docker --version)"
else
  verde "[1/4] Instalando Docker…"
  # Verifica se a VM tem acesso à internet antes de tentar instalar qualquer coisa.
  if ! curl -4 -sS --max-time 15 -o /dev/null http://archive.ubuntu.com/ubuntu/; then
    vermelho "A VM não está acessando a internet (archive.ubuntu.com não respondeu)."
    vermelho "Confira o gateway e o DNS (ip route / resolvectl status) e se a rede da VM no Proxmox tem saída."
    exit 1
  fi
  # Força IPv4 no apt: redes sem rota IPv6 causam o erro "Network is unreachable".
  echo 'Acquire::ForceIPv4 "true";' > /etc/apt/apt.conf.d/99forcar-ipv4
  if ! apt-get update -y || apt-get update -y 2>&1 | grep -qE '^(W|E): (Failed|Some index)'; then
    vermelho "O apt não conseguiu baixar a lista de pacotes. Rode 'sudo apt-get update' e veja o erro."
    exit 1
  fi
  apt-get install -y ca-certificates curl
  # Tenta o repositório oficial do Docker; se a versão do Ubuntu ainda não for suportada, usa o pacote do Ubuntu.
  if ! curl -4 -fsSL --max-time 60 https://get.docker.com | sh; then
    amarelo "Script oficial falhou; instalando docker.io do repositório do Ubuntu."
    apt-get install -y docker.io docker-compose-v2
  fi
  systemctl enable --now docker
fi

# Permite que o usuário que chamou o sudo use docker sem sudo (vale a partir do próximo login).
if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
  usermod -aG docker "$SUDO_USER" || true
fi

# ---------------------------------------------------------------------------
# 2. Arquivo .env
# ---------------------------------------------------------------------------
if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  amarelo "[2/4] Criado .env a partir do exemplo. Edite os dados do SMTP depois com:  nano $PASTA/.env"
  amarelo "      (o sistema funciona sem SMTP; só o envio de e-mail fica bloqueado até configurar)"
else
  chmod 600 .env
  verde "[2/4] .env encontrado."
fi
# O .env precisa pertencer ao usuário (não ao root) para ele conseguir editar e rodar "docker compose".
if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
  chown "$SUDO_USER:$(id -gn "$SUDO_USER")" .env
fi
PORTA_WEB="$(grep -E '^PORTA_WEB=' .env | cut -d= -f2 | tr -d '"' || true)"
PORTA_WEB="${PORTA_WEB:-8080}"

# ---------------------------------------------------------------------------
# 3. Subir os containers
# ---------------------------------------------------------------------------
verde "[3/4] Construindo e subindo os containers (a primeira vez demora alguns minutos)…"
docker compose up -d --build

printf 'Aguardando a API responder'
for _ in $(seq 1 60); do
  if curl -fsS "http://localhost:${PORTA_WEB}/api/saude" >/dev/null 2>&1; then
    echo; verde "API no ar."
    break
  fi
  printf '.'; sleep 2
done
if ! curl -fsS "http://localhost:${PORTA_WEB}/api/saude" >/dev/null 2>&1; then
  echo; vermelho "A API não respondeu. Veja os logs com:  docker compose logs api"
  exit 1
fi

# ---------------------------------------------------------------------------
# 4. Firewall e backup diário
# ---------------------------------------------------------------------------
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow "${PORTA_WEB}/tcp" >/dev/null
  verde "[4/4] Porta ${PORTA_WEB} liberada no ufw."
else
  verde "[4/4] ufw inativo — nada a liberar."
fi

CRON=/etc/cron.d/brindes-backup
if [ ! -f "$CRON" ]; then
  cat > "$CRON" <<EOF
# Backup diário do banco do Controle de Brindes às 02:30 (mantém 30 dias)
30 2 * * * root cd "$PASTA" && bash deploy/backup.sh >> /var/log/brindes-backup.log 2>&1
EOF
  chmod 644 "$CRON"
  verde "Backup diário agendado (02:30) em $PASTA/backups — log em /var/log/brindes-backup.log"
fi

IP="$(hostname -I | awk '{print $1}')"
echo
verde "============================================================"
verde " Controle de Brindes instalado!"
verde " Acesse:  http://${IP}:${PORTA_WEB}"
verde "============================================================"
echo " Próximos passos no sistema: Configurações → e-mail do faturamento → Testar conexão."
echo " Comandos úteis (dentro de $PASTA):"
echo "   docker compose ps            # status"
echo "   docker compose logs -f api   # logs da API"
echo "   bash deploy/backup.sh        # backup manual"
