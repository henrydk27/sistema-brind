'use strict';
/* Controle de Brindes — frontend (JavaScript puro, sem build). */

// ===========================================================================
// Utilidades
// ===========================================================================
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const kg = (n) => n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const qtd = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const dataHora = (iso) => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
const numBR = (v) => { if (v === null || v === undefined || String(v).trim() === '') return null; const n = Number(String(v).replace(/\./g, (m, i, s) => (s.includes(',') ? '' : m)).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const paraInput = (n) => (n === null || n === undefined ? '' : String(n).replace('.', ','));

const responsavel = () => $('#responsavel').value.trim();

async function api(caminho, { metodo = 'GET', corpo } = {}) {
  const r = await fetch('/api' + caminho, {
    method: metodo,
    headers: corpo ? { 'Content-Type': 'application/json' } : {},
    body: corpo ? JSON.stringify({ responsavel: responsavel() || null, ...corpo }) : undefined,
  });
  if (r.status === 204) return null;
  const dados = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(dados.erro || `Erro ${r.status}`);
  return dados;
}

function aviso(msg, tipo = '') {
  const el = document.createElement('div');
  el.className = `aviso ${tipo}`;
  el.textContent = msg;
  $('#avisos').append(el);
  setTimeout(() => el.remove(), tipo === 'erro' ? 7000 : 3500);
}

async function tentar(fn, msgOk) {
  try {
    const r = await fn();
    if (msgOk) aviso(msgOk, 'ok');
    return r;
  } catch (e) {
    aviso(e.message, 'erro');
    throw e;
  }
}

// ---- Modal ----------------------------------------------------------------
const modal = {
  abrir({ titulo, corpo, botoes = [], largo = false, aoAbrir }) {
    const d = $('#modal');
    d.classList.toggle('largo', largo);
    $('#modal-titulo').textContent = titulo;
    $('#modal-corpo').innerHTML = corpo;
    const rod = $('#modal-rodape');
    rod.innerHTML = '';
    for (const b of botoes) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `btn ${b.classe || ''}`;
      el.textContent = b.texto;
      el.onclick = async () => {
        if (!b.acao) return modal.fechar();
        el.disabled = true;
        try { if ((await b.acao()) !== false) modal.fechar(); } catch { /* aviso já exibido */ } finally { el.disabled = false; }
      };
      rod.append(el);
    }
    if (!d.open) d.showModal();
    aoAbrir?.($('#modal-corpo'));
    $('#modal-corpo input:not([type=hidden]):not([disabled]), #modal-corpo select, #modal-corpo textarea')?.focus();
  },
  fechar() { $('#modal').close(); },
};
$('#modal [data-fechar]').onclick = () => modal.fechar();
$('#modal-form').addEventListener('submit', (e) => e.preventDefault());

function confirmar(titulo, texto, { botao = 'Confirmar', classe = 'primario', campo } = {}) {
  return new Promise((ok) => {
    let resolvido = false;
    const fim = (v) => { if (!resolvido) { resolvido = true; ok(v); } };
    modal.abrir({
      titulo,
      corpo: `<p>${texto}</p>${campo ? `<label class="campo ${campo.obrigatorio ? 'obrigatorio' : ''}"><span>${esc(campo.rotulo)}</span>
              ${campo.multilinha ? `<textarea id="conf-campo">${esc(campo.valor || '')}</textarea>` : `<input id="conf-campo" value="${esc(campo.valor || '')}">`}</label>` : ''}`,
      botoes: [
        { texto: 'Voltar', acao: () => fim(null) },
        {
          texto: botao, classe, acao: () => {
            const v = campo ? $('#conf-campo').value.trim() : true;
            if (campo?.obrigatorio && !v) { aviso(`Preencha: ${campo.rotulo}`, 'erro'); return false; }
            fim(v === '' ? true : v);
          },
        },
      ],
    });
    $('#modal').addEventListener('close', () => fim(null), { once: true });
  });
}

// ---- Dados compartilhados -------------------------------------------------
let CONFIG = null;
let STATUS_LISTA = [];
async function carregarBase() {
  [CONFIG, STATUS_LISTA] = await Promise.all([api('/config'), api('/status')]);
}
const nomeStatus = (id) => STATUS_LISTA.find((s) => s.id === id)?.nome || id;
const FLUXO = ['rascunho', 'em_separacao', 'embalado', 'pronto', 'enviado_faturamento', 'nf_emitida', 'despachado'];

function campo(nome, rotulo, valor, { tipo = 'text', classe = '', obrigatorio = false, lista, desabilitado = false, attrs = '' } = {}) {
  return `<label class="campo ${classe} ${obrigatorio ? 'obrigatorio' : ''}"><span>${esc(rotulo)}</span>
    <input name="${nome}" type="${tipo}" value="${esc(valor ?? '')}" ${lista ? `list="${lista}"` : ''} ${desabilitado ? 'disabled' : ''} ${attrs}></label>`;
}
const datalist = (id, itens) => `<datalist id="${id}">${(itens || []).map((v) => `<option value="${esc(v)}">`).join('')}</datalist>`;
const lerForm = (raiz) => Object.fromEntries($$('[name]', raiz).map((el) => [el.name, el.type === 'checkbox' ? el.checked : el.value]));

// ===========================================================================
// Roteamento
// ===========================================================================
const rotas = [
  [/^#\/pedidos\/novo$/, () => telaPedido(null)],
  [/^#\/pedidos\/(\d+)$/, (m) => telaPedido(Number(m[1]))],
  [/^#\/pedidos$/, () => telaPedidos()],
  [/^#\/brindes$/, () => telaBrindes()],
  [/^#\/estoque$/, () => telaEstoque()],
  [/^#\/clientes$/, () => telaClientes()],
  [/^#\/config$/, () => telaConfig()],
];

let saidaPendente = null; // função que avisa se há alterações não salvas
async function navegar() {
  const hash = location.hash || '#/pedidos';
  const menu = hash.split('/')[1];
  $$('.menu a').forEach((a) => a.classList.toggle('ativo', a.dataset.menu === menu));
  saidaPendente = null;
  for (const [re, fn] of rotas) {
    const m = hash.match(re);
    if (m) {
      try { await fn(m); } catch (e) { $('#app').innerHTML = `<div class="alerta erro">${esc(e.message)}</div>`; }
      return;
    }
  }
  location.hash = '#/pedidos';
}
window.addEventListener('hashchange', navegar);
window.addEventListener('beforeunload', (e) => { if (saidaPendente?.()) { e.preventDefault(); e.returnValue = ''; } });

// ===========================================================================
// Tela: lista de pedidos
// ===========================================================================
let filtroStatus = '';
async function telaPedidos() {
  const [painel, pedidos] = await Promise.all([
    api('/painel'),
    api(`/pedidos?status=${encodeURIComponent(filtroStatus)}&busca=${encodeURIComponent($('#busca-pedidos')?.value || '')}`),
  ]);
  const cont = Object.fromEntries(painel.porStatus.map((s) => [s.status, s.n]));
  const total = painel.porStatus.reduce((s, x) => s + x.n, 0);

  $('#app').innerHTML = `
    <div class="pagina-topo"><h1>Pedidos de brindes</h1>
      <div class="acoes"><a class="btn primario" href="#/pedidos/novo">+ Novo pedido</a></div></div>

    ${painel.estoqueBaixo.length ? `<div class="alerta"><b>Estoque baixo (${painel.estoqueBaixo.length}):</b>
      ${painel.estoqueBaixo.slice(0, 8).map((p) => `${esc(p.codigo || p.descricao)} (${qtd(p.estoque)})`).join(', ')}${painel.estoqueBaixo.length > 8 ? '…' : ''}
      — <a href="#/brindes">ver brindes</a></div>` : ''}

    <div class="chips">
      <button class="chip ${filtroStatus === '' ? 'ativo' : ''}" data-status=""><b>${total}</b><span>Todos</span></button>
      ${[...FLUXO, 'cancelado'].map((s) => `<button class="chip ${filtroStatus === s ? 'ativo' : ''}" data-status="${s}"><b>${cont[s] || 0}</b><span>${esc(nomeStatus(s))}</span></button>`).join('')}
    </div>

    <div class="cartao">
      <div class="filtros"><input id="busca-pedidos" type="search" placeholder="Buscar por nº, cliente, CNPJ ou NF…"></div>
      <div class="tabela-wrap"><table class="tabela">
        <thead><tr><th>Nº</th><th>Status</th><th>Cliente</th><th>CNPJ/CPF</th><th class="num">Itens</th><th class="num">Qtd</th><th class="num">Valor</th><th>NF</th><th>Solicitante</th><th>Atualizado</th></tr></thead>
        <tbody>${pedidos.length ? pedidos.map((p) => `
          <tr class="clicavel" data-id="${p.id}">
            <td><b>#${p.id}</b></td><td><span class="tag ${p.status}">${esc(p.status_nome)}</span></td>
            <td>${esc(p.cliente_nome || '—')}</td><td>${esc(p.cliente_documento || '—')}</td>
            <td class="num">${p.itens}</td><td class="num">${qtd(p.quantidade)}</td><td class="num">${brl(p.valor)}</td>
            <td>${esc(p.nf_numero || '—')}</td><td>${esc(p.solicitante || '—')}</td><td>${dataHora(p.atualizado_em)}</td>
          </tr>`).join('') : '<tr><td colspan="10" class="vazio">Nenhum pedido encontrado.</td></tr>'}</tbody>
      </table></div>
    </div>`;

  $$('.chip').forEach((b) => (b.onclick = () => { filtroStatus = b.dataset.status; telaPedidos(); }));
  $$('tr[data-id]').forEach((tr) => (tr.onclick = () => (location.hash = `#/pedidos/${tr.dataset.id}`)));
  const busca = $('#busca-pedidos');
  busca.value = sessionStorage.getItem('buscaPedidos') || '';
  let t;
  busca.oninput = () => { clearTimeout(t); t = setTimeout(async () => { sessionStorage.setItem('buscaPedidos', busca.value); const pos = busca.selectionStart; await telaPedidos(); const b = $('#busca-pedidos'); b.focus(); b.setSelectionRange(pos, pos); }, 300); };
}

// ===========================================================================
// Tela: pedido (novo / detalhe)
// ===========================================================================
async function telaPedido(id) {
  const produtos = await api('/produtos');
  let p;
  if (id) p = await api(`/pedidos/${id}`);
  else {
    p = {
      id: null, status: 'rascunho', itens: [], historico: [], proximos_status: [], pendencias: [],
      transporte_nome: CONFIG.transporte_nome, transporte_cnpj: CONFIG.transporte_cnpj, frete: CONFIG.frete_padrao,
      tm: CONFIG.tm_padrao, peso_embalagem: CONFIG.peso_embalagem_padrao, solicitante: responsavel(),
    };
  }
  const editavelCab = ['rascunho', 'em_separacao', 'embalado', 'pronto'].includes(p.status);
  const editavelItens = p.status === 'rascunho';
  let itens = p.itens.map((i) => ({ ...i }));
  let sujo = false;
  saidaPendente = () => sujo;

  const idxAtual = FLUXO.indexOf(p.status);
  const etapas = FLUXO.map((s, i) => `<div class="etapa ${p.status !== 'cancelado' && i < idxAtual ? 'feita' : ''} ${s === p.status ? 'atual' : ''}">${esc(nomeStatus(s))}</div>`).join('');
  const dis = !editavelCab;

  $('#app').innerHTML = `
    <div class="pagina-topo">
      <h1>${p.id ? `Pedido #${p.id}` : 'Novo pedido'} ${p.id ? `<span class="tag ${p.status}">${esc(nomeStatus(p.status))}</span>` : ''}</h1>
      <div class="acoes"><a class="btn" href="#/pedidos">← Voltar</a>
        ${p.id && p.status === 'rascunho' ? '<button class="btn perigo" id="excluir">Excluir</button>' : ''}
        ${editavelCab || p.id ? '<button class="btn primario" id="salvar">Salvar</button>' : ''}</div>
    </div>

    ${p.id ? `<div class="cartao">
      ${p.status === 'cancelado' ? '<div class="alerta erro">Pedido cancelado. O estoque foi devolvido.</div>' : `<div class="etapas">${etapas}</div>`}
      <div class="barra-acoes" id="acoes-status"></div>
      ${p.email_enviado_em ? `<p class="mudo mt">E-mail ao faturamento enviado em ${dataHora(p.email_enviado_em)} para ${esc(p.email_destinatarios)}.</p>` : ''}
    </div>` : '<div class="alerta info">Preencha o que já souber. Os dados do cliente e os fiscais podem ser completados até o pedido estar pronto para faturar.</div>'}

    ${p.id && p.pendencias.length && !['nf_emitida', 'despachado', 'cancelado', 'enviado_faturamento'].includes(p.status)
      ? `<div class="alerta"><b>Faltam para enviar ao faturamento:</b><ul>${p.pendencias.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}

    <form id="form-pedido" autocomplete="off">
      <div class="cartao">
        <h2>Cliente</h2>
        <input type="hidden" name="cliente_id" value="${esc(p.cliente_id ?? '')}">
        <div class="grade">
          <div class="campo largo busca-cliente"><label class="campo obrigatorio"><span>Nome / razão social</span>
            <input name="cliente_nome" value="${esc(p.cliente_nome ?? '')}" ${dis ? 'disabled' : ''} placeholder="Digite para buscar nos clientes cadastrados"></label>
            <div class="sugestoes" hidden></div></div>
          ${campo('cliente_documento', 'CNPJ / CPF', p.cliente_documento, { desabilitado: dis, obrigatorio: true })}
          ${campo('cliente_ie', 'Inscrição estadual', p.cliente_ie, { desabilitado: dis })}
          ${campo('cliente_cep', 'CEP', p.cliente_cep, { desabilitado: dis })}
          ${campo('cliente_endereco', 'Endereço (rua)', p.cliente_endereco, { desabilitado: dis, classe: 'largo', obrigatorio: true })}
          ${campo('cliente_numero', 'Número', p.cliente_numero, { desabilitado: dis })}
          ${campo('cliente_complemento', 'Complemento', p.cliente_complemento, { desabilitado: dis })}
          ${campo('cliente_bairro', 'Bairro', p.cliente_bairro, { desabilitado: dis })}
          ${campo('cliente_cidade', 'Cidade', p.cliente_cidade, { desabilitado: dis, obrigatorio: true })}
          ${campo('cliente_uf', 'UF', p.cliente_uf, { desabilitado: dis, obrigatorio: true, attrs: 'maxlength="2" style="text-transform:uppercase"' })}
          ${campo('cliente_telefone', 'Telefone', p.cliente_telefone, { desabilitado: dis })}
          ${campo('cliente_email', 'E-mail', p.cliente_email, { desabilitado: dis, tipo: 'email' })}
        </div>
        ${editavelCab ? `<label class="check mt"><input type="checkbox" name="salvar_cliente" ${p.cliente_id ? 'checked' : ''}> Salvar/atualizar este cliente no cadastro</label>` : ''}
      </div>

      <div class="colunas">
        <div class="cartao">
          <h2>Dados fiscais</h2>
          <div class="grade">
            ${campo('cfop', 'CFOP', p.cfop, { lista: 'l-cfop', desabilitado: dis, obrigatorio: true })}
            ${campo('ct', 'CT', p.ct, { lista: 'l-ct', desabilitado: dis })}
            ${campo('tf', 'TF', p.tf, { lista: 'l-tf', desabilitado: dis })}
            ${campo('tm', 'TM', p.tm, { lista: 'l-tm', desabilitado: dis })}
          </div>
          ${datalist('l-cfop', CONFIG.cfop)}${datalist('l-ct', CONFIG.ct)}${datalist('l-tf', CONFIG.tf)}${datalist('l-tm', CONFIG.tm)}
        </div>
        <div class="cartao">
          <h2>Transporte e embalagem</h2>
          <div class="grade">
            ${campo('transporte_nome', 'Transporte', p.transporte_nome, { desabilitado: dis, classe: 'largo' })}
            ${campo('transporte_cnpj', 'CNPJ do transporte', p.transporte_cnpj, { desabilitado: dis })}
            ${campo('frete', 'Frete', p.frete, { lista: 'l-frete', desabilitado: dis, obrigatorio: true })}
            ${campo('volumes', 'Cubagem / volumes', p.volumes, { desabilitado: dis, obrigatorio: true, attrs: 'placeholder="Ex.: 2 CAIXAS"' })}
            ${campo('peso_embalagem', 'Peso da embalagem (kg)', paraInput(p.peso_embalagem), { desabilitado: dis, attrs: 'inputmode="decimal"' })}
          </div>
          ${datalist('l-frete', CONFIG.frete_opcoes)}
        </div>
      </div>

      <div class="cartao">
        <div class="pagina-topo" style="margin-bottom:8px"><h2 style="margin:0">Brindes</h2>
          ${!editavelItens && p.id ? '<span class="mudo">Os itens só podem ser alterados em Rascunho.</span>' : ''}</div>
        ${editavelItens ? `<div class="filtros">
          <select id="add-produto" style="max-width:560px"><option value="">Selecione um brinde para adicionar…</option>
            ${produtos.map((pr) => `<option value="${pr.id}">${esc(pr.codigo || 'SEM CÓDIGO')} — ${esc(pr.descricao.slice(0, 70))} (estoque ${qtd(pr.estoque)})</option>`).join('')}
          </select>
          <input id="add-qtd" type="number" min="1" step="1" value="1" style="max-width:90px" aria-label="Quantidade">
          <button type="button" class="btn" id="add-item">Adicionar</button>
        </div>` : ''}
        <div class="tabela-wrap"><table class="tabela" id="tabela-itens"></table></div>
        <div class="totais" id="totais"></div>
      </div>

      <div class="colunas">
        <div class="cartao">
          <h2>Outras informações</h2>
          <div class="grade">
            ${campo('solicitante', 'Solicitante (vendedor)', p.solicitante, { desabilitado: dis, classe: 'largo' })}
            ${campo('nf_numero', 'Nº da nota fiscal', p.nf_numero, { desabilitado: p.status === 'cancelado' })}
            ${campo('rastreio', 'Código de rastreio', p.rastreio, { desabilitado: p.status === 'cancelado' })}
            <label class="campo inteiro"><span>Observações (vão no e-mail)</span><textarea name="observacoes" ${p.status === 'cancelado' ? 'disabled' : ''}>${esc(p.observacoes ?? '')}</textarea></label>
          </div>
        </div>
        ${p.id ? `<div class="cartao"><h2>Histórico</h2><ul class="historico">${p.historico.slice().reverse().map((h) => `
          <li><b>${esc(nomeStatus(h.para))}</b>${h.observacao ? ` — ${esc(h.observacao)}` : ''}<br>
          <small>${dataHora(h.criado_em)}${h.responsavel ? ` · ${esc(h.responsavel)}` : ''}</small></li>`).join('')}</ul></div>` : ''}
      </div>
    </form>`;

  // ---- Itens ----
  const form = $('#form-pedido');
  function desenharItens() {
    const pesoEmb = numBR(form.peso_embalagem.value) || 0;
    let tv = 0, tq = 0, tp = 0;
    const linhas = itens.map((i, idx) => {
      const pl = (i.peso_unit || 0) * i.quantidade;
      const vt = (i.valor_unit || 0) * i.quantidade;
      tv += vt; tq += Number(i.quantidade); tp += pl;
      const semEstoque = editavelItens && i.estoque_atual !== undefined && i.estoque_atual !== null && i.quantidade > i.estoque_atual;
      return `<tr>
        <td>${esc(i.codigo || '—')}</td>
        <td class="desc">${esc(i.descricao)}${semEstoque ? `<small style="color:var(--perigo)">Estoque atual: ${qtd(i.estoque_atual)}</small>` : ''}</td>
        <td class="num">${editavelItens ? `<input data-idx="${idx}" data-k="valor_unit" value="${paraInput(i.valor_unit)}" style="width:90px;text-align:right" inputmode="decimal">` : brl(i.valor_unit)}</td>
        <td>${esc(i.unidade)}</td>
        <td class="num">${editavelItens ? `<input data-idx="${idx}" data-k="quantidade" type="number" min="1" step="1" value="${i.quantidade}" style="width:75px;text-align:right">` : qtd(i.quantidade)}</td>
        <td class="num">${kg(i.peso_unit)}</td><td class="num">${kg(pl)}</td><td class="num">${brl(vt)}</td>
        ${editavelItens ? `<td><button type="button" class="btn link" data-remover="${idx}" title="Remover">✕</button></td>` : ''}
      </tr>`;
    }).join('');
    $('#tabela-itens').innerHTML = `
      <thead><tr><th>Código</th><th>Descrição</th><th class="num">Valor un.</th><th>UN</th><th class="num">Qtd</th><th class="num">Peso un. (kg)</th><th class="num">Peso líq. (kg)</th><th class="num">Valor total</th>${editavelItens ? '<th></th>' : ''}</tr></thead>
      <tbody>${linhas || `<tr><td colspan="9" class="vazio">Nenhum brinde adicionado.</td></tr>`}</tbody>`;
    $('#totais').innerHTML = `
      <div><span>Quantidade</span><b>${qtd(tq)}</b></div>
      <div><span>Peso líquido geral</span><b>${kg(tp)} kg</b></div>
      <div><span>Peso bruto geral</span><b>${kg(tp + pesoEmb)} kg</b></div>
      <div><span>Total geral</span><b>${brl(tv)}</b></div>`;
    $$('#tabela-itens input').forEach((inp) => (inp.onchange = () => {
      const v = inp.dataset.k === 'quantidade' ? Number(inp.value) : numBR(inp.value);
      itens[inp.dataset.idx][inp.dataset.k] = v ?? 0;
      sujo = true; desenharItens();
    }));
    $$('[data-remover]').forEach((b) => (b.onclick = () => { itens.splice(Number(b.dataset.remover), 1); sujo = true; desenharItens(); }));
  }
  desenharItens();
  form.peso_embalagem.addEventListener('input', desenharItens);
  form.addEventListener('input', () => (sujo = true));

  if (editavelItens) {
    $('#add-item').onclick = () => {
      const pid = Number($('#add-produto').value);
      const q = Number($('#add-qtd').value);
      if (!pid) return aviso('Selecione um brinde', 'erro');
      if (!(q > 0)) return aviso('Quantidade inválida', 'erro');
      const existente = itens.find((i) => i.produto_id === pid);
      if (existente) existente.quantidade += q;
      else {
        const pr = produtos.find((x) => x.id === pid);
        itens.push({ produto_id: pid, codigo: pr.codigo, descricao: pr.descricao, unidade: pr.unidade, valor_unit: pr.valor ?? 0, peso_unit: pr.peso_kg ?? 0, quantidade: q, estoque_atual: pr.estoque });
      }
      $('#add-produto').value = ''; $('#add-qtd').value = 1;
      sujo = true; desenharItens();
    };
  }

  // ---- Busca de clientes cadastrados ----
  if (editavelCab) {
    const inp = form.cliente_nome;
    const sug = $('.sugestoes');
    let t;
    inp.addEventListener('input', () => {
      clearTimeout(t);
      form.cliente_id.value = '';
      const termo = inp.value.trim();
      if (termo.length < 2) { sug.hidden = true; return; }
      t = setTimeout(async () => {
        const lista = await api(`/clientes?busca=${encodeURIComponent(termo)}`);
        if (!lista.length) { sug.hidden = true; return; }
        sug.innerHTML = lista.slice(0, 10).map((c, i) => `<button type="button" data-i="${i}">${esc(c.nome)}<br><small>${esc(c.documento || '')} ${esc([c.cidade, c.uf].filter(Boolean).join('/'))}</small></button>`).join('');
        sug.hidden = false;
        $$('button', sug).forEach((b) => (b.onmousedown = (e) => {
          e.preventDefault();
          const c = lista[b.dataset.i];
          form.cliente_id.value = c.id;
          for (const k of ['nome', 'documento', 'ie', 'email', 'telefone', 'cep', 'endereco', 'numero', 'complemento', 'bairro', 'cidade', 'uf']) form[`cliente_${k}`].value = c[k] ?? '';
          if (form.salvar_cliente) form.salvar_cliente.checked = true;
          sug.hidden = true; sujo = true;
        }));
      }, 250);
    });
    inp.addEventListener('blur', () => setTimeout(() => (sug.hidden = true), 150));
  }

  // ---- Salvar ----
  async function salvar({ silencioso = false } = {}) {
    const d = lerForm(form);
    d.peso_embalagem = numBR(d.peso_embalagem);
    if (editavelItens) d.itens = itens.map((i) => ({ produto_id: i.produto_id, quantidade: i.quantidade, valor_unit: i.valor_unit, peso_unit: i.peso_unit }));
    const salvo = await tentar(() => (p.id ? api(`/pedidos/${p.id}`, { metodo: 'PUT', corpo: d }) : api('/pedidos', { metodo: 'POST', corpo: d })), silencioso ? null : 'Pedido salvo');
    sujo = false;
    return salvo;
  }
  $('#salvar') && ($('#salvar').onclick = async () => {
    const s = await salvar();
    if (!p.id) location.hash = `#/pedidos/${s.id}`; else telaPedido(s.id);
  });
  $('#excluir') && ($('#excluir').onclick = async () => {
    if (!(await confirmar('Excluir pedido', `Excluir definitivamente o rascunho #${p.id}?`, { botao: 'Excluir', classe: 'perigo' }))) return;
    await tentar(() => api(`/pedidos/${p.id}`, { metodo: 'DELETE' }), 'Pedido excluído');
    sujo = false; location.hash = '#/pedidos';
  });

  // ---- Ações de status ----
  if (p.id) desenharAcoesStatus(p, async () => (sujo ? salvar({ silencioso: true }) : null));
}

function desenharAcoesStatus(p, salvarAntes) {
  const box = $('#acoes-status');
  if (!box) return;
  const avancar = { em_separacao: 'Iniciar separação (baixa no estoque)', embalado: 'Marcar como embalado', pronto: 'Pronto para faturar', nf_emitida: 'Informar nota emitida', despachado: 'Marcar como despachado' };
  const botoes = [];
  for (const s of p.proximos_status) {
    const idxDe = FLUXO.indexOf(p.status), idxPara = FLUXO.indexOf(s.id);
    if (s.id === 'cancelado') continue;
    if (s.id === 'enviado_faturamento') {
      botoes.push(`<button class="btn ok" data-acao="email">✉ Enviar ao faturamento</button>`);
      botoes.push(`<button class="btn link" data-para="enviado_faturamento" data-manual="1">marcar como enviado sem e-mail</button>`);
    } else if (idxPara > idxDe) botoes.push(`<button class="btn primario" data-para="${s.id}">${esc(avancar[s.id] || s.nome)} →</button>`);
    else botoes.push(`<button class="btn" data-para="${s.id}">← Voltar para ${esc(s.nome)}</button>`);
  }
  if (p.status === 'enviado_faturamento') botoes.push(`<button class="btn" data-acao="email">✉ Reenviar e-mail</button>`);
  if (['pronto', 'enviado_faturamento', 'nf_emitida', 'despachado'].includes(p.status) || p.email_enviado_em) botoes.push(`<button class="btn" data-acao="preview">Ver e-mail</button>`);
  botoes.push('<span class="espaco"></span>');
  if (p.proximos_status.some((s) => s.id === 'cancelado')) botoes.push(`<button class="btn perigo" data-para="cancelado">Cancelar pedido</button>`);
  box.innerHTML = botoes.join('') || '<span class="mudo">Pedido finalizado.</span>';

  $$('[data-para]', box).forEach((b) => (b.onclick = async () => {
    const para = b.dataset.para;
    const corpo = { para };
    if (para === 'cancelado') {
      const motivo = await confirmar('Cancelar pedido', `Cancelar o pedido #${p.id}? ${p.status !== 'rascunho' ? 'Os brindes voltam para o estoque.' : ''}`, { botao: 'Cancelar pedido', classe: 'perigo', campo: { rotulo: 'Motivo', obrigatorio: true } });
      if (!motivo) return; corpo.observacao = motivo;
    } else if (para === 'nf_emitida') {
      const nf = await confirmar('Nota fiscal emitida', 'Informe o número da nota emitida pelo faturamento.', { campo: { rotulo: 'Número da NF', obrigatorio: true, valor: $('[name=nf_numero]').value } });
      if (!nf) return; corpo.nf_numero = nf;
    } else if (para === 'despachado') {
      const r = await confirmar('Despachar pedido', 'Confirma que os brindes foram despachados?', { campo: { rotulo: 'Código de rastreio (opcional)', valor: $('[name=rastreio]').value } });
      if (!r) return; if (r !== true) corpo.rastreio = r;
    } else if (b.dataset.manual) {
      const obs = await confirmar('Marcar como enviado ao faturamento', 'O e-mail não será disparado pelo sistema. Descreva como as informações foram enviadas.', { campo: { rotulo: 'Observação', obrigatorio: true, valor: 'Enviado manualmente' } });
      if (!obs) return; corpo.observacao = obs;
    } else if (para === 'rascunho') {
      if (!(await confirmar('Voltar para rascunho', 'Os brindes deste pedido voltam para o estoque e os itens ficam editáveis novamente.'))) return;
    }
    await salvarAntes();
    await tentar(() => api(`/pedidos/${p.id}/status`, { metodo: 'POST', corpo }), `Status alterado para ${nomeStatus(para)}`);
    telaPedido(p.id);
  }));

  $$('[data-acao=email], [data-acao=preview]', box).forEach((b) => (b.onclick = async () => {
    await salvarAntes();
    const e = await tentar(() => api(`/pedidos/${p.id}/email`));
    const enviar = b.dataset.acao === 'email';
    const problemas = [];
    if (enviar && !e.para) problemas.push('Configure o e-mail do faturamento em <a href="#/config">Configurações</a>.');
    if (enviar && !e.smtp_configurado) problemas.push('O servidor SMTP não está configurado (arquivo .env do servidor).');
    if (enviar && e.pendencias.length) problemas.push('Faltam dados: ' + e.pendencias.map(esc).join(', ') + '.');
    modal.abrir({
      titulo: enviar ? 'Enviar ao faturamento' : 'E-mail ao faturamento',
      largo: true,
      corpo: `${problemas.length ? `<div class="alerta erro">${problemas.join('<br>')}</div>` : ''}
        <p><b>Para:</b> ${esc(e.para || '—')}${e.cc ? ` &nbsp; <b>Cc:</b> ${esc(e.cc)}` : ''}<br><b>Assunto:</b> ${esc(e.assunto)}</p>
        <div class="preview-email" aria-label="Prévia do e-mail"></div>`,
      aoAbrir: (c) => { $('.preview-email', c).innerHTML = e.html; }, // HTML gerado pelo servidor com todos os valores escapados
      botoes: enviar ? [
        { texto: 'Fechar' },
        { texto: 'Enviar e-mail', classe: 'ok', acao: async () => {
          if (problemas.length) { aviso('Resolva as pendências antes de enviar', 'erro'); return false; }
          await tentar(() => api(`/pedidos/${p.id}/enviar-faturamento`, { metodo: 'POST', corpo: {} }), 'E-mail enviado ao faturamento');
          telaPedido(p.id);
        } },
      ] : [{ texto: 'Fechar' }],
    });
  }));
}

// ===========================================================================
// Tela: brindes
// ===========================================================================
async function telaBrindes() {
  const mostrarInativos = sessionStorage.getItem('inativos') === '1';
  const lista = await api(`/produtos?inativos=${mostrarInativos ? 1 : 0}`);
  $('#app').innerHTML = `
    <div class="pagina-topo"><h1>Brindes</h1>
      <div class="acoes"><button class="btn primario" id="novo">+ Cadastrar brinde</button></div></div>
    <div class="cartao">
      <div class="filtros"><input id="filtro" type="search" placeholder="Filtrar por código ou descrição…">
        <label class="check"><input type="checkbox" id="inativos" ${mostrarInativos ? 'checked' : ''}> Mostrar inativos</label></div>
      <div class="tabela-wrap"><table class="tabela">
        <thead><tr><th>Código</th><th>Descrição</th><th>UN</th><th class="num">Valor</th><th class="num">Peso (kg)</th><th class="num">Estoque</th><th class="num">Mínimo</th><th></th></tr></thead>
        <tbody>${lista.length ? lista.map((p) => `
          <tr data-id="${p.id}" class="${p.ativo ? '' : 'inativo'}" data-busca="${esc(`${p.codigo || ''} ${p.descricao}`.toLowerCase())}">
            <td><b>${esc(p.codigo || '—')}</b></td>
            <td class="desc">${esc(p.descricao)}${!p.ativo ? '<small>Inativo</small>' : ''}${!p.codigo || p.valor === null || p.peso_kg === null ? `<small style="color:var(--alerta)">Falta: ${[!p.codigo && 'código', p.valor === null && 'valor', p.peso_kg === null && 'peso'].filter(Boolean).join(', ')}</small>` : ''}</td>
            <td>${esc(p.unidade)}</td><td class="num">${brl(p.valor)}</td><td class="num">${kg(p.peso_kg)}</td>
            <td class="num">${p.ativo && p.estoque <= p.estoque_minimo ? `<span class="tag baixo">${qtd(p.estoque)}</span>` : `<b>${qtd(p.estoque)}</b>`}</td>
            <td class="num">${qtd(p.estoque_minimo)}</td>
            <td class="direita" style="white-space:nowrap">
              <button class="btn pequeno" data-mov="${p.id}">Movimentar</button>
              <button class="btn pequeno" data-hist="${p.id}">Histórico</button>
              <button class="btn pequeno" data-editar="${p.id}">Editar</button></td>
          </tr>`).join('') : '<tr><td colspan="8" class="vazio">Nenhum brinde cadastrado.</td></tr>'}</tbody>
      </table></div>
    </div>`;
  const porId = Object.fromEntries(lista.map((p) => [p.id, p]));
  $('#novo').onclick = () => formBrinde(null);
  $$('[data-editar]').forEach((b) => (b.onclick = () => formBrinde(porId[b.dataset.editar])));
  $$('[data-mov]').forEach((b) => (b.onclick = () => formMovimento(porId[b.dataset.mov], lista, telaBrindes)));
  $$('[data-hist]').forEach((b) => (b.onclick = () => historicoBrinde(porId[b.dataset.hist])));
  $('#inativos').onchange = (e) => { sessionStorage.setItem('inativos', e.target.checked ? '1' : '0'); telaBrindes(); };
  $('#filtro').oninput = (e) => { const t = e.target.value.toLowerCase(); $$('tr[data-busca]').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(t))); };
}

function formBrinde(p) {
  const novo = !p;
  p = p || { unidade: 'PC', ativo: 1, estoque_minimo: 0 };
  modal.abrir({
    titulo: novo ? 'Cadastrar brinde' : `Editar brinde ${p.codigo || ''}`,
    corpo: `<div class="grade">
      ${campo('codigo', 'Código Suprens', p.codigo, { attrs: 'style="text-transform:uppercase"' })}
      ${campo('unidade', 'Unidade', p.unidade, { obrigatorio: true })}
      ${campo('valor', 'Valor unitário (R$)', paraInput(p.valor), { attrs: 'inputmode="decimal"' })}
      ${campo('peso_kg', 'Peso unitário (kg)', paraInput(p.peso_kg), { attrs: 'inputmode="decimal"' })}
      ${campo('estoque_minimo', 'Estoque mínimo', paraInput(p.estoque_minimo), { tipo: 'number', attrs: 'min="0"' })}
      ${novo ? campo('estoque_inicial', 'Estoque inicial', '', { tipo: 'number', attrs: 'min="0"' }) : `<label class="campo"><span>Estoque atual</span><input value="${qtd(p.estoque)}" disabled></label>`}
      <label class="campo inteiro obrigatorio"><span>Descrição (como sai na nota)</span><textarea name="descricao" rows="3">${esc(p.descricao || '')}</textarea></label>
      <label class="check inteiro"><input type="checkbox" name="ativo" ${p.ativo ? 'checked' : ''}> Ativo (aparece para novos pedidos)</label>
    </div>${!novo ? '<p class="mudo">Para alterar o estoque use o botão "Movimentar".</p>' : ''}`,
    botoes: [
      { texto: 'Cancelar' },
      { texto: 'Salvar', classe: 'primario', acao: async () => {
        const d = lerForm($('#modal-corpo'));
        d.valor = numBR(d.valor); d.peso_kg = numBR(d.peso_kg); d.estoque_minimo = numBR(d.estoque_minimo) ?? 0;
        if ('estoque_inicial' in d) d.estoque_inicial = numBR(d.estoque_inicial);
        await tentar(() => (novo ? api('/produtos', { metodo: 'POST', corpo: d }) : api(`/produtos/${p.id}`, { metodo: 'PUT', corpo: d })), 'Brinde salvo');
        telaBrindes();
      } },
    ],
  });
}

function formMovimento(produto, lista, depois) {
  modal.abrir({
    titulo: 'Movimentar estoque',
    corpo: `<div class="grade">
      <label class="campo inteiro obrigatorio"><span>Brinde</span><select name="produto_id">
        ${lista.filter((p) => p.ativo || p.id === produto?.id).map((p) => `<option value="${p.id}" ${p.id === produto?.id ? 'selected' : ''}>${esc(p.codigo || 'SEM CÓDIGO')} — ${esc(p.descricao.slice(0, 70))} (atual: ${qtd(p.estoque)})</option>`).join('')}
      </select></label>
      <label class="campo obrigatorio"><span>Tipo</span><select name="tipo">
        <option value="entrada">Entrada (compra/recebimento)</option>
        <option value="saida">Saída avulsa (perda, uso interno…)</option>
        <option value="ajuste">Ajuste de inventário (informar saldo contado)</option>
      </select></label>
      ${campo('quantidade', 'Quantidade', '', { tipo: 'number', obrigatorio: true, attrs: 'min="0" step="1"' })}
      ${campo('motivo', 'Motivo / documento', '', { classe: 'inteiro', attrs: 'placeholder="Ex.: NF do fornecedor 1234, inventário mensal…"' })}
    </div><p class="mudo" id="dica-mov">A quantidade será somada ao estoque.</p>`,
    aoAbrir: (c) => {
      const dicas = { entrada: 'A quantidade será somada ao estoque.', saida: 'A quantidade será retirada do estoque. Informe o motivo.', ajuste: 'Informe o saldo contado fisicamente; o sistema calcula a diferença. Informe o motivo.' };
      $('[name=tipo]', c).onchange = (e) => ($('#dica-mov').textContent = dicas[e.target.value]);
    },
    botoes: [
      { texto: 'Cancelar' },
      { texto: 'Registrar', classe: 'primario', acao: async () => {
        const d = lerForm($('#modal-corpo'));
        d.quantidade = numBR(d.quantidade);
        const r = await tentar(() => api('/estoque/movimentos', { metodo: 'POST', corpo: d }));
        aviso(`Movimentação registrada. Novo saldo: ${qtd(r.saldo)}`, 'ok');
        depois();
      } },
    ],
  });
}

const TIPOS_MOV = { entrada: 'Entrada', saida: 'Saída', ajuste: 'Ajuste', pedido: 'Pedido', estorno: 'Estorno' };
const linhasMov = (movs, comProduto) => movs.map((m) => `<tr>
  <td>${dataHora(m.criado_em)}</td>${comProduto ? `<td><b>${esc(m.codigo || '—')}</b> <span class="mudo">${esc(m.descricao.slice(0, 50))}</span></td>` : ''}
  <td>${TIPOS_MOV[m.tipo] || m.tipo}</td>
  <td class="num" style="color:${m.quantidade < 0 ? 'var(--perigo)' : 'var(--ok)'}">${m.quantidade > 0 ? '+' : ''}${qtd(m.quantidade)}</td>
  <td class="num">${qtd(m.saldo_apos)}</td>
  <td>${m.pedido_id ? `<a href="#/pedidos/${m.pedido_id}" onclick="document.getElementById('modal').close()">${esc(m.motivo)}</a>` : esc(m.motivo || '')}</td>
  <td>${esc(m.responsavel || '')}</td></tr>`).join('');

async function historicoBrinde(p) {
  const movs = await api(`/estoque/movimentos?produto_id=${p.id}`);
  modal.abrir({
    titulo: `Histórico — ${p.codigo || p.descricao}`,
    largo: true,
    corpo: `<p>Estoque atual: <b>${qtd(p.estoque)}</b></p><div class="tabela-wrap"><table class="tabela">
      <thead><tr><th>Data</th><th>Tipo</th><th class="num">Qtd</th><th class="num">Saldo</th><th>Motivo</th><th>Responsável</th></tr></thead>
      <tbody>${linhasMov(movs, false) || '<tr><td colspan="6" class="vazio">Sem movimentações.</td></tr>'}</tbody></table></div>`,
    botoes: [{ texto: 'Fechar' }],
  });
}

// ===========================================================================
// Tela: estoque (movimentações)
// ===========================================================================
async function telaEstoque() {
  const [movs, produtos] = await Promise.all([api('/estoque/movimentos?limite=300'), api('/produtos')]);
  $('#app').innerHTML = `
    <div class="pagina-topo"><h1>Movimentações de estoque</h1>
      <div class="acoes"><button class="btn primario" id="nova-mov">+ Nova movimentação</button></div></div>
    <div class="cartao"><div class="tabela-wrap"><table class="tabela">
      <thead><tr><th>Data</th><th>Brinde</th><th>Tipo</th><th class="num">Qtd</th><th class="num">Saldo</th><th>Motivo</th><th>Responsável</th></tr></thead>
      <tbody>${linhasMov(movs, true) || '<tr><td colspan="7" class="vazio">Nenhuma movimentação ainda. Use "Nova movimentação" para lançar o estoque inicial.</td></tr>'}</tbody>
    </table></div><p class="mudo">Mostrando as 300 movimentações mais recentes.</p></div>`;
  $('#nova-mov').onclick = () => formMovimento(null, produtos, telaEstoque);
}

// ===========================================================================
// Tela: clientes
// ===========================================================================
async function telaClientes() {
  const lista = await api('/clientes');
  $('#app').innerHTML = `
    <div class="pagina-topo"><h1>Clientes</h1>
      <div class="acoes"><button class="btn primario" id="novo">+ Cadastrar cliente</button></div></div>
    <div class="alerta info">Os clientes também podem ser salvos direto do pedido, marcando "Salvar/atualizar este cliente no cadastro".</div>
    <div class="cartao">
      <div class="filtros"><input id="filtro" type="search" placeholder="Filtrar por nome ou documento…"></div>
      <div class="tabela-wrap"><table class="tabela">
        <thead><tr><th>Nome</th><th>CNPJ/CPF</th><th>Cidade/UF</th><th>Telefone</th><th>E-mail</th><th></th></tr></thead>
        <tbody>${lista.length ? lista.map((c) => `<tr data-busca="${esc(`${c.nome} ${c.documento || ''}`.toLowerCase())}">
          <td><b>${esc(c.nome)}</b></td><td>${esc(c.documento || '—')}</td><td>${esc([c.cidade, c.uf].filter(Boolean).join('/') || '—')}</td>
          <td>${esc(c.telefone || '—')}</td><td>${esc(c.email || '—')}</td>
          <td class="direita"><button class="btn pequeno" data-editar="${c.id}">Editar</button></td></tr>`).join('')
          : '<tr><td colspan="6" class="vazio">Nenhum cliente cadastrado ainda.</td></tr>'}</tbody>
      </table></div>
    </div>`;
  const porId = Object.fromEntries(lista.map((c) => [c.id, c]));
  $('#novo').onclick = () => formCliente(null);
  $$('[data-editar]').forEach((b) => (b.onclick = () => formCliente(porId[b.dataset.editar])));
  $('#filtro').oninput = (e) => { const t = e.target.value.toLowerCase(); $$('tr[data-busca]').forEach((tr) => (tr.hidden = !tr.dataset.busca.includes(t))); };
}

function formCliente(c) {
  const novo = !c;
  c = c || {};
  const botoes = [{ texto: 'Cancelar' }];
  if (!novo) botoes.unshift({ texto: 'Excluir', classe: 'perigo', acao: async () => {
    if (!(await confirmar('Excluir cliente', `Excluir ${esc(c.nome)}? Os pedidos existentes mantêm uma cópia dos dados.`, { botao: 'Excluir', classe: 'perigo' }))) return;
    await tentar(() => api(`/clientes/${c.id}`, { metodo: 'DELETE' }), 'Cliente excluído');
    telaClientes();
  } });
  botoes.push({ texto: 'Salvar', classe: 'primario', acao: async () => {
    const d = lerForm($('#modal-corpo'));
    await tentar(() => (novo ? api('/clientes', { metodo: 'POST', corpo: d }) : api(`/clientes/${c.id}`, { metodo: 'PUT', corpo: d })), 'Cliente salvo');
    telaClientes();
  } });
  modal.abrir({
    titulo: novo ? 'Cadastrar cliente' : 'Editar cliente',
    corpo: `<div class="grade">
      ${campo('nome', 'Nome / razão social', c.nome, { obrigatorio: true, classe: 'largo' })}
      ${campo('documento', 'CNPJ / CPF', c.documento)}
      ${campo('ie', 'Inscrição estadual', c.ie)}
      ${campo('cep', 'CEP', c.cep)}
      ${campo('endereco', 'Endereço (rua)', c.endereco, { classe: 'largo' })}
      ${campo('numero', 'Número', c.numero)}
      ${campo('complemento', 'Complemento', c.complemento)}
      ${campo('bairro', 'Bairro', c.bairro)}
      ${campo('cidade', 'Cidade', c.cidade)}
      ${campo('uf', 'UF', c.uf, { attrs: 'maxlength="2" style="text-transform:uppercase"' })}
      ${campo('telefone', 'Telefone', c.telefone)}
      ${campo('email', 'E-mail', c.email, { tipo: 'email' })}
      <label class="campo inteiro"><span>Observações</span><textarea name="observacoes">${esc(c.observacoes || '')}</textarea></label>
    </div>`,
    botoes,
  });
}

// ===========================================================================
// Tela: configurações
// ===========================================================================
async function telaConfig() {
  CONFIG = await api('/config');
  const c = CONFIG;
  const lista = (v) => (v || []).join(', ');
  $('#app').innerHTML = `
    <div class="pagina-topo"><h1>Configurações</h1>
      <div class="acoes"><button class="btn primario" id="salvar">Salvar</button></div></div>
    <form id="form-config" autocomplete="off">
      <div class="cartao"><h2>E-mail do faturamento</h2>
        <div class="grade">
          ${campo('email_faturamento', 'Destinatário(s) — separar por vírgula', c.email_faturamento, { classe: 'largo', obrigatorio: true })}
          ${campo('email_cc', 'Cópia (Cc)', c.email_cc, { classe: 'largo' })}
        </div>
        <p class="mt">Servidor SMTP: ${c.smtp_configurado ? `<span class="tag nf_emitida">configurado</span> remetente <b>${esc(c.smtp_remetente || '')}</b>` : '<span class="tag cancelado">não configurado</span> — defina as variáveis SMTP_* no arquivo <code>.env</code> do servidor.'}
          <button type="button" class="btn pequeno" id="testar">Testar conexão</button></p>
      </div>
      <div class="colunas">
        <div class="cartao"><h2>Valores padrão de novos pedidos</h2>
          <div class="grade">
            ${campo('transporte_nome', 'Transporte', c.transporte_nome, { classe: 'largo' })}
            ${campo('transporte_cnpj', 'CNPJ do transporte', c.transporte_cnpj)}
            ${campo('frete_padrao', 'Frete', c.frete_padrao, { lista: 'l-frete' })}
            ${campo('tm_padrao', 'TM', c.tm_padrao)}
            ${campo('peso_embalagem_padrao', 'Peso da embalagem (kg)', paraInput(c.peso_embalagem_padrao), { attrs: 'inputmode="decimal"' })}
          </div>${datalist('l-frete', c.frete_opcoes)}
        </div>
        <div class="cartao"><h2>Estoque</h2>
          <label class="check"><input type="checkbox" name="permitir_estoque_negativo" ${c.permitir_estoque_negativo ? 'checked' : ''}> Permitir iniciar a separação mesmo sem estoque suficiente (o saldo fica negativo)</label>
        </div>
      </div>
      <div class="cartao"><h2>Listas de opções</h2><p class="mudo">Separe os valores por vírgula. Elas aparecem como sugestões nos pedidos, mas também é possível digitar outro valor.</p>
        <div class="grade">
          <label class="campo inteiro"><span>CFOP</span><textarea name="cfop" rows="2">${esc(lista(c.cfop))}</textarea></label>
          <label class="campo inteiro"><span>CT</span><textarea name="ct" rows="2">${esc(lista(c.ct))}</textarea></label>
          <label class="campo inteiro"><span>TF</span><textarea name="tf" rows="2">${esc(lista(c.tf))}</textarea></label>
          <label class="campo inteiro"><span>TM</span><textarea name="tm" rows="2">${esc(lista(c.tm))}</textarea></label>
          <label class="campo inteiro"><span>Opções de frete</span><textarea name="frete_opcoes" rows="2">${esc(lista(c.frete_opcoes))}</textarea></label>
        </div>
      </div>
    </form>`;
  $('#salvar').onclick = async () => {
    const d = lerForm($('#form-config'));
    d.peso_embalagem_padrao = numBR(d.peso_embalagem_padrao) ?? 0;
    await tentar(() => api('/config', { metodo: 'PUT', corpo: d }), 'Configurações salvas');
    telaConfig();
  };
  $('#testar').onclick = async () => {
    const r = await tentar(() => api('/config/testar-smtp', { metodo: 'POST', corpo: {} }));
    aviso(r.mensagem, r.ok ? 'ok' : 'erro');
  };
}

// ===========================================================================
// Início
// ===========================================================================
(async function iniciar() {
  const r = $('#responsavel');
  try { r.value = localStorage.getItem('responsavel') || ''; } catch { /* sem storage */ }
  r.addEventListener('change', () => { try { localStorage.setItem('responsavel', r.value.trim()); } catch { /* sem storage */ } });
  // Intercepta navegação com alterações não salvas.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (a && saidaPendente?.() && !confirm('Há alterações não salvas neste pedido. Sair mesmo assim?')) e.preventDefault();
  }, true);
  try { await carregarBase(); } catch (e) { $('#app').innerHTML = `<div class="alerta erro">Não foi possível conectar à API: ${esc(e.message)}</div>`; return; }
  navegar();
})();
