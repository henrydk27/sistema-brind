# Controle de Brindes

Sistema web para o time de vendas controlar brindes: cadastro e estoque de brindes, montagem dos pedidos por cliente, acompanhamento da separação, da embalagem e do envio, e **envio automático de e-mail ao faturamento** com todos os dados da antiga "PLANILHA DE BRINDES para fatura".

- **Backend:** Node.js 24 + Express + SQLite nativo do Node (`node:sqlite`, sem compilação)
- **Frontend:** HTML/CSS/JS puro, servido por nginx
- **E-mail:** SMTP próprio, via Nodemailer
- **Implantação:** Docker Compose (container `api` + container `web`/nginx) atrás de um nginx reverso para o domínio

---

## Funcionalidades

### Brindes
- Os brindes das planilhas (`brinde.xls`, `BRINDES 2 COM PESO UNITÁRIO.ods` e a aba *Dados_Suporte* da planilha de fatura) são importados automaticamente na primeira inicialização.
- A tela mostra um **card por brinde**, com foto, código, descrição, valor e saldo em estoque. Os itens com estoque baixo ou com dados faltando (código, valor ou peso) aparecem marcados.
- Ao clicar no card, abre a página do brinde, com:
  - **foto**: clique ou arraste uma imagem para adicionar ou trocar. Ela é reduzida no navegador e fica guardada no banco, então entra nos backups;
  - **informações**: o botão **Editar informações** permite alterar código, descrição, unidade, valor, peso, estoque mínimo e ativo/inativo;
  - **estoque**: saldo e botão **Movimentar estoque**;
  - **histórico**: as movimentações e os últimos pedidos que usaram o brinde.
- O botão **+ Cadastrar brinde** cria um item novo e abre a página dele, onde a foto pode ser adicionada.

### Estoque
- O saldo é controlado por **movimentações**. Cada uma fica registrada com data, quantidade, saldo após a movimentação, motivo e responsável.
- Tipos: **Entrada** (compra/recebimento), **Saída avulsa** (perda, uso interno), **Ajuste de inventário** (você informa o saldo contado e o sistema calcula a diferença), **Pedido** (automático) e **Estorno** (automático).
- O **estoque mínimo** gera um alerta na tela de pedidos.
- Por padrão o sistema não deixa iniciar a separação sem saldo. Isso pode ser liberado em Configurações.

### Pedidos e status

```
Rascunho → Em separação → Embalado → Pronto p/ faturar → Enviado ao faturamento → Nota emitida → Despachado
                                                                                  (Cancelado em qualquer etapa até o envio)
```

| Etapa | O que acontece |
|---|---|
| Rascunho | Monta o pedido: cliente, dados fiscais e brindes. Os itens só podem ser editados aqui. |
| Em separação | **Dá baixa no estoque.** Voltar para Rascunho devolve os itens ao estoque. |
| Embalado / Pronto | Informe a cubagem/volumes e confira os dados. |
| Enviado ao faturamento | O botão **✉ Enviar ao faturamento** mostra a prévia e dispara o e-mail. Também é possível marcar como enviado manualmente, com uma observação. |
| Nota emitida | Informe o número da NF e anexe o PDF (DANFE) e/ou o XML. |
| Despachado | Código de rastreio opcional. |
| Cancelado | Devolve os itens ao estoque. |

- Os dados do cliente e os fiscais podem ser preenchidos **na hora**. O sistema mostra o que falta antes de liberar o envio ao faturamento.
- Ao marcar **"Salvar/atualizar este cliente no cadastro"**, o cliente fica disponível na busca dos próximos pedidos. A tela **Clientes** permite cadastrar e editar clientes.
- CFOP, CT, TF, TM e frete aparecem como listas de sugestões, editáveis em Configurações, e também aceitam outro valor digitado.
- O **peso bruto** é calculado como peso líquido + peso da embalagem. O padrão é 0,5 kg, como na planilha.
- No card **Outras informações**, o botão **📎 Anexar nota fiscal** guarda arquivos PDF, XML, JPG ou PNG de até 5 MB no próprio pedido. Os anexos ficam no banco e entram nos backups. Quem anexou ou removeu fica registrado no histórico.
- Todo pedido guarda um histórico de status, com data e o usuário que fez cada ação.

### Login e usuários
- **Primeiro acesso:** quando ainda não existe nenhum usuário, o sistema pede para criar o **administrador**.
- **Perfis:**
  - **Administrador**: acesso total, inclusive às telas **Usuários** e **Configurações**.
  - **Usuário**: pedidos, brindes, estoque e clientes.
- **Tela Usuários** (somente admin): cadastrar, editar, desativar e redefinir senha.
- **Alterar senha:** cada pessoa troca a própria senha pelo botão **Alterar senha**, no topo.
- **Sessão:**
  - expira após 12 horas sem uso;
  - com **"Manter conectado"**, dura 30 dias;
  - desativar um usuário ou redefinir a senha dele desconecta essa pessoa na hora.
- **Segurança:**
  - as senhas são guardadas criptografadas (scrypt);
  - depois de várias tentativas erradas, o login fica bloqueado por 15 minutos;
  - movimentações e mudanças de status são registradas com o nome do usuário logado.
- **Esqueceu a senha do único administrador?** Rode este comando na VM e acesse o sistema de novo, que ele volta para a tela de primeiro acesso. Os pedidos e o estoque não são apagados:
  ```bash
  docker compose exec api node -e "new (require('node:sqlite').DatabaseSync)('/data/brindes.db').exec('DELETE FROM sessoes; DELETE FROM usuarios')"
  ```

### E-mail ao faturamento
O corpo do e-mail traz as mesmas informações da planilha de fatura:
- cliente, CNPJ, endereço e cubagem
- CFOP, CT, TF, TM, transporte, CNPJ do transporte e frete
- tabela de itens com código, descrição, valor unitário, UN, quantidade, peso unitário, peso líquido e valor total
- total geral, peso líquido geral e peso bruto geral
- observações e solicitante
- **estimativa de ICMS** conforme a UF do cliente (veja abaixo)

### ICMS (estimativa)
Com base na UF do cliente e no total dos itens, o pedido e o e-mail mostram:
- **ICMS interestadual**: 7% saindo do Sul/Sudeste (exceto ES) para N, NE, CO e ES; 12% nos demais casos. Se o destino for o mesmo estado da origem, aplica a alíquota interna.
- **Alíquota interna do destino** e **DIFAL** (interna do destino − interestadual), com os valores em R$.

A UF de origem (padrão SP) e as alíquotas internas dos 27 estados ficam em **Configurações → ICMS**, editáveis pelo administrador. Os valores iniciais são as alíquotas modais de 2026 e devem ser conferidos com a tabela usada pelo faturamento (incluindo FCP, quando for o caso). É uma estimativa para conferência, não substitui o cálculo do emissor da nota.

Os destinatários (e a cópia) são definidos em **Configurações**. O servidor SMTP é definido no `.env`.

---

## Implantação (VM no Proxmox com Docker)

### 1. Criar a VM no Proxmox
- Ubuntu Server 24.04 ou 26.04, com **2 GB de RAM, 1–2 vCPU e 20 GB de disco**. Isso sobra para este sistema.
- Na instalação, marque **OpenSSH server**.
- Deixe um **IP fixo**, por reserva no DHCP do roteador ou no netplan da VM.
- Opcional: instale `qemu-guest-agent` e ative a opção *QEMU Guest Agent* da VM no Proxmox.

### 2. Baixar o projeto do GitHub na VM
Pelo SSH (`ssh usuario@IP_DA_VM`):
```bash
sudo apt-get install -y git
git clone https://github.com/henrydk27/sistema-brind.git brindes
```
Se o repositório for **privado**, a VM precisa de uma chave de acesso somente leitura (*deploy key*):
1. Gere a chave na VM:
   ```bash
   ssh-keygen -t ed25519 -N "" -f ~/.ssh/github_brindes
   ```
2. Mostre a chave pública e copie o conteúdo:
   ```bash
   cat ~/.ssh/github_brindes.pub
   ```
3. No GitHub, abra o repositório → **Settings → Deploy keys → Add deploy key**, cole a chave e não marque escrita.
4. Configure o SSH para usar essa chave com o GitHub:
   ```bash
   printf 'Host github.com
  IdentityFile ~/.ssh/github_brindes
' >> ~/.ssh/config
   ```
5. Clone pelo SSH:
   ```bash
   git clone git@github.com:henrydk27/sistema-brind.git brindes
   ```

### 3. Instalar na VM
```bash
cd brindes
sudo bash deploy/instalar-ubuntu.sh
```
O script:
- instala o Docker
- cria o `.env`
- constrói e sobe os containers
- libera a porta no `ufw`, se ele estiver ativo
- agenda um backup diário às 02:30

No final ele mostra o endereço de acesso, `http://IP_DA_VM:8080`. O banco SQLite fica no volume Docker `brindes_dados`.

Depois, configure o SMTP e reinicie a API:
```bash
nano .env
docker compose up -d
```

### 4. Domínio (nginx reverso)
**Na mesma VM (automático):**
1. No painel DNS (ex.: Locaweb), crie um registro **A** `brindes` apontando para o IP público da empresa.
2. No roteador, encaminhe as portas **80 e 443** para o IP da VM.
3. Na VM, rode:
   ```bash
   sudo bash deploy/configurar-dominio.sh brindes.suaempresa.com.br seu-email@suaempresa.com.br
   ```

O script:
- instala nginx e certbot
- confere o DNS
- pergunta se você quer uma senha extra no nginx (opcional, porque o sistema já tem login)
- emite o HTTPS do Let's Encrypt, com renovação automática

Os usuários do sistema são cadastrados na tela **Usuários**. O comando abaixo serve apenas para a senha extra do nginx, se você ativou essa opção:
```bash
sudo htpasswd /etc/nginx/brindes.htpasswd novo_usuario
```

**Em outro servidor de proxy:** use o modelo [deploy/nginx-dominio.conf](deploy/nginx-dominio.conf). Se você usa o Nginx Proxy Manager, crie um *Proxy Host* apontando para `IP_DA_VM:8080`.

### 4b. Nome na rede interna (`http://brindes.internal`)
1. No firewall (pfSense/OPNsense), crie em **Unbound DNS → Host Overrides** a entrada `brindes.internal` apontando para o IP da VM.
2. Na VM, rode:
   ```bash
   sudo bash deploy/configurar-nome-local.sh brindes.internal
   ```

O script instala o nginx na porta 80 e pergunta se o acesso deve ter senha. O sufixo `.internal` é reservado para redes privadas, então não conflita com domínios reais nem com o mDNS. O acesso é por HTTP, porque não existe certificado público para esses nomes.

Para usar um nome `.local` sem DNS próprio, o mesmo script também anuncia o nome via mDNS (avahi). Se o nome não abrir em algum computador, `http://IP_DA_VM` sempre funciona.

### 5. Configurar no sistema
Abra **Configurações**, informe o e-mail do faturamento e clique em **Testar conexão** para validar o SMTP.

### Atualizar
O fluxo é: **alterar no computador → `git push` para o GitHub → na VM rodar o script de atualização.**
```bash
cd ~/brindes
bash deploy/atualizar.sh
```
O script:
- confere se há versão nova
- faz um backup do banco (pede a senha do `sudo`)
- roda `git pull`
- reconstrói os containers
- confirma que a API voltou

Se algo der errado, ele mostra o comando para voltar à versão anterior.

O `.env`, os backups e o banco ficam fora do git e nunca são sobrescritos. Não edite arquivos do projeto direto no servidor: o script recusa atualizar enquanto houver alteração local.

### Backup e restauração
- **Backup automático:** roda todo dia às 02:30, grava em `brindes/backups/` e mantém 30 dias.
- **Backup manual:**
  ```bash
  sudo bash deploy/backup.sh
  ```
- **Restaurar** (substitui todos os dados atuais):
  ```bash
  sudo bash deploy/restaurar.sh backups/brindes-AAAA-MM-DD_HHMM.db
  ```
- O snapshot da VM no Proxmox também cobre tudo.

### Migrar para a futura VM Docker
1. Na VM atual, gere um backup:
   ```bash
   sudo bash deploy/backup.sh
   ```
2. Copie a pasta `brindes` (com `.env` e `backups/`) para a nova VM:
   ```bash
   scp -r brindes usuario@NOVA_VM:~
   ```
3. Na nova VM, instale e restaure:
   ```bash
   cd brindes
   sudo bash deploy/instalar-ubuntu.sh
   sudo bash deploy/restaurar.sh backups/<último>.db
   ```
4. Desligue a VM antiga:
   ```bash
   docker compose down
   ```

Se a nova VM já tiver outro nginx ou proxy usando a porta 8080, troque `PORTA_WEB` no `.env`.

---

## Desenvolvimento local (sem Docker)
Requer Node.js 22.13 ou superior.
```bash
cd api
npm install
npm run dev
```
Acesse `http://localhost:3000`. Em desenvolvimento, a própria API serve o frontend. O banco fica em `api/data/brindes.db`. Para recomeçar do zero, apague essa pasta e os brindes das planilhas são importados de novo.

## Estrutura
```
api/                 Backend Node
  src/server.js      Rotas da API, regras de status e estoque
  src/db.js          Banco SQLite, tabelas e carga inicial
  src/email.js       Montagem e envio do e-mail ao faturamento
  seed/              Brindes e listas extraídos das planilhas
web/                 Frontend + nginx do container
  public/            index.html, app.js, styles.css
  nginx.conf
deploy/              Modelo do nginx reverso para o domínio
docker-compose.yml
.env.example
```

## Dados importados que precisam de revisão
- **CHAVEIRO**: sem código e sem valor (veio só da planilha com peso).
- **Sem peso unitário**: ME1.215, ME1.257, BRN48, BRN45, BRN53, BRN26, BRN60.
- **BRN53**: a descrição termina com "…OMATIZANTES PREMIUM 6,5CMX6,5CM", que parece um resto de colagem do aromatizante.
- Na planilha `brinde.xls`, o BRN53 aparece duplicado. Foi importado uma vez só.

Esses dados podem ser corrigidos pelo botão **Editar** na tela Brindes.
