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
- O botão **+ Cadastrar brinde** cadastra novos itens, e o botão **Editar** altera um item existente: código, descrição, unidade, valor, peso unitário, estoque mínimo e ativo/inativo.
- Os itens com dados faltando (código, valor ou peso) aparecem marcados na lista.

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
| Nota emitida | Informe o número da NF. |
| Despachado | Código de rastreio opcional. |
| Cancelado | Devolve os itens ao estoque. |

- Os dados do cliente e os fiscais podem ser preenchidos **na hora**. O sistema mostra o que falta antes de liberar o envio ao faturamento.
- Ao marcar **"Salvar/atualizar este cliente no cadastro"**, o cliente fica disponível na busca dos próximos pedidos. A tela **Clientes** permite cadastrar e editar clientes.
- CFOP, CT, TF, TM e frete aparecem como listas de sugestões, editáveis em Configurações, e também aceitam outro valor digitado.
- O **peso bruto** é calculado como peso líquido + peso da embalagem. O padrão é 0,5 kg, como na planilha.
- Todo pedido guarda um histórico de status, com data e responsável. Não há login: o nome digitado no campo **Responsável** (canto superior direito) fica salvo no navegador e é registrado nas ações.

### E-mail ao faturamento
O corpo do e-mail traz as mesmas informações da planilha de fatura:
- cliente, CNPJ, endereço e cubagem
- CFOP, CT, TF, TM, transporte, CNPJ do transporte e frete
- tabela de itens com código, descrição, valor unitário, UN, quantidade, peso unitário, peso líquido e valor total
- total geral, peso líquido geral e peso bruto geral
- observações e solicitante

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
- cria um usuário e senha de acesso, porque o sistema ainda não tem login
- emite o HTTPS do Let's Encrypt, com renovação automática

Para adicionar mais usuários:
```bash
sudo htpasswd /etc/nginx/brindes.htpasswd novo_usuario
```

**Em outro servidor de proxy:** use o modelo [deploy/nginx-dominio.conf](deploy/nginx-dominio.conf). Se você usa o Nginx Proxy Manager, crie um *Proxy Host* apontando para `IP_DA_VM:8080` e ative uma *Access List* com senha.

### 4b. Nome na rede interna (ex.: `http://brindes.local`)
Para usar só dentro da empresa, sem domínio público, rode na VM:
```bash
sudo bash deploy/configurar-nome-local.sh brindes.local
```

O script:
- instala o nginx na porta 80
- pergunta se o acesso deve ter senha
- anuncia o nome na rede via mDNS (avahi)

Windows 10/11, macOS, Linux e iPhone resolvem nomes `.local` sozinhos. No Android, a resolução depende da versão. Internamente o acesso é por HTTP: certificado gratuito não pode ser emitido para nomes `.local`.

**Se o nome não abrir em algum computador**, use uma destas opções:
- **DNS do roteador ou firewall:** crie uma entrada `brindes.lan` (ou outro nome) apontando para o IP da VM e rode o script com esse nome. No pfSense ou OPNsense, isso fica em **Unbound DNS → Host Overrides**. Com DNS próprio, prefira não usar `.local`, que é reservado ao mDNS e pode conflitar.
- **Arquivo hosts do computador:** adicione a linha `IP_DA_VM  brindes.local` em `C:\Windows\System32\drivers\etc\hosts`. É preciso abrir o editor como administrador.
- **IP direto:** `http://IP_DA_VM` sempre funciona.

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
