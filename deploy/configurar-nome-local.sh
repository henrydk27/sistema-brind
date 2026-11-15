#!/usr/bin/env bash
# Publica o Controle de Brindes na rede interna com um nome, ex.: http://brindes.internal
# Instala o nginx (porta 80) como proxy reverso para o container e, para nomes .local,
# anuncia o nome na rede via mDNS (avahi) — Windows 10/11, macOS e Linux resolvem sozinhos.
#
# Uso:  sudo bash deploy/configurar-nome-local.sh brindes.internal   (nome cadastrado no DNS/Unbound)
set -euo pipefail
cd "$(dirname "$0")/.."

verde() { printf '\033[1;32m%s\033[0m\n' "$*"; }
amarelo() { printf '\033[1;33m%s\033[0m\n' "$*"; }

NOME="${1:-}"
if [ "$(id -u)" -ne 0 ] || [ -z "$NOME" ]; then
  echo "Uso: sudo bash deploy/configurar-nome-local.sh brindes.local"
  exit 1
fi

PORTA_WEB="$(grep -E '^PORTA_WEB=' .env 2>/dev/null | cut -d= -f2 | tr -d '"' || true)"
PORTA_WEB="${PORTA_WEB:-8080}"
IP="$(hostname -I | awk '{print $1}')"

verde "[1/3] Instalando nginx…"
apt-get update -y
apt-get install -y nginx apache2-utils

# ---------------------------------------------------------------------------
verde "[2/3] Configurando o nginx para $NOME…"
AUTH=""
read -r -p "Exigir também uma senha do nginx antes da tela de login? (s/N — o sistema já tem login próprio) " R
if [ "${R,,}" = "s" ]; then
  SENHAS=/etc/nginx/brindes.htpasswd
  if [ ! -f "$SENHAS" ]; then
    read -r -p "  Nome de usuário: " USUARIO
    htpasswd -c "$SENHAS" "$USUARIO"
  fi
  chown root:www-data "$SENHAS"; chmod 640 "$SENHAS"
  AUTH="auth_basic \"Controle de Brindes\";
        auth_basic_user_file $SENHAS;"
fi

cat > /etc/nginx/sites-available/brindes <<EOF
server {
    listen 80;
    listen [::]:80;
    # Responde pelo nome e também pelo IP da VM
    server_name $NOME $IP;

    client_max_body_size 2m;

    location / {
        $AUTH
        proxy_pass http://127.0.0.1:$PORTA_WEB;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 60s;
    }
}
EOF
ln -sf /etc/nginx/sites-available/brindes /etc/nginx/sites-enabled/brindes
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null
fi

# ---------------------------------------------------------------------------
if [[ "$NOME" == *.local ]]; then
  verde "[3/3] Anunciando $NOME na rede (mDNS/avahi)…"
  apt-get install -y avahi-daemon avahi-utils
  systemctl enable --now avahi-daemon
  cat > /etc/systemd/system/brindes-mdns.service <<EOF
[Unit]
Description=Anuncia $NOME na rede local (mDNS)
After=avahi-daemon.service network-online.target
Wants=network-online.target
Requires=avahi-daemon.service

[Service]
ExecStart=/usr/bin/avahi-publish -a -R $NOME $IP
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now brindes-mdns.service
  if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
    ufw allow 5353/udp >/dev/null
  fi
else
  amarelo "[3/3] $NOME não termina em .local: cadastre-o no DNS da rede (roteador/servidor DNS) apontando para $IP,"
  amarelo "      ou no arquivo hosts de cada computador:  $IP  $NOME"
fi

verde "============================================================"
verde " Pronto!  http://$NOME   (ou http://$IP)"
verde "============================================================"
echo " Se o nome não abrir em algum computador, veja a seção 'Nome na rede interna' do README."
