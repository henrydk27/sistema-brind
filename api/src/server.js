'use strict';
const path = require('node:path');
const express = require('express');
const { db, transacao, agora, getConfig, setConfig } = require('./db');
const { montarEmail, enviarEmail, testarSmtp, smtpConfigurado } = require('./email');
const auth = require('./auth');

const app = express();
app.set('trust proxy', 'loopback, uniquelocal'); // atrás do nginx: confia nos proxies da rede interna
app.disable('x-powered-by');
app.use(express.json({ limit: '6mb' })); // comporta o envio da foto do brinde (base64)

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------
class ErroHttp extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}
const falha = (status, msg) => { throw new ErroHttp(status, msg); };
const rota = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const txt = (v) => { if (v === undefined || v === null) return null; const s = String(v).trim(); return s === '' ? null : s; };
const num = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const arred = (n, c = 3) => Math.round((Number(n) || 0) * 10 ** c) / 10 ** c;

// ---------------------------------------------------------------------------
// Status do pedido
// ---------------------------------------------------------------------------
const STATUS = {
  rascunho:            { nome: 'Rascunho',                 proximos: ['em_separacao', 'cancelado'] },
  em_separacao:        { nome: 'Em separação',             proximos: ['embalado', 'rascunho', 'cancelado'] },
  embalado:            { nome: 'Embalado',                 proximos: ['pronto', 'em_separacao', 'cancelado'] },
  pronto:              { nome: 'Pronto p/ faturar',        proximos: ['enviado_faturamento', 'embalado', 'cancelado'] },
  enviado_faturamento: { nome: 'Enviado ao faturamento',   proximos: ['nf_emitida', 'pronto', 'cancelado'] },
  nf_emitida:          { nome: 'Nota emitida',             proximos: ['despachado'] },
  despachado:          { nome: 'Despachado',               proximos: [] },
  cancelado:           { nome: 'Cancelado',                proximos: [] },
};
// Status em que o estoque já foi baixado (saiu da prateleira).
const COM_BAIXA = new Set(['em_separacao', 'embalado', 'pronto', 'enviado_faturamento', 'nf_emitida', 'despachado']);
const CABECALHO_EDITAVEL = new Set(['rascunho', 'em_separacao', 'embalado', 'pronto']);

// ---------------------------------------------------------------------------
// Estoque
// ---------------------------------------------------------------------------
function registrarMovimento({ produto_id, tipo, quantidade, motivo, pedido_id, responsavel }) {
  const p = db.prepare('SELECT id, estoque FROM produtos WHERE id = ?').get(produto_id);
  if (!p) falha(404, 'Brinde não encontrado');
  const saldo = arred(p.estoque + quantidade);
  db.prepare('UPDATE produtos SET estoque = ?, atualizado_em = ? WHERE id = ?').run(saldo, agora(), produto_id);
  db.prepare(`INSERT INTO movimentos (produto_id, tipo, quantidade, saldo_apos, motivo, pedido_id, responsavel, criado_em)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(produto_id, tipo, arred(quantidade), saldo, motivo ?? null, pedido_id ?? null, responsavel ?? null, agora());
  return saldo;
}

function quantidadesPorProduto(pedidoId) {
  return db.prepare(`SELECT i.produto_id, SUM(i.quantidade) AS qtd, p.codigo, p.descricao, p.estoque
                     FROM pedido_itens i JOIN produtos p ON p.id = i.produto_id
                     WHERE i.pedido_id = ? GROUP BY i.produto_id`).all(pedidoId);
}

function baixarEstoquePedido(pedidoId, responsavel) {
  const linhas = quantidadesPorProduto(pedidoId);
  if (!getConfig().permitir_estoque_negativo) {
    const faltando = linhas.filter((l) => l.estoque < l.qtd);
    if (faltando.length) {
      falha(409, 'Estoque insuficiente: ' + faltando
        .map((l) => `${l.codigo || l.descricao} (disponível ${l.estoque}, pedido ${l.qtd})`).join('; '));
    }
  }
  for (const l of linhas) {
    registrarMovimento({ produto_id: l.produto_id, tipo: 'pedido', quantidade: -l.qtd, motivo: `Saída para o pedido #${pedidoId}`, pedido_id: pedidoId, responsavel });
  }
}

function estornarEstoquePedido(pedidoId, motivo, responsavel) {
  for (const l of quantidadesPorProduto(pedidoId)) {
    registrarMovimento({ produto_id: l.produto_id, tipo: 'estorno', quantidade: l.qtd, motivo: `${motivo} — pedido #${pedidoId}`, pedido_id: pedidoId, responsavel });
  }
}

// ---------------------------------------------------------------------------
// Pedidos — leitura
// ---------------------------------------------------------------------------
const { calcularIcms, UFS, ALIQUOTAS_PADRAO } = require('./icms');

function carregarPedido(id) {
  const p = db.prepare('SELECT * FROM pedidos WHERE id = ?').get(id);
  if (!p) falha(404, 'Pedido não encontrado');
  const itens = db.prepare(`SELECT i.*, pr.estoque AS estoque_atual FROM pedido_itens i
                            LEFT JOIN produtos pr ON pr.id = i.produto_id WHERE i.pedido_id = ? ORDER BY i.id`).all(id);
  for (const i of itens) {
    i.peso_liquido = arred(i.peso_unit * i.quantidade);
    i.valor_total = arred(i.valor_unit * i.quantidade, 2);
  }
  const pesoLiq = arred(itens.reduce((s, i) => s + i.peso_liquido, 0));
  const pesoEmb = p.peso_embalagem ?? 0;
  p.itens = itens;
  p.totais = {
    valor: arred(itens.reduce((s, i) => s + i.valor_total, 0), 2),
    quantidade: arred(itens.reduce((s, i) => s + i.quantidade, 0)),
    peso_liquido: pesoLiq,
    peso_bruto: arred(pesoLiq + pesoEmb),
  };
  p.icms = calcularIcms(p.cliente_uf, p.totais.valor, getConfig());
  if (p.icms) {
    // Como na NF-e: ICMS calculado por item; o total é a soma dos itens.
    for (const i of itens) i.valor_icms = arred(i.valor_total * p.icms.aliquota / 100, 2);
    p.icms.valor_icms = arred(itens.reduce((s, i) => s + i.valor_icms, 0), 2);
  }
  p.status_nome = STATUS[p.status]?.nome || p.status;
  p.proximos_status = (STATUS[p.status]?.proximos || []).map((s) => ({ id: s, nome: STATUS[s].nome }));
  p.historico = db.prepare('SELECT * FROM pedido_historico WHERE pedido_id = ? ORDER BY id').all(id);
  p.anexos = listarAnexos(id);
  p.pendencias = pendenciasFaturamento(p);
  return p;
}

/** O que falta preencher para poder mandar ao faturamento. */
function pendenciasFaturamento(p) {
  const f = [];
  if (!p.cliente_nome) f.push('Nome do cliente');
  if (!p.cliente_documento) f.push('CNPJ/CPF do cliente');
  if (!p.cliente_endereco || !p.cliente_cidade || !p.cliente_uf) f.push('Endereço do cliente (rua, cidade e UF)');
  if (!p.cfop) f.push('CFOP');
  if (!p.frete) f.push('Frete');
  if (!p.volumes) f.push('Cubagem / volumes');
  if (!p.itens.length) f.push('Ao menos um item');
  for (const i of p.itens) {
    if (!(i.valor_unit > 0)) f.push(`Valor unitário do item ${i.codigo || i.descricao}`);
    if (!i.codigo) f.push(`Código do item ${i.descricao}`);
  }
  return f;
}

// ---------------------------------------------------------------------------
// Pedidos — gravação
// ---------------------------------------------------------------------------
const CAMPOS_PEDIDO = [
  'cliente_nome', 'cliente_documento', 'cliente_ie', 'cliente_email', 'cliente_telefone', 'cliente_cep',
  'cliente_endereco', 'cliente_numero', 'cliente_complemento', 'cliente_bairro', 'cliente_cidade', 'cliente_uf',
  'cfop', 'ct', 'tf', 'tm', 'transporte_nome', 'transporte_cnpj', 'frete', 'volumes', 'solicitante', 'observacoes',
  'nf_numero', 'rastreio',
];

function dadosCabecalho(body) {
  const d = {};
  for (const c of CAMPOS_PEDIDO) if (c in body) d[c] = txt(body[c]);
  if ('cliente_uf' in d && d.cliente_uf) d.cliente_uf = d.cliente_uf.toUpperCase().slice(0, 2);
  if ('peso_embalagem' in body) d.peso_embalagem = num(body.peso_embalagem);
  if ('cliente_id' in body) d.cliente_id = num(body.cliente_id);
  return d;
}

function salvarClienteDoPedido(d, clienteId) {
  if (!d.cliente_nome) return clienteId ?? null;
  const c = {
    nome: d.cliente_nome, documento: d.cliente_documento, ie: d.cliente_ie, email: d.cliente_email,
    telefone: d.cliente_telefone, cep: d.cliente_cep, endereco: d.cliente_endereco, numero: d.cliente_numero,
    complemento: d.cliente_complemento, bairro: d.cliente_bairro, cidade: d.cliente_cidade, uf: d.cliente_uf,
  };
  let existente = clienteId ? db.prepare('SELECT id FROM clientes WHERE id = ?').get(clienteId) : null;
  if (!existente && c.documento) existente = db.prepare('SELECT id FROM clientes WHERE documento = ?').get(c.documento);
  const cols = Object.keys(c);
  if (existente) {
    db.prepare(`UPDATE clientes SET ${cols.map((k) => `${k} = ?`).join(', ')}, atualizado_em = ? WHERE id = ?`)
      .run(...cols.map((k) => c[k] ?? null), agora(), existente.id);
    return existente.id;
  }
  const r = db.prepare(`INSERT INTO clientes (${cols.join(', ')}, criado_em, atualizado_em) VALUES (${cols.map(() => '?').join(', ')}, ?, ?)`)
    .run(...cols.map((k) => c[k] ?? null), agora(), agora());
  return Number(r.lastInsertRowid);
}

function gravarItens(pedidoId, itens) {
  if (!Array.isArray(itens)) return;
  db.prepare('DELETE FROM pedido_itens WHERE pedido_id = ?').run(pedidoId);
  const ins = db.prepare(`INSERT INTO pedido_itens (pedido_id, produto_id, codigo, descricao, unidade, valor_unit, peso_unit, quantidade)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const it of itens) {
    const qtd = num(it.quantidade);
    if (!qtd || qtd <= 0) falha(400, 'Quantidade inválida em um dos itens');
    const pr = db.prepare('SELECT * FROM produtos WHERE id = ?').get(num(it.produto_id));
    if (!pr) falha(400, 'Brinde não encontrado em um dos itens');
    const valor = num(it.valor_unit) ?? pr.valor ?? 0;
    const peso = num(it.peso_unit) ?? pr.peso_kg ?? 0;
    ins.run(pedidoId, pr.id, pr.codigo, pr.descricao, pr.unidade, valor, peso, qtd);
  }
}

function historico(pedidoId, de, para, observacao, responsavel) {
  db.prepare('INSERT INTO pedido_historico (pedido_id, de, para, observacao, responsavel, criado_em) VALUES (?, ?, ?, ?, ?, ?)')
    .run(pedidoId, de, para, txt(observacao), txt(responsavel), agora());
}

function mudarStatus(pedidoId, para, { observacao, responsavel, nf_numero, rastreio, viaEmail = false } = {}) {
  const p = carregarPedido(pedidoId);
  const de = p.status;
  if (!STATUS[para]) falha(400, 'Status inválido');
  if (!STATUS[de].proximos.includes(para)) falha(409, `Não é possível passar de "${STATUS[de].nome}" para "${STATUS[para].nome}"`);

  if (de === 'rascunho' && para === 'em_separacao') {
    if (!p.itens.length) falha(400, 'Adicione ao menos um brinde antes de iniciar a separação');
    if (!p.cliente_nome) falha(400, 'Informe ao menos o nome do cliente antes de iniciar a separação');
    baixarEstoquePedido(pedidoId, txt(responsavel));
  }
  if (para === 'enviado_faturamento' && !viaEmail && !txt(observacao)) {
    falha(400, 'Para marcar como enviado sem disparar o e-mail, informe uma observação (ex.: "enviado manualmente")');
  }
  if (para === 'nf_emitida') {
    const nf = txt(nf_numero) || p.nf_numero;
    if (!nf) falha(400, 'Informe o número da nota fiscal');
    db.prepare('UPDATE pedidos SET nf_numero = ? WHERE id = ?').run(nf, pedidoId);
  }
  if (para === 'despachado' && txt(rastreio)) db.prepare('UPDATE pedidos SET rastreio = ? WHERE id = ?').run(txt(rastreio), pedidoId);

  // Volta para rascunho ou cancelamento depois da baixa: devolve ao estoque.
  if (COM_BAIXA.has(de) && !COM_BAIXA.has(para)) {
    estornarEstoquePedido(pedidoId, para === 'cancelado' ? 'Cancelamento' : 'Retorno para rascunho', txt(responsavel));
  }

  db.prepare('UPDATE pedidos SET status = ?, atualizado_em = ? WHERE id = ?').run(para, agora(), pedidoId);
  historico(pedidoId, de, para, observacao, responsavel);
}

// ---------------------------------------------------------------------------
// Rotas — geral
// ---------------------------------------------------------------------------
const api = express.Router();

api.get('/saude', (req, res) => res.json({ ok: true, smtp: smtpConfigurado() }));

// Login, primeiro acesso e administração de usuários.
api.use(auth.identificar);
api.use(auth.rotas);

// Daqui para baixo, tudo exige login.
api.use(auth.exigirLogin);
// O responsável registrado no histórico é sempre o usuário logado.
api.use((req, res, next) => {
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) req.body.responsavel = req.usuario.nome;
  next();
});

api.get('/status', (req, res) => res.json(Object.entries(STATUS).map(([id, s]) => ({ id, nome: s.nome }))));

api.get('/painel', (req, res) => {
  const porStatus = db.prepare('SELECT status, COUNT(*) AS n FROM pedidos GROUP BY status').all();
  const estoqueBaixo = db.prepare(`SELECT id, codigo, descricao, estoque, estoque_minimo FROM produtos
                                   WHERE ativo = 1 AND estoque <= estoque_minimo ORDER BY estoque - estoque_minimo, descricao`).all();
  res.json({ porStatus, estoqueBaixo });
});

api.get('/config', (req, res) => res.json({ ...getConfig(), icms_padrao: ALIQUOTAS_PADRAO, smtp_configurado: smtpConfigurado(), smtp_remetente: process.env.SMTP_FROM || process.env.SMTP_USER || null }));

api.put('/config', auth.exigirAdmin, (req, res) => {
  const b = req.body || {};
  const lista = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/)).map((s) => String(s).trim()).filter(Boolean);
  const novo = {};
  for (const k of ['email_faturamento', 'email_cc', 'transporte_nome', 'transporte_cnpj', 'frete_padrao', 'tm_padrao']) if (k in b) novo[k] = txt(b[k]) ?? '';
  for (const k of ['cfop', 'ct', 'tf', 'tm', 'frete_opcoes']) if (k in b) novo[k] = lista(b[k]);
  if ('peso_embalagem_padrao' in b) novo.peso_embalagem_padrao = num(b.peso_embalagem_padrao) ?? 0;
  if ('permitir_estoque_negativo' in b) novo.permitir_estoque_negativo = Boolean(b.permitir_estoque_negativo);
  if ('icms_uf_origem' in b) {
    const uf = String(b.icms_uf_origem || '').trim().toUpperCase();
    if (!UFS.includes(uf)) falha(400, 'UF de origem do ICMS inválida');
    novo.icms_uf_origem = uf;
  }
  if (b.icms_aliquotas && typeof b.icms_aliquotas === 'object') {
    const t = {};
    for (const uf of UFS) {
      const v = num(b.icms_aliquotas[uf]);
      if (v == null) continue;
      if (v < 0 || v > 40) falha(400, `Alíquota de ICMS inválida para ${uf}`);
      if (v !== ALIQUOTAS_PADRAO[uf]) t[uf] = v;
    }
    novo.icms_aliquotas = t;
  }
  res.json(setConfig(novo));
});

api.post('/config/testar-smtp', auth.exigirAdmin, rota(async (req, res) => {
  try { res.json(await testarSmtp()); } catch (e) { res.json({ ok: false, mensagem: e.message }); }
}));

// ---------------------------------------------------------------------------
// Rotas — brindes (produtos)
// ---------------------------------------------------------------------------
const SQL_PRODUTO = `SELECT p.*, i.atualizado_em AS imagem_versao FROM produtos p
                     LEFT JOIN produto_imagens i ON i.produto_id = p.id`;

api.get('/produtos', (req, res) => {
  const busca = `%${(req.query.busca || '').trim()}%`;
  const inativos = req.query.inativos === '1';
  res.json(db.prepare(`${SQL_PRODUTO} WHERE (p.codigo LIKE ? OR p.descricao LIKE ?) ${inativos ? '' : 'AND p.ativo = 1'}
                       ORDER BY p.ativo DESC, p.codigo IS NULL, p.codigo`).all(busca, busca));
});

api.get('/produtos/:id', rota((req, res) => {
  const p = db.prepare(`${SQL_PRODUTO} WHERE p.id = ?`).get(Number(req.params.id));
  if (!p) falha(404, 'Brinde não encontrado');
  // Últimos pedidos que usaram o brinde.
  p.pedidos = db.prepare(`SELECT pe.id, pe.status, pe.cliente_nome, pe.atualizado_em, SUM(i.quantidade) AS quantidade
                          FROM pedido_itens i JOIN pedidos pe ON pe.id = i.pedido_id
                          WHERE i.produto_id = ? GROUP BY pe.id ORDER BY pe.id DESC LIMIT 10`).all(p.id);
  for (const x of p.pedidos) x.status_nome = STATUS[x.status]?.nome || x.status;
  res.json(p);
}));

// ---- Foto do brinde ---------------------------------------------------------
const TIPOS_IMAGEM = ['image/jpeg', 'image/png', 'image/webp'];
const IMAGEM_MAX_BYTES = 3 * 1024 * 1024;

api.get('/produtos/:id/imagem', (req, res) => {
  const img = db.prepare('SELECT tipo, dados, atualizado_em FROM produto_imagens WHERE produto_id = ?').get(Number(req.params.id));
  if (!img) return res.status(404).end();
  const etag = `"${Buffer.from(img.atualizado_em).toString('base64url')}"`;
  res.setHeader('ETag', etag);
  // A URL leva ?v=<versão>, então pode ficar em cache; troca de foto gera nova URL.
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.type(img.tipo).send(Buffer.from(img.dados));
});

api.put('/produtos/:id/imagem', rota((req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT id FROM produtos WHERE id = ?').get(id)) falha(404, 'Brinde não encontrado');
  const m = /^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.imagem || ''));
  if (!m || !TIPOS_IMAGEM.includes(m[1])) falha(400, 'Envie uma imagem JPG, PNG ou WEBP');
  const dados = Buffer.from(m[2], 'base64');
  if (dados.length > IMAGEM_MAX_BYTES) falha(413, 'Imagem muito grande (máximo 3 MB)');
  const t = agora();
  db.prepare(`INSERT INTO produto_imagens (produto_id, tipo, dados, atualizado_em) VALUES (?, ?, ?, ?)
              ON CONFLICT(produto_id) DO UPDATE SET tipo = excluded.tipo, dados = excluded.dados, atualizado_em = excluded.atualizado_em`)
    .run(id, m[1], dados, t);
  res.json({ imagem_versao: t });
}));

api.delete('/produtos/:id/imagem', (req, res) => {
  db.prepare('DELETE FROM produto_imagens WHERE produto_id = ?').run(Number(req.params.id));
  res.status(204).end();
});

function dadosProduto(b) {
  const d = {
    codigo: txt(b.codigo)?.toUpperCase() ?? null,
    descricao: txt(b.descricao),
    unidade: (txt(b.unidade) || 'PC').toUpperCase(),
    valor: num(b.valor),
    peso_kg: num(b.peso_kg),
    estoque_minimo: num(b.estoque_minimo) ?? 0,
    ativo: b.ativo === undefined ? 1 : (b.ativo ? 1 : 0),
  };
  if (!d.descricao) falha(400, 'Descrição é obrigatória');
  return d;
}

function checarCodigoUnico(codigo, id) {
  if (!codigo) return;
  const r = db.prepare('SELECT id FROM produtos WHERE codigo = ? AND id <> ?').get(codigo, id ?? 0);
  if (r) falha(409, `Já existe um brinde com o código ${codigo}`);
}

api.post('/produtos', rota((req, res) => {
  const d = dadosProduto(req.body || {});
  checarCodigoUnico(d.codigo);
  const id = transacao(() => {
    const r = db.prepare(`INSERT INTO produtos (codigo, descricao, unidade, valor, peso_kg, estoque_minimo, ativo, criado_em, atualizado_em)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(d.codigo, d.descricao, d.unidade, d.valor, d.peso_kg, d.estoque_minimo, d.ativo, agora(), agora());
    const novoId = Number(r.lastInsertRowid);
    const inicial = num(req.body.estoque_inicial);
    if (inicial) registrarMovimento({ produto_id: novoId, tipo: 'entrada', quantidade: inicial, motivo: 'Estoque inicial', responsavel: txt(req.body.responsavel) });
    return novoId;
  });
  res.status(201).json(db.prepare('SELECT * FROM produtos WHERE id = ?').get(id));
}));

api.put('/produtos/:id', rota((req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT id FROM produtos WHERE id = ?').get(id)) falha(404, 'Brinde não encontrado');
  const d = dadosProduto(req.body || {});
  checarCodigoUnico(d.codigo, id);
  db.prepare(`UPDATE produtos SET codigo = ?, descricao = ?, unidade = ?, valor = ?, peso_kg = ?, estoque_minimo = ?, ativo = ?, atualizado_em = ?
              WHERE id = ?`).run(d.codigo, d.descricao, d.unidade, d.valor, d.peso_kg, d.estoque_minimo, d.ativo, agora(), id);
  res.json(db.prepare('SELECT * FROM produtos WHERE id = ?').get(id));
}));

// ---------------------------------------------------------------------------
// Rotas — estoque
// ---------------------------------------------------------------------------
api.get('/estoque/movimentos', (req, res) => {
  const pid = num(req.query.produto_id);
  const limite = Math.min(num(req.query.limite) || 200, 1000);
  res.json(db.prepare(`SELECT m.*, p.codigo, p.descricao FROM movimentos m JOIN produtos p ON p.id = m.produto_id
                       ${pid ? 'WHERE m.produto_id = ?' : ''} ORDER BY m.id DESC LIMIT ?`).all(...(pid ? [pid, limite] : [limite])));
});

api.post('/estoque/movimentos', rota((req, res) => {
  const b = req.body || {};
  const produto_id = num(b.produto_id);
  const qtd = num(b.quantidade);
  const tipo = b.tipo;
  if (!['entrada', 'saida', 'ajuste'].includes(tipo)) falha(400, 'Tipo deve ser entrada, saida ou ajuste');
  if (qtd === null || qtd < 0 || (tipo !== 'ajuste' && qtd === 0)) falha(400, 'Quantidade inválida');
  if (tipo !== 'entrada' && !txt(b.motivo)) falha(400, 'Informe o motivo da saída/ajuste');
  const saldo = transacao(() => {
    const p = db.prepare('SELECT estoque FROM produtos WHERE id = ?').get(produto_id);
    if (!p) falha(404, 'Brinde não encontrado');
    const delta = tipo === 'entrada' ? qtd : tipo === 'saida' ? -qtd : arred(qtd - p.estoque);
    if (tipo === 'ajuste' && delta === 0) falha(400, 'O saldo informado é igual ao atual');
    if (tipo === 'saida' && p.estoque - qtd < 0 && !getConfig().permitir_estoque_negativo) falha(409, `Estoque insuficiente (disponível ${p.estoque})`);
    return registrarMovimento({ produto_id, tipo, quantidade: delta, motivo: txt(b.motivo), responsavel: txt(b.responsavel) });
  });
  res.status(201).json({ saldo });
}));

// ---------------------------------------------------------------------------
// Rotas — clientes
// ---------------------------------------------------------------------------
const CAMPOS_CLIENTE = ['nome', 'documento', 'ie', 'email', 'telefone', 'cep', 'endereco', 'numero', 'complemento', 'bairro', 'cidade', 'uf', 'observacoes'];

api.get('/clientes', (req, res) => {
  const busca = `%${(req.query.busca || '').trim()}%`;
  res.json(db.prepare('SELECT * FROM clientes WHERE nome LIKE ? OR documento LIKE ? ORDER BY nome LIMIT 500').all(busca, busca));
});

function dadosCliente(b) {
  const d = {};
  for (const c of CAMPOS_CLIENTE) d[c] = txt(b[c]);
  if (d.uf) d.uf = d.uf.toUpperCase().slice(0, 2);
  if (!d.nome) falha(400, 'Nome do cliente é obrigatório');
  return d;
}

api.post('/clientes', rota((req, res) => {
  const d = dadosCliente(req.body || {});
  const r = db.prepare(`INSERT INTO clientes (${CAMPOS_CLIENTE.join(', ')}, criado_em, atualizado_em) VALUES (${CAMPOS_CLIENTE.map(() => '?').join(', ')}, ?, ?)`)
    .run(...CAMPOS_CLIENTE.map((c) => d[c]), agora(), agora());
  res.status(201).json(db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(r.lastInsertRowid)));
}));

api.put('/clientes/:id', rota((req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT id FROM clientes WHERE id = ?').get(id)) falha(404, 'Cliente não encontrado');
  const d = dadosCliente(req.body || {});
  db.prepare(`UPDATE clientes SET ${CAMPOS_CLIENTE.map((c) => `${c} = ?`).join(', ')}, atualizado_em = ? WHERE id = ?`)
    .run(...CAMPOS_CLIENTE.map((c) => d[c]), agora(), id);
  res.json(db.prepare('SELECT * FROM clientes WHERE id = ?').get(id));
}));

api.delete('/clientes/:id', rota((req, res) => {
  const id = Number(req.params.id);
  transacao(() => {
    db.prepare('UPDATE pedidos SET cliente_id = NULL WHERE cliente_id = ?').run(id); // pedidos guardam cópia dos dados
    db.prepare('DELETE FROM clientes WHERE id = ?').run(id);
  });
  res.status(204).end();
}));

// ---------------------------------------------------------------------------
// Rotas — pedidos
// ---------------------------------------------------------------------------
api.get('/pedidos', (req, res) => {
  const filtros = [];
  const args = [];
  if (req.query.status) { filtros.push('p.status = ?'); args.push(req.query.status); }
  if (req.query.busca) {
    filtros.push('(p.cliente_nome LIKE ? OR p.cliente_documento LIKE ? OR p.nf_numero LIKE ? OR CAST(p.id AS TEXT) = ?)');
    const b = `%${req.query.busca.trim()}%`;
    args.push(b, b, b, req.query.busca.trim().replace('#', ''));
  }
  const linhas = db.prepare(`
    SELECT p.id, p.status, p.cliente_nome, p.cliente_documento, p.cfop, p.nf_numero, p.solicitante, p.criado_em, p.atualizado_em,
           COUNT(i.id) AS itens, COALESCE(SUM(i.quantidade), 0) AS quantidade, COALESCE(SUM(i.quantidade * i.valor_unit), 0) AS valor
    FROM pedidos p LEFT JOIN pedido_itens i ON i.pedido_id = p.id
    ${filtros.length ? 'WHERE ' + filtros.join(' AND ') : ''}
    GROUP BY p.id ORDER BY p.id DESC LIMIT 500`).all(...args);
  for (const l of linhas) { l.status_nome = STATUS[l.status]?.nome || l.status; l.valor = arred(l.valor, 2); }
  res.json(linhas);
});

api.get('/pedidos/:id', rota((req, res) => res.json(carregarPedido(Number(req.params.id)))));

api.post('/pedidos', rota((req, res) => {
  const b = req.body || {};
  const cfg = getConfig();
  const d = dadosCabecalho(b);
  const padrao = {
    transporte_nome: cfg.transporte_nome || null, transporte_cnpj: cfg.transporte_cnpj || null,
    frete: cfg.frete_padrao || null, tm: cfg.tm_padrao || null, peso_embalagem: cfg.peso_embalagem_padrao ?? null,
  };
  for (const [k, v] of Object.entries(padrao)) if (!(k in d)) d[k] = v;
  const id = transacao(() => {
    if (b.salvar_cliente) d.cliente_id = salvarClienteDoPedido(d, d.cliente_id);
    const cols = Object.keys(d);
    const r = db.prepare(`INSERT INTO pedidos (${cols.join(', ')}, status, criado_em, atualizado_em) VALUES (${cols.map(() => '?').join(', ')}, 'rascunho', ?, ?)`)
      .run(...cols.map((c) => d[c]), agora(), agora());
    const novoId = Number(r.lastInsertRowid);
    gravarItens(novoId, b.itens || []);
    historico(novoId, null, 'rascunho', 'Pedido criado', b.responsavel);
    return novoId;
  });
  res.status(201).json(carregarPedido(id));
}));

api.put('/pedidos/:id', rota((req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  transacao(() => {
    const atual = carregarPedido(id);
    if (atual.status === 'cancelado') falha(409, 'Pedido cancelado não pode ser alterado');
    let d = dadosCabecalho(b);
    if (!CABECALHO_EDITAVEL.has(atual.status)) {
      // Depois de enviado ao faturamento só NF e rastreio podem mudar.
      d = Object.fromEntries(Object.entries(d).filter(([k]) => ['nf_numero', 'rastreio', 'observacoes'].includes(k)));
    }
    if (b.salvar_cliente && CABECALHO_EDITAVEL.has(atual.status)) d.cliente_id = salvarClienteDoPedido({ ...atual, ...d }, 'cliente_id' in d ? d.cliente_id : atual.cliente_id);
    const cols = Object.keys(d);
    if (cols.length) {
      db.prepare(`UPDATE pedidos SET ${cols.map((c) => `${c} = ?`).join(', ')}, atualizado_em = ? WHERE id = ?`)
        .run(...cols.map((c) => d[c]), agora(), id);
    }
    if (Array.isArray(b.itens)) {
      if (atual.status !== 'rascunho') falha(409, 'Os itens só podem ser alterados com o pedido em Rascunho. Volte o pedido para Rascunho (o estoque é devolvido).');
      gravarItens(id, b.itens);
    }
  });
  res.json(carregarPedido(id));
}));

api.delete('/pedidos/:id', rota((req, res) => {
  const id = Number(req.params.id);
  const p = carregarPedido(id);
  if (p.status !== 'rascunho') falha(409, 'Só é possível excluir pedidos em Rascunho. Para os demais, use Cancelar.');
  db.prepare('DELETE FROM pedidos WHERE id = ?').run(id);
  res.status(204).end();
}));

// ---------------------------------------------------------------------------
// Anexos do pedido (nota fiscal etc.) — envio do arquivo "cru" no corpo, nome no cabeçalho X-Nome-Arquivo.
// ---------------------------------------------------------------------------
const ANEXO_MAX = 5 * 1024 * 1024;
const ANEXO_TIPOS = {
  pdf: { tipo: 'application/pdf', inline: true, confere: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  xml: { tipo: 'application/xml', inline: false, confere: (b) => /^(\uFEFF)?\s*</.test(b.subarray(0, 64).toString('utf8')) },
  jpg: { tipo: 'image/jpeg', inline: true, confere: (b) => b[0] === 0xff && b[1] === 0xd8 },
  jpeg: { tipo: 'image/jpeg', inline: true, confere: (b) => b[0] === 0xff && b[1] === 0xd8 },
  png: { tipo: 'image/png', inline: true, confere: (b) => b.subarray(1, 4).toString('latin1') === 'PNG' },
};
const extensao = (nome) => (String(nome).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1];

function listarAnexos(pedidoId) {
  return db.prepare('SELECT id, nome, tipo, tamanho, responsavel, criado_em FROM pedido_anexos WHERE pedido_id = ? ORDER BY id').all(pedidoId);
}

api.post('/pedidos/:id/anexos', express.raw({ type: () => true, limit: ANEXO_MAX + 1024 }), rota((req, res) => {
  const id = Number(req.params.id);
  carregarPedido(id); // 404 se não existir
  let nome;
  try { nome = decodeURIComponent(String(req.get('X-Nome-Arquivo') || '')); } catch { nome = ''; }
  nome = nome.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 150);
  const ext = extensao(nome);
  const def = ANEXO_TIPOS[ext];
  if (!nome || !def) falha(400, 'Tipo de arquivo não permitido. Envie PDF, XML, JPG ou PNG.');
  const dados = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!dados.length) falha(400, 'Arquivo vazio');
  if (dados.length > ANEXO_MAX) falha(413, 'Arquivo maior que 5 MB');
  if (!def.confere(dados)) falha(400, `O conteúdo do arquivo não corresponde a um ${ext.toUpperCase()} válido`);
  transacao(() => {
    db.prepare('INSERT INTO pedido_anexos (pedido_id, nome, tipo, tamanho, dados, responsavel, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, nome, def.tipo, dados.length, dados, req.usuario.nome, agora());
    const st = db.prepare('SELECT status FROM pedidos WHERE id = ?').get(id).status;
    historico(id, st, st, `Anexo adicionado: ${nome}`, req.usuario.nome);
  });
  res.status(201).json(listarAnexos(id));
}));

api.get('/pedidos/:id/anexos/:aid', (req, res) => {
  const a = db.prepare('SELECT nome, dados FROM pedido_anexos WHERE id = ? AND pedido_id = ?').get(Number(req.params.aid), Number(req.params.id));
  if (!a) return res.status(404).json({ erro: 'Anexo não encontrado' });
  const def = ANEXO_TIPOS[extensao(a.nome)] || { tipo: 'application/octet-stream', inline: false };
  const ascii = a.nome.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.setHeader('Content-Type', def.tipo);
  res.setHeader('Content-Disposition', `${def.inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(a.nome)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.setHeader('Cache-Control', 'private, no-cache');
  res.send(Buffer.from(a.dados));
});

api.delete('/pedidos/:id/anexos/:aid', rota((req, res) => {
  const id = Number(req.params.id);
  const a = db.prepare('SELECT nome FROM pedido_anexos WHERE id = ? AND pedido_id = ?').get(Number(req.params.aid), id);
  if (!a) falha(404, 'Anexo não encontrado');
  transacao(() => {
    db.prepare('DELETE FROM pedido_anexos WHERE id = ?').run(Number(req.params.aid));
    const st = db.prepare('SELECT status FROM pedidos WHERE id = ?').get(id).status;
    historico(id, st, st, `Anexo removido: ${a.nome}`, req.usuario.nome);
  });
  res.json(listarAnexos(id));
}));

api.post('/pedidos/:id/status', rota((req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  transacao(() => mudarStatus(id, b.para, b));
  res.json(carregarPedido(id));
}));

api.get('/pedidos/:id/email', rota((req, res) => {
  const p = carregarPedido(Number(req.params.id));
  const cfg = getConfig();
  res.json({ ...montarEmail(p), para: cfg.email_faturamento, cc: cfg.email_cc, pendencias: p.pendencias, smtp_configurado: smtpConfigurado() });
}));

api.post('/pedidos/:id/enviar-faturamento', rota(async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const p = carregarPedido(id);
  const cfg = getConfig();
  if (!['pronto', 'enviado_faturamento'].includes(p.status)) falha(409, 'O pedido precisa estar em "Pronto p/ faturar" para ser enviado ao faturamento');
  if (p.pendencias.length) falha(400, 'Preencha antes de enviar: ' + p.pendencias.join(', '));
  if (!cfg.email_faturamento) falha(400, 'Configure o e-mail do faturamento em Configurações');

  const email = montarEmail(p);
  await enviarEmail({ para: cfg.email_faturamento, cc: cfg.email_cc, ...email });

  transacao(() => {
    db.prepare('UPDATE pedidos SET email_enviado_em = ?, email_destinatarios = ? WHERE id = ?')
      .run(agora(), [cfg.email_faturamento, cfg.email_cc].filter(Boolean).join('; '), id);
    if (p.status === 'pronto') mudarStatus(id, 'enviado_faturamento', { observacao: `E-mail enviado para ${cfg.email_faturamento}`, responsavel: b.responsavel, viaEmail: true });
    else historico(id, p.status, p.status, `E-mail reenviado para ${cfg.email_faturamento}`, b.responsavel);
  });
  res.json(carregarPedido(id));
}));

app.use('/api', api);

// Em desenvolvimento a própria API serve o frontend (em produção quem serve é o nginx).
if (process.env.SERVIR_FRONTEND !== 'false') {
  const pub = process.env.FRONTEND_DIR || path.join(__dirname, '..', '..', 'web', 'public');
  app.use(express.static(pub));
}

app.use((err, req, res, _next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ erro: status >= 500 && !err.status ? 'Erro interno: ' + err.message : err.message });
});

const PORTA = Number(process.env.PORT || 3000);
app.listen(PORTA, () => console.log(`API de brindes ouvindo na porta ${PORTA}`));
