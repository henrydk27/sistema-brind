'use strict';
// Autenticação: usuários com senha (scrypt), sessões em cookie HttpOnly e perfis (admin / usuario).
const crypto = require('node:crypto');
const express = require('express');
const { db, transacao, agora } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS usuarios (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nome          TEXT NOT NULL,
  usuario       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email         TEXT,
  senha_hash    TEXT NOT NULL,
  perfil        TEXT NOT NULL DEFAULT 'usuario',   -- admin | usuario
  ativo         INTEGER NOT NULL DEFAULT 1,
  ultimo_acesso TEXT,
  criado_em     TEXT NOT NULL,
  atualizado_em TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessoes (
  token_hash  TEXT PRIMARY KEY,
  usuario_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em   TEXT NOT NULL,
  expira_em   TEXT NOT NULL,
  duracao_ms  INTEGER NOT NULL,
  ip          TEXT,
  navegador   TEXT
);
`);

const COOKIE = 'brindes_sessao';
const DURACAO_PADRAO = 12 * 60 * 60 * 1000;        // 12 h sem uso
const DURACAO_LEMBRAR = 30 * 24 * 60 * 60 * 1000;  // 30 dias com "manter conectado"
const PERFIS = ['admin', 'usuario'];
const SENHA_MIN = 6;

// ---- Senhas ---------------------------------------------------------------
function gerarHash(senha) {
  const sal = crypto.randomBytes(16);
  const hash = crypto.scryptSync(senha, sal, 64);
  return `scrypt$${sal.toString('hex')}$${hash.toString('hex')}`;
}
function conferirSenha(senha, armazenado) {
  const [alg, salHex, hashHex] = String(armazenado || '').split('$');
  if (alg !== 'scrypt' || !salHex || !hashHex) return false;
  const esperado = Buffer.from(hashHex, 'hex');
  const calculado = crypto.scryptSync(String(senha), Buffer.from(salHex, 'hex'), esperado.length);
  return crypto.timingSafeEqual(esperado, calculado);
}
// Hash fixo para gastar o mesmo tempo quando o usuário não existe (não revela quais logins existem).
const HASH_FALSO = gerarHash(crypto.randomBytes(8).toString('hex'));

function validarSenha(senha) {
  if (typeof senha !== 'string' || senha.length < SENHA_MIN) {
    const e = new Error(`A senha precisa ter pelo menos ${SENHA_MIN} caracteres`); e.status = 400; throw e;
  }
}

// ---- Sessões --------------------------------------------------------------
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

function lerCookie(req, nome) {
  for (const parte of String(req.headers.cookie || '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return null;
}

function gravarCookie(req, res, valor, maxAgeMs) {
  const partes = [`${COOKIE}=${encodeURIComponent(valor)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (req.secure) partes.push('Secure');
  partes.push(maxAgeMs > 0 ? `Max-Age=${Math.floor(maxAgeMs / 1000)}` : 'Max-Age=0');
  res.setHeader('Set-Cookie', partes.join('; '));
}

function criarSessao(req, res, usuarioId, lembrar) {
  const token = crypto.randomBytes(32).toString('base64url');
  const duracao = lembrar ? DURACAO_LEMBRAR : DURACAO_PADRAO;
  db.prepare(`INSERT INTO sessoes (token_hash, usuario_id, criado_em, expira_em, duracao_ms, ip, navegador)
              VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(sha256(token), usuarioId, agora(), new Date(Date.now() + duracao).toISOString(), duracao,
      req.ip || null, String(req.headers['user-agent'] || '').slice(0, 200));
  db.prepare('UPDATE usuarios SET ultimo_acesso = ? WHERE id = ?').run(agora(), usuarioId);
  gravarCookie(req, res, token, duracao);
}

function encerrarSessoesDoUsuario(usuarioId, excetoHash = null) {
  db.prepare('DELETE FROM sessoes WHERE usuario_id = ? AND token_hash IS NOT ?').run(usuarioId, excetoHash);
}

const publico = (u) => u && ({ id: u.id, nome: u.nome, usuario: u.usuario, email: u.email, perfil: u.perfil, ativo: !!u.ativo, ultimo_acesso: u.ultimo_acesso });

/** Middleware: identifica o usuário pela sessão (não bloqueia). */
function identificar(req, res, next) {
  const token = lerCookie(req, COOKIE);
  if (!token) return next();
  const h = sha256(token);
  const s = db.prepare(`SELECT s.*, u.id AS uid, u.nome, u.usuario, u.email, u.perfil, u.ativo, u.ultimo_acesso
                        FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = ?`).get(h);
  if (!s || !s.ativo || new Date(s.expira_em) < new Date()) {
    if (s) db.prepare('DELETE FROM sessoes WHERE token_hash = ?').run(h);
    gravarCookie(req, res, '', 0);
    return next();
  }
  // Renova a validade (sessão deslizante), no máximo uma vez por minuto.
  const novaExp = Date.now() + s.duracao_ms;
  if (novaExp - new Date(s.expira_em).getTime() > 60_000) {
    db.prepare('UPDATE sessoes SET expira_em = ? WHERE token_hash = ?').run(new Date(novaExp).toISOString(), h);
    gravarCookie(req, res, token, s.duracao_ms);
  }
  req.usuario = { id: s.uid, nome: s.nome, usuario: s.usuario, email: s.email, perfil: s.perfil };
  req.sessaoHash = h;
  next();
}

function exigirLogin(req, res, next) {
  if (!req.usuario) return res.status(401).json({ erro: 'Sessão expirada. Faça login novamente.' });
  next();
}
function exigirAdmin(req, res, next) {
  if (!req.usuario) return res.status(401).json({ erro: 'Sessão expirada. Faça login novamente.' });
  if (req.usuario.perfil !== 'admin') return res.status(403).json({ erro: 'Apenas administradores podem fazer isso' });
  next();
}

// ---- Proteção contra tentativas repetidas ---------------------------------
const tentativas = new Map(); // chave -> { n, ate }
const LIMITE = 8;
const BLOQUEIO_MS = 15 * 60 * 1000;
function bloqueado(chave) {
  const t = tentativas.get(chave);
  if (!t) return false;
  if (t.ate && t.ate > Date.now()) return true;
  if (t.ate && t.ate <= Date.now()) tentativas.delete(chave);
  return false;
}
const LIMITE_CONTA = 20;
function registrarFalha(chave, limite = LIMITE) {
  const t = tentativas.get(chave) || { n: 0, ate: 0 };
  t.n += 1;
  if (t.n >= limite) { t.ate = Date.now() + BLOQUEIO_MS; t.n = 0; }
  tentativas.set(chave, t);
}

// Limpeza periódica de sessões vencidas.
setInterval(() => db.prepare('DELETE FROM sessoes WHERE expira_em < ?').run(agora()), 60 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------
const rotas = express.Router();
const txt = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const totalUsuarios = () => db.prepare('SELECT COUNT(*) AS n FROM usuarios').get().n;
const falhar = (status, msg) => { const e = new Error(msg); e.status = status; throw e; };

rotas.get('/auth/estado', (req, res) => {
  res.json({ configurado: totalUsuarios() > 0, usuario: req.usuario || null });
});

// Primeiro acesso: cria o administrador (só funciona enquanto não existe nenhum usuário).
rotas.post('/auth/configurar', (req, res) => {
  const b = req.body || {};
  const nome = txt(b.nome), usuario = txt(b.usuario)?.toLowerCase();
  if (!nome || !usuario) falhar(400, 'Informe nome e usuário');
  validarSenha(b.senha);
  const id = transacao(() => {
    if (totalUsuarios() > 0) falhar(409, 'O sistema já foi configurado. Faça login.');
    const r = db.prepare(`INSERT INTO usuarios (nome, usuario, email, senha_hash, perfil, criado_em, atualizado_em)
                          VALUES (?, ?, ?, ?, 'admin', ?, ?)`).run(nome, usuario, txt(b.email), gerarHash(b.senha), agora(), agora());
    return Number(r.lastInsertRowid);
  });
  criarSessao(req, res, id, false);
  res.status(201).json({ usuario: publico(db.prepare('SELECT * FROM usuarios WHERE id = ?').get(id)) });
});

rotas.post('/auth/login', (req, res) => {
  const b = req.body || {};
  const login = txt(b.usuario)?.toLowerCase() || '';
  const chave = `${req.ip}|${login}`;
  const chaveConta = `conta|${login}`; // limite por conta, independente do IP
  if (bloqueado(chave) || bloqueado(chaveConta)) falhar(429, 'Muitas tentativas. Aguarde 15 minutos e tente de novo.');
  const u = db.prepare('SELECT * FROM usuarios WHERE usuario = ?').get(login);
  const ok = conferirSenha(String(b.senha || ''), u ? u.senha_hash : HASH_FALSO);
  if (!u || !ok) { registrarFalha(chave); registrarFalha(chaveConta, LIMITE_CONTA); falhar(401, 'Usuário ou senha incorretos'); }
  if (!u.ativo) falhar(403, 'Usuário desativado. Fale com o administrador.');
  tentativas.delete(chave);
  tentativas.delete(chaveConta);
  criarSessao(req, res, u.id, Boolean(b.lembrar));
  res.json({ usuario: publico(u) });
});

rotas.post('/auth/logout', (req, res) => {
  if (req.sessaoHash) db.prepare('DELETE FROM sessoes WHERE token_hash = ?').run(req.sessaoHash);
  gravarCookie(req, res, '', 0);
  res.status(204).end();
});

rotas.post('/auth/senha', exigirLogin, (req, res) => {
  const b = req.body || {};
  const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(req.usuario.id);
  if (!conferirSenha(String(b.senha_atual || ''), u.senha_hash)) falhar(400, 'Senha atual incorreta');
  validarSenha(b.nova_senha);
  db.prepare('UPDATE usuarios SET senha_hash = ?, atualizado_em = ? WHERE id = ?').run(gerarHash(b.nova_senha), agora(), u.id);
  encerrarSessoesDoUsuario(u.id, req.sessaoHash); // desconecta os outros dispositivos
  res.status(204).end();
});

// ---- Administração de usuários --------------------------------------------
rotas.get('/usuarios', exigirAdmin, (req, res) => {
  res.json(db.prepare('SELECT * FROM usuarios ORDER BY ativo DESC, nome').all().map(publico));
});

function dadosUsuario(b) {
  const d = { nome: txt(b.nome), usuario: txt(b.usuario)?.toLowerCase(), email: txt(b.email), perfil: b.perfil, ativo: b.ativo === undefined ? 1 : (b.ativo ? 1 : 0) };
  if (!d.nome || !d.usuario) falhar(400, 'Informe nome e usuário');
  if (!/^[a-z0-9._-]{2,40}$/.test(d.usuario)) falhar(400, 'Usuário deve ter de 2 a 40 caracteres: letras sem acento, números, ponto, hífen ou _');
  if (!PERFIS.includes(d.perfil)) falhar(400, 'Perfil inválido');
  return d;
}
function checarUnico(usuario, id = 0) {
  if (db.prepare('SELECT id FROM usuarios WHERE usuario = ? AND id <> ?').get(usuario, id)) falhar(409, `O usuário "${usuario}" já existe`);
}
function garantirUmAdmin(idAlterado, novoPerfil, novoAtivo) {
  if (novoPerfil === 'admin' && novoAtivo) return;
  const outros = db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE perfil = 'admin' AND ativo = 1 AND id <> ?").get(idAlterado).n;
  if (outros === 0) falhar(409, 'O sistema precisa de pelo menos um administrador ativo');
}

rotas.post('/usuarios', exigirAdmin, (req, res) => {
  const d = dadosUsuario(req.body || {});
  validarSenha(req.body.senha);
  checarUnico(d.usuario);
  const r = db.prepare(`INSERT INTO usuarios (nome, usuario, email, senha_hash, perfil, ativo, criado_em, atualizado_em)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(d.nome, d.usuario, d.email, gerarHash(req.body.senha), d.perfil, d.ativo, agora(), agora());
  res.status(201).json(publico(db.prepare('SELECT * FROM usuarios WHERE id = ?').get(Number(r.lastInsertRowid))));
});

rotas.put('/usuarios/:id', exigirAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT id FROM usuarios WHERE id = ?').get(id)) falhar(404, 'Usuário não encontrado');
  const d = dadosUsuario(req.body || {});
  checarUnico(d.usuario, id);
  transacao(() => {
    garantirUmAdmin(id, d.perfil, d.ativo);
    db.prepare('UPDATE usuarios SET nome = ?, usuario = ?, email = ?, perfil = ?, ativo = ?, atualizado_em = ? WHERE id = ?')
      .run(d.nome, d.usuario, d.email, d.perfil, d.ativo, agora(), id);
    if (!d.ativo) encerrarSessoesDoUsuario(id);
  });
  res.json(publico(db.prepare('SELECT * FROM usuarios WHERE id = ?').get(id)));
});

rotas.post('/usuarios/:id/senha', exigirAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT id FROM usuarios WHERE id = ?').get(id)) falhar(404, 'Usuário não encontrado');
  validarSenha(req.body?.senha);
  db.prepare('UPDATE usuarios SET senha_hash = ?, atualizado_em = ? WHERE id = ?').run(gerarHash(req.body.senha), agora(), id);
  encerrarSessoesDoUsuario(id, id === req.usuario.id ? req.sessaoHash : null);
  res.status(204).end();
});

module.exports = { identificar, exigirLogin, exigirAdmin, rotas };
