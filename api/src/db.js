'use strict';
// Banco SQLite usando o módulo nativo do Node (node:sqlite) — sem dependências nativas para compilar.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'brindes.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS produtos (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo          TEXT UNIQUE,
  descricao       TEXT NOT NULL,
  unidade         TEXT NOT NULL DEFAULT 'PC',
  valor           REAL,
  peso_kg         REAL,
  estoque         REAL NOT NULL DEFAULT 0,
  estoque_minimo  REAL NOT NULL DEFAULT 0,
  ativo           INTEGER NOT NULL DEFAULT 1,
  criado_em       TEXT NOT NULL,
  atualizado_em   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS movimentos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  produto_id  INTEGER NOT NULL REFERENCES produtos(id),
  tipo        TEXT NOT NULL,          -- entrada | saida | ajuste | pedido | estorno
  quantidade  REAL NOT NULL,          -- positivo entra, negativo sai
  saldo_apos  REAL NOT NULL,
  motivo      TEXT,
  pedido_id   INTEGER,
  responsavel TEXT,
  criado_em   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_mov_produto ON movimentos(produto_id);

CREATE TABLE IF NOT EXISTS clientes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  nome         TEXT NOT NULL,
  documento    TEXT,
  ie           TEXT,
  email        TEXT,
  telefone     TEXT,
  cep          TEXT,
  endereco     TEXT,
  numero       TEXT,
  complemento  TEXT,
  bairro       TEXT,
  cidade       TEXT,
  uf           TEXT,
  observacoes  TEXT,
  criado_em    TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pedidos (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  status             TEXT NOT NULL DEFAULT 'rascunho',
  cliente_id         INTEGER REFERENCES clientes(id),
  cliente_nome       TEXT,
  cliente_documento  TEXT,
  cliente_ie         TEXT,
  cliente_email      TEXT,
  cliente_telefone   TEXT,
  cliente_cep        TEXT,
  cliente_endereco   TEXT,
  cliente_numero     TEXT,
  cliente_complemento TEXT,
  cliente_bairro     TEXT,
  cliente_cidade     TEXT,
  cliente_uf         TEXT,
  cfop               TEXT,
  ct                 TEXT,
  tf                 TEXT,
  tm                 TEXT,
  transporte_nome    TEXT,
  transporte_cnpj    TEXT,
  frete              TEXT,
  volumes            TEXT,
  peso_embalagem     REAL,
  solicitante        TEXT,
  observacoes        TEXT,
  nf_numero          TEXT,
  rastreio           TEXT,
  email_enviado_em   TEXT,
  email_destinatarios TEXT,
  criado_em          TEXT NOT NULL,
  atualizado_em      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pedido_itens (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id   INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  produto_id  INTEGER NOT NULL REFERENCES produtos(id),
  codigo      TEXT,
  descricao   TEXT NOT NULL,
  unidade     TEXT NOT NULL,
  valor_unit  REAL NOT NULL DEFAULT 0,
  peso_unit   REAL NOT NULL DEFAULT 0,
  quantidade  REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_itens_pedido ON pedido_itens(pedido_id);

CREATE TABLE IF NOT EXISTS pedido_historico (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id   INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  de          TEXT,
  para        TEXT NOT NULL,
  observacao  TEXT,
  responsavel TEXT,
  criado_em   TEXT NOT NULL
);

-- Foto de cada brinde, guardada no próprio banco (entra automaticamente nos backups).
CREATE TABLE IF NOT EXISTS produto_imagens (
  produto_id    INTEGER PRIMARY KEY REFERENCES produtos(id) ON DELETE CASCADE,
  tipo          TEXT NOT NULL,
  dados         BLOB NOT NULL,
  atualizado_em TEXT NOT NULL
);

-- Arquivos anexados ao pedido (nota fiscal em PDF/XML, comprovantes). Ficam no banco e entram nos backups.
CREATE TABLE IF NOT EXISTS pedido_anexos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pedido_id   INTEGER NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  nome        TEXT NOT NULL,
  tipo        TEXT NOT NULL,
  tamanho     INTEGER NOT NULL,
  dados       BLOB NOT NULL,
  responsavel TEXT,
  criado_em   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_anexos_pedido ON pedido_anexos(pedido_id);

CREATE TABLE IF NOT EXISTS config (
  chave  TEXT PRIMARY KEY,
  valor  TEXT
);
`);

const agora = () => new Date().toISOString();

/** Executa fn dentro de uma transação. */
function transacao(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ---- Configurações -------------------------------------------------------
const CONFIG_PADRAO = {
  email_faturamento: '',
  email_cc: '',
  transporte_nome: 'METALÚRGICA SUPRENS',
  transporte_cnpj: '61.610.861/0001-86',
  frete_padrao: 'P - PAGO PELA EMPRESA',
  frete_opcoes: ['P - PAGO PELA EMPRESA', 'D - PAGO PELO DESTINATÁRIO', 'T - POR CONTA DE TERCEIROS', 'S - SEM FRETE'],
  tm_padrao: '301',
  peso_embalagem_padrao: 0.5,
  permitir_estoque_negativo: false,
  cfop: [],
  ct: [],
  tf: [],
  tm: ['301'],
  icms_uf_origem: 'SP',
  icms_aliquotas: {}, // só as UFs alteradas; o restante vem de icms.js (ALIQUOTAS_PADRAO)
};

function getConfig() {
  const cfg = { ...CONFIG_PADRAO };
  for (const { chave, valor } of db.prepare('SELECT chave, valor FROM config').all()) {
    try { cfg[chave] = JSON.parse(valor); } catch { cfg[chave] = valor; }
  }
  return cfg;
}

function setConfig(obj) {
  const st = db.prepare('INSERT INTO config(chave, valor) VALUES(?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor');
  transacao(() => {
    for (const [k, v] of Object.entries(obj)) {
      if (!(k in CONFIG_PADRAO)) continue;
      st.run(k, JSON.stringify(v));
    }
  });
  return getConfig();
}

// ---- Carga inicial (somente se o banco estiver vazio) --------------------
function seedInicial() {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM produtos').get();
  if (n > 0) return;
  const arq = path.join(__dirname, '..', 'seed', 'dados-iniciais.json');
  if (!fs.existsSync(arq)) return;
  const dados = JSON.parse(fs.readFileSync(arq, 'utf8'));
  const ins = db.prepare(`INSERT OR IGNORE INTO produtos (codigo, descricao, unidade, valor, peso_kg, criado_em, atualizado_em)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`);
  transacao(() => {
    const t = agora();
    for (const p of dados.produtos) ins.run(p.codigo, p.descricao, p.unidade || 'PC', p.valor, p.peso_kg, t, t);
  });
  setConfig(dados.listas || {});
  console.log(`[seed] ${dados.produtos.length} brindes importados das planilhas.`);
}
seedInicial();

module.exports = { db, transacao, agora, getConfig, setConfig };
