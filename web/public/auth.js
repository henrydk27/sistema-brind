'use strict';
/* Controle de Brindes — login, primeiro acesso, usuários e inicialização. Usa os utilitários de app.js. */

function telaAcesso(html) {
  document.body.classList.add('deslogado');
  if ($('#modal').open) modal.fechar();
  $('#app').innerHTML = `<div class="acesso"><div class="acesso-caixa">
    <div class="acesso-marca">🎁 Controle de Brindes</div>${html}</div></div>`;
  $('#app input')?.focus();
}

function mostrarErroAcesso(msg) {
  const el = $('#erro-acesso');
  el.textContent = msg;
  el.hidden = false;
}

function telaLogin(mensagem = '') {
  telaAcesso(`
    <h1>Entrar</h1>
    ${mensagem ? `<div class="alerta info">${esc(mensagem)}</div>` : ''}
    <form id="form-login" class="acesso-form">
      <label class="campo"><span>Usuário</span><input name="usuario" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label class="campo"><span>Senha</span><input name="senha" type="password" autocomplete="current-password" required></label>
      <label class="check"><input type="checkbox" name="lembrar"> Manter conectado neste computador</label>
      <div class="alerta erro" id="erro-acesso" hidden></div>
      <button class="btn primario" type="submit">Entrar</button>
    </form>
    <p class="mudo acesso-dica">Esqueceu a senha? Peça ao administrador para redefinir.</p>`);
  $('#form-login').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#form-login button');
    btn.disabled = true;
    try {
      const r = await api('/auth/login', { metodo: 'POST', corpo: lerForm(e.target) });
      await entrar(r.usuario);
    } catch (err) {
      mostrarErroAcesso(err.message);
      $('#form-login [name=senha]')?.select();
    } finally {
      btn.disabled = false;
    }
  };
}

function telaPrimeiroAcesso() {
  telaAcesso(`
    <h1>Primeiro acesso</h1>
    <p class="mudo">Crie o usuário <b>administrador</b>. Depois cadastre os demais usuários na tela Usuários.</p>
    <form id="form-inicial" class="acesso-form">
      <label class="campo"><span>Seu nome</span><input name="nome" autocomplete="name" required></label>
      <label class="campo"><span>Usuário (login)</span><input name="usuario" autocomplete="username" autocapitalize="none" spellcheck="false" required placeholder="ex.: henry"></label>
      <label class="campo"><span>E-mail (opcional)</span><input name="email" type="email" autocomplete="email"></label>
      <label class="campo"><span>Senha (mínimo 6 caracteres)</span><input name="senha" type="password" autocomplete="new-password" minlength="6" required></label>
      <label class="campo"><span>Repita a senha</span><input name="senha2" type="password" autocomplete="new-password" required></label>
      <div class="alerta erro" id="erro-acesso" hidden></div>
      <button class="btn primario" type="submit">Criar administrador e entrar</button>
    </form>`);
  $('#form-inicial').onsubmit = async (e) => {
    e.preventDefault();
    const d = lerForm(e.target);
    if (d.senha !== d.senha2) return mostrarErroAcesso('As senhas não conferem');
    try {
      const r = await api('/auth/configurar', { metodo: 'POST', corpo: d });
      await entrar(r.usuario);
    } catch (err) {
      mostrarErroAcesso(err.message);
    }
  };
}

let expirando = false;
function sessaoExpirada() {
  if (expirando || !USUARIO) return;
  expirando = true;
  USUARIO = null;
  saidaPendente = null;
  telaLogin('Sua sessão expirou. Entre novamente para continuar.');
  setTimeout(() => (expirando = false), 500);
}

async function entrar(usuario) {
  USUARIO = usuario;
  document.body.classList.remove('deslogado');
  $$('[data-admin]').forEach((el) => (el.hidden = !ehAdmin()));
  $('#usuario-topo').innerHTML = `
    <span class="usuario-nome" title="Login: ${esc(usuario.usuario)}">${esc(usuario.nome)}${ehAdmin() ? ' <small>admin</small>' : ''}</span>
    <button class="btn-topo" id="btn-senha" type="button">Alterar senha</button>
    <button class="btn-topo" id="btn-sair" type="button">Sair</button>`;
  $('#btn-sair').onclick = async () => {
    if (saidaPendente?.() && !confirm('Há alterações não salvas. Sair mesmo assim?')) return;
    await api('/auth/logout', { metodo: 'POST', corpo: {} }).catch(() => {});
    USUARIO = null;
    saidaPendente = null;
    telaLogin('Você saiu do sistema.');
  };
  $('#btn-senha').onclick = formMinhaSenha;
  $('#app').innerHTML = '<p class="carregando">Carregando…</p>';
  await carregarBase();
  navegar();
}

function formMinhaSenha() {
  modal.abrir({
    titulo: 'Alterar minha senha',
    corpo: `<div class="grade">
      <label class="campo inteiro obrigatorio"><span>Senha atual</span><input name="senha_atual" type="password" autocomplete="current-password"></label>
      <label class="campo inteiro obrigatorio"><span>Nova senha (mínimo 6 caracteres)</span><input name="nova_senha" type="password" autocomplete="new-password"></label>
      <label class="campo inteiro obrigatorio"><span>Repita a nova senha</span><input name="nova_senha2" type="password" autocomplete="new-password"></label>
    </div><p class="mudo">Outros computadores conectados com o seu usuário serão desconectados.</p>`,
    botoes: [
      { texto: 'Cancelar' },
      {
        texto: 'Alterar senha', classe: 'primario', acao: async () => {
          const d = lerForm($('#modal-corpo'));
          if (d.nova_senha !== d.nova_senha2) { aviso('As senhas não conferem', 'erro'); return false; }
          await tentar(() => api('/auth/senha', { metodo: 'POST', corpo: d }), 'Senha alterada');
        },
      },
    ],
  });
}

// ---- Tela de usuários (somente admin) ----------------------------------------
const PERFIL_NOME = { admin: 'Administrador', usuario: 'Usuário' };

async function telaUsuarios() {
  const lista = await api('/usuarios');
  $('#app').innerHTML = `
    <div class="pagina-topo"><h1>Usuários</h1>
      <div class="acoes"><button class="btn primario" id="novo">+ Cadastrar usuário</button></div></div>
    <div class="alerta info"><b>Administrador:</b> acesso total, inclusive Usuários e Configurações.
      &nbsp; <b>Usuário:</b> pedidos, brindes, estoque e clientes.</div>
    <div class="cartao"><div class="tabela-wrap"><table class="tabela">
      <thead><tr><th>Nome</th><th>Usuário</th><th>E-mail</th><th>Perfil</th><th>Último acesso</th><th></th></tr></thead>
      <tbody>${lista.map((u) => `<tr class="${u.ativo ? '' : 'inativo'}">
        <td><b>${esc(u.nome)}</b>${u.ativo ? '' : ' <span class="tag cancelado">inativo</span>'}${u.id === USUARIO.id ? ' <span class="tag">você</span>' : ''}</td>
        <td>${esc(u.usuario)}</td><td>${esc(u.email || '—')}</td><td>${PERFIL_NOME[u.perfil] || esc(u.perfil)}</td><td>${dataHora(u.ultimo_acesso)}</td>
        <td class="direita" style="white-space:nowrap">
          <button class="btn pequeno" data-senha="${u.id}">Redefinir senha</button>
          <button class="btn pequeno" data-editar="${u.id}">Editar</button></td></tr>`).join('')}</tbody>
    </table></div></div>`;
  const porId = Object.fromEntries(lista.map((u) => [u.id, u]));
  $('#novo').onclick = () => formUsuario(null);
  $$('[data-editar]').forEach((b) => (b.onclick = () => formUsuario(porId[b.dataset.editar])));
  $$('[data-senha]').forEach((b) => (b.onclick = () => formRedefinirSenha(porId[b.dataset.senha])));
}

function formUsuario(u) {
  const novo = !u;
  u = u || { perfil: 'usuario', ativo: true };
  modal.abrir({
    titulo: novo ? 'Cadastrar usuário' : `Editar ${u.nome}`,
    corpo: `<div class="grade">
      ${campo('nome', 'Nome', u.nome, { obrigatorio: true, classe: 'largo' })}
      ${campo('usuario', 'Usuário (login)', u.usuario, { obrigatorio: true, attrs: 'autocapitalize="none" autocomplete="off" spellcheck="false"' })}
      ${campo('email', 'E-mail', u.email, { tipo: 'email' })}
      <label class="campo obrigatorio"><span>Perfil</span><select name="perfil">
        ${Object.entries(PERFIL_NOME).map(([k, v]) => `<option value="${k}" ${u.perfil === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      ${novo ? campo('senha', 'Senha inicial (mín. 6)', '', { tipo: 'password', obrigatorio: true, attrs: 'autocomplete="new-password"' }) : ''}
      <label class="check inteiro"><input type="checkbox" name="ativo" ${u.ativo ? 'checked' : ''}> Ativo (pode entrar no sistema)</label>
    </div>${novo ? '<p class="mudo">Passe a senha inicial para a pessoa. Ela pode trocar em "Alterar senha", no topo.</p>' : ''}`,
    botoes: [
      { texto: 'Cancelar' },
      {
        texto: 'Salvar', classe: 'primario', acao: async () => {
          const d = lerForm($('#modal-corpo'));
          await tentar(() => (novo ? api('/usuarios', { metodo: 'POST', corpo: d }) : api(`/usuarios/${u.id}`, { metodo: 'PUT', corpo: d })), 'Usuário salvo');
          if (!novo && u.id === USUARIO.id) {
            // Alterou o próprio cadastro: atualiza o topo (nome/perfil).
            const est = await api('/auth/estado');
            if (est.usuario) { modal.fechar(); await entrar(est.usuario); return; }
          }
          telaUsuarios();
        },
      },
    ],
  });
}

function formRedefinirSenha(u) {
  modal.abrir({
    titulo: `Redefinir senha de ${u.nome}`,
    corpo: `<div class="grade">
      ${campo('senha', 'Nova senha (mín. 6)', '', { tipo: 'password', obrigatorio: true, classe: 'inteiro', attrs: 'autocomplete="new-password"' })}
    </div><p class="mudo">${u.id === USUARIO.id ? 'Seus outros computadores serão desconectados.' : 'A pessoa será desconectada e deverá entrar com a nova senha.'}</p>`,
    botoes: [
      { texto: 'Cancelar' },
      {
        texto: 'Redefinir', classe: 'primario', acao: async () => {
          await tentar(() => api(`/usuarios/${u.id}/senha`, { metodo: 'POST', corpo: lerForm($('#modal-corpo')) }), 'Senha redefinida');
        },
      },
    ],
  });
}

// ---- Inicialização ---------------------------------------------------------------
(async function iniciar() {
  // Pergunta antes de sair de um pedido com alterações não salvas.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (a && saidaPendente?.() && !confirm('Há alterações não salvas neste pedido. Sair mesmo assim?')) e.preventDefault();
  }, true);

  let estado;
  try {
    estado = await api('/auth/estado');
  } catch (e) {
    $('#app').innerHTML = `<div class="alerta erro">Não foi possível conectar à API: ${esc(e.message)}</div>`;
    return;
  }
  if (!estado.configurado) return telaPrimeiroAcesso();
  if (!estado.usuario) return telaLogin();
  try { await entrar(estado.usuario); } catch (e) { $('#app').innerHTML = `<div class="alerta erro">${esc(e.message)}</div>`; }
})();
