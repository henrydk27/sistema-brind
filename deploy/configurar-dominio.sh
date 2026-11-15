#!/usr/bin/env bash
# Publica o Controle de Brindes em um domínio, com nginx reverso + HTTPS (Let's Encrypt) + senha de acesso.
# Roda na mesma VM onde os containers estão.
#
# Antes de rodar:
#   1. No painel DNS (ex.: Locaweb), crie um registro A:  brindes  ->  SEU_IP_PUBLICO
#   2. No roteador/firewall, encaminhe as portas 80 e 443 para o IP desta VM.
#
# Uso:  sudo bash deploy/configurar-dominio.sh brindes.suaempresa.com.br seu-email@suaempresa.com.br
set -euo pipefail
cd "$(dirname "$0")/.."

verde() { printf '\033[1;32m%s\033[0m\n' "$*"; }
amarelo() { printf '\033[1;33m%s\033[0m\n' "$*"; }
vermelho() { printf '\033[1;31m%s\033[0m\n' "$*"; }

DOMINIO="${1:-}"
EMAIL="${2:-}"
if [ "$(id -u)" -ne 0 ] || [ -z "$DOMINIO" ] || [ -z "$EMAIL" ]; then
  echo "Uso: sudo bash deploy/configurar-dominio.sh brindes.suaempresa.com.br seu-email@suaempresa.com.br"
  exit 1
fi

PORTA_WEB="$(grep -E '^PORTA_WEB=' .env 2>/dev/null | cut -d= -f2 | tr -d '"' || true)"
PORTA_WEB="${PORTA_WEB:-8080}"

# ---------------------------------------------------------------------------
verde "[1/5] Instalando nginx, certbot e utilitários…"
apt-get update -y
apt-get install -y nginx certbot python3-certbot-nginx apache2-utils dnsutils

# ---------------------------------------------------------------------------
verde "[2/5] Conferindo o DNS de $DOMINIO…"
IP_PUBLICO="$(curl -4 -fsS --max-time 10 https://ifconfig.me || true)"
IP_DNS="$(dig +short A "$DOMINIO" @8.8.8.8 | tail -n1)"
echo "  IP público desta rede: ${IP_PUBLICO:-desconhecido}"
echo "  IP no DNS do domínio:  ${IP_DNS:-nenhum}"
if [ -z "$IP_DNS" ]; then
  vermelho "O domínio ainda não aponta para nenhum IP. Crie o registro A no painel DNS e aguarde a propagação."
  exit 1
fi
if [ -n "$IP_PUBLICO" ] && [ "$IP_DNS" != "$IP_PUBLICO" ]; then
  amarelo "Atenção: o DNS aponta para $IP_DNS, mas o IP público daqui é $IP_PUBLICO."
  read -r -p "Continuar mesmo assim? (s/N) " R
  [ "${R,,}" = "s" ] || exit 1
fi

# ---------------------------------------------------------------------------
verde "[3/5] Senha de acesso ao sistema (o sistema ainda não tem login próprio)"
SENHAS=/etc/nginx/brindes.htpasswd
if [ -f "$SENHAS" ]; then
  echo "  Arquivo de senhas já existe. Usuários: $(cut -d: -f1 "$SENHAS" | paste -sd, -)"
else
  read -r -p "  Nome de usuário para acessar o sistema: " USUARIO
  htpasswd -c "$SENHAS" "$USUARIO"
fi
chown root:www-data "$SENHAS"
chmod 640 "$SENHAS"

# ---------------------------------------------------------------------------
verde "[4/5] Configurando o nginx…"
cat > /etc/nginx/sites-available/brindes <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMINIO;

    client_max_body_size 2m;

    location / {
        auth_basic "Controle de Brindes";
        auth_basic_user_file $SENHAS;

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
  ufw allow 'Nginx Full' >/dev/null
fi

# ---------------------------------------------------------------------------
verde "[5/5] Emitindo o certificado HTTPS (Let's Encrypt)…"
if certbot --nginx -d "$DOMINIO" -m "$EMAIL" --agree-tos --no-eff-email --redirect --non-interactive; then
  verde "============================================================"
  verde " Pronto!  https://$DOMINIO"
  verde "============================================================"
  echo " O certificado é renovado automaticamente (systemctl list-timers | grep certbot)."
  echo " Adicionar outro usuário:  sudo htpasswd $SENHAS novo_usuario"
else
  vermelho "Não foi possível emitir o certificado."
  echo " O site já responde em http://$DOMINIO (sem HTTPS)."
  echo " Causas comuns: porta 80 não encaminhada no roteador para esta VM, ou DNS ainda propagando."
  echo " Depois de corrigir, rode só:  sudo certbot --nginx -d $DOMINIO -m $EMAIL --agree-tos --redirect"
  exit 1
fi
