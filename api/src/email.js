'use strict';
const nodemailer = require('nodemailer');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const kg = (n) => Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const pct = (n) => `${Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;

/** Linhas do quadro de ICMS (estimativa) para HTML e texto. */
function linhasIcms(i) {
  if (!i) return [['ICMS:', 'UF de destino não informada ou inválida — calcular manualmente']];
  if (i.operacao === 'interna') {
    return [
      ['OPERAÇÃO:', `Interna (${i.origem} → ${i.destino})`],
      ['ICMS:', `${pct(i.aliquota)} sobre ${brl(i.base)} = ${brl(i.valor_icms)}`],
    ];
  }
  return [
    ['OPERAÇÃO:', `Interestadual (${i.origem} → ${i.destino})`],
    ['ICMS INTERESTADUAL:', `${pct(i.interestadual)} sobre ${brl(i.base)} = ${brl(i.valor_icms)}`],
    [`ALÍQUOTA INTERNA ${i.destino}:`, pct(i.interna_destino)],
    ['DIFAL:', `${pct(i.interna_destino)} − ${pct(i.interestadual)} = ${pct(i.difal_aliquota)} sobre ${brl(i.base)} = ${brl(i.valor_difal)}`],
  ];
}

const qtd = (n) => Number(n || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });

function smtpConfigurado() {
  return Boolean(process.env.SMTP_HOST);
}

function transport() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true', // true para porta 465
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    tls: { rejectUnauthorized: String(process.env.SMTP_TLS_REJECT_UNAUTHORIZED || 'true') === 'true' },
    // Tempos curtos: sem isso o nodemailer espera minutos e o nginx devolve 504 antes de mostrar o erro real.
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    dnsTimeout: 10000,
  });
}

/** Traduz falhas comuns de SMTP em mensagens que indicam o que corrigir no .env. */
function erroSmtp(e) {
  const alvo = `${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587}`;
  const seguro = String(process.env.SMTP_SECURE || 'false') === 'true';
  const msg = String(e && e.message || e);
  let dica;
  if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKET' && /timeout/i.test(msg) || /Greeting never received|timed out/i.test(msg)) {
    dica = `Tempo esgotado ao conectar em ${alvo}. Verifique se a porta está liberada no firewall/provedor para a VM` +
      (seguro ? '' : ' e se SMTP_SECURE está correto (porta 465 usa SMTP_SECURE=true; 587 usa false)') + '.';
  } else if (e.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(msg)) {
    dica = `Conexão recusada em ${alvo}. Confira SMTP_HOST e SMTP_PORT.`;
  } else if (e.code === 'EDNS' || e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN') {
    dica = `Não foi possível resolver o servidor "${process.env.SMTP_HOST}". Confira SMTP_HOST e o DNS da VM.`;
  } else if (e.code === 'EAUTH') {
    dica = 'Usuário ou senha do SMTP recusados. Confira SMTP_USER e SMTP_PASS.';
  } else if (/wrong version number|ssl3_get_record|unknown protocol/i.test(msg)) {
    dica = `Tipo de conexão incorreto para ${alvo}: porta 465 usa SMTP_SECURE=true; porta 587 usa SMTP_SECURE=false.`;
  } else if (/self[- ]signed|certificate/i.test(msg)) {
    dica = 'Certificado do servidor SMTP não é confiável. Se for servidor interno, use SMTP_TLS_REJECT_UNAUTHORIZED=false.';
  } else if (e.code === 'EENVELOPE' || e.responseCode >= 500) {
    dica = 'O servidor SMTP recusou a mensagem (remetente ou destinatário). Confira SMTP_FROM e o e-mail do faturamento.';
  }
  const err = new Error(`Falha ao enviar o e-mail: ${dica ? dica + ' ' : ''}(detalhe: ${msg})`);
  err.status = 502;
  return err;
}

function enderecoCompleto(p) {
  const l1 = [p.cliente_endereco, p.cliente_numero, p.cliente_complemento].filter(Boolean).join(', ');
  const l2 = [p.cliente_bairro, [p.cliente_cidade, p.cliente_uf].filter(Boolean).join('/'), p.cliente_cep ? `CEP ${p.cliente_cep}` : '']
    .filter(Boolean).join(' - ');
  return [l1, l2].filter(Boolean).join(' - ');
}

/** Monta assunto, HTML e texto com as mesmas informações da "PLANILHA DE BRINDES para fatura". */
function montarEmail(p) {
  const assunto = `Brindes para faturar - Pedido #${p.id} - ${p.cliente_nome || 'Cliente'}`;
  const end = enderecoCompleto(p);

  const linhaCab = (rotulo, valor) =>
    `<tr><td style="padding:4px 10px 4px 0;font-weight:bold;white-space:nowrap;vertical-align:top">${esc(rotulo)}</td><td style="padding:4px 0">${esc(valor || '-')}</td></tr>`;

  const th = 'style="background:#1f3b57;color:#fff;padding:6px 8px;border:1px solid #1f3b57;text-align:left;font-size:12px"';
  const td = 'style="padding:6px 8px;border:1px solid #ccd;font-size:12px;vertical-align:top"';
  const tdn = 'style="padding:6px 8px;border:1px solid #ccd;font-size:12px;text-align:right;white-space:nowrap"';

  const linhasItens = p.itens.map((i) => `
    <tr>
      <td ${td}>${esc(i.codigo || '-')}</td>
      <td ${td}>${esc(i.descricao)}</td>
      <td ${tdn}>${brl(i.valor_unit)}</td>
      <td ${td}>${esc(i.unidade)}</td>
      <td ${tdn}>${qtd(i.quantidade)}</td>
      <td ${tdn}>${kg(i.peso_unit)}</td>
      <td ${tdn}>${kg(i.peso_liquido)}</td>
      <td ${tdn}>${brl(i.valor_total)}</td>
      <td ${tdn}>${i.valor_icms == null ? '-' : brl(i.valor_icms)}</td>
    </tr>`).join('');

  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#222;font-size:13px">
  <h2 style="margin:0 0 4px;color:#1f3b57">TABELA DE BRINDES — Pedido #${p.id}</h2>
  <p style="margin:0 0 16px;color:#555">Solicitação de emissão de nota fiscal para envio de brindes.</p>

  <table style="border-collapse:collapse;margin-bottom:12px">
    ${linhaCab('CLIENTE:', p.cliente_nome)}
    ${linhaCab('CNPJ/CPF:', p.cliente_documento)}
    ${p.cliente_ie ? linhaCab('INSCRIÇÃO ESTADUAL:', p.cliente_ie) : ''}
    ${linhaCab('ENDEREÇO:', end)}
    ${p.cliente_telefone ? linhaCab('TELEFONE:', p.cliente_telefone) : ''}
    ${p.cliente_email ? linhaCab('E-MAIL:', p.cliente_email) : ''}
    ${linhaCab('CUBAGEM / VOLUMES:', p.volumes)}
  </table>

  <table style="border-collapse:collapse;margin-bottom:16px">
    ${linhaCab('CFOP:', p.cfop)}
    ${linhaCab('CT:', p.ct)}
    ${linhaCab('TF:', p.tf)}
    ${linhaCab('TM:', p.tm)}
    ${linhaCab('TRANSPORTE:', p.transporte_nome)}
    ${linhaCab('CNPJ TRANSPORTE:', p.transporte_cnpj)}
    ${linhaCab('FRETE:', p.frete)}
  </table>

  <table style="border-collapse:collapse;width:100%;max-width:1000px">
    <thead><tr>
      <th ${th}>CÓDIGO SUPRENS</th><th ${th}>DESCRIÇÃO</th><th ${th}>VALOR UNIDADE</th><th ${th}>UN</th>
      <th ${th}>QUANTIDADE</th><th ${th}>PESO UNITÁRIO KG</th><th ${th}>PESO LÍQUIDO / KG</th><th ${th}>VALOR TOTAL</th><th ${th}>ICMS${p.icms ? ` ${pct(p.icms.aliquota)}` : ''}</th>
    </tr></thead>
    <tbody>${linhasItens}</tbody>
  </table>

  <table style="border-collapse:collapse;margin-top:12px">
    ${linhaCab('TOTAL GERAL:', brl(p.totais.valor))}
    ${linhaCab('PESO LÍQUIDO GERAL:', `${kg(p.totais.peso_liquido)} kg`)}
    ${linhaCab('PESO BRUTO GERAL:', `${kg(p.totais.peso_bruto)} kg`)}
  </table>

  <h3 style="margin:18px 0 4px;color:#1f3b57;font-size:14px">ICMS (estimativa)</h3>
  <table style="border-collapse:collapse">
    ${linhasIcms(p.icms).map(([r, v]) => linhaCab(r, v)).join('')}
  </table>
  <p style="margin:4px 0 0;color:#777;font-size:11px">Calculado sobre o total dos itens, com as alíquotas cadastradas no sistema. Conferir antes de emitir a nota.</p>

  ${p.observacoes ? `<p style="margin-top:16px"><b>Observações:</b><br>${esc(p.observacoes).replace(/\n/g, '<br>')}</p>` : ''}
  ${p.solicitante ? `<p style="margin-top:8px"><b>Solicitante:</b> ${esc(p.solicitante)}</p>` : ''}
  <p style="margin-top:24px;color:#888;font-size:11px">E-mail gerado automaticamente pelo Controle de Brindes.</p>
</body></html>`;

  const texto = [
    `TABELA DE BRINDES - Pedido #${p.id}`,
    '',
    `CLIENTE: ${p.cliente_nome || '-'}`,
    `CNPJ/CPF: ${p.cliente_documento || '-'}`,
    p.cliente_ie ? `INSCRIÇÃO ESTADUAL: ${p.cliente_ie}` : null,
    `ENDEREÇO: ${end || '-'}`,
    `CUBAGEM / VOLUMES: ${p.volumes || '-'}`,
    '',
    `CFOP: ${p.cfop || '-'}   CT: ${p.ct || '-'}   TF: ${p.tf || '-'}   TM: ${p.tm || '-'}`,
    `TRANSPORTE: ${p.transporte_nome || '-'}   CNPJ: ${p.transporte_cnpj || '-'}`,
    `FRETE: ${p.frete || '-'}`,
    '',
    'ITENS:',
    ...p.itens.map((i) => `- ${i.codigo || '-'} | ${i.descricao} | ${brl(i.valor_unit)} | ${i.unidade} | qtd ${qtd(i.quantidade)} | peso un ${kg(i.peso_unit)} | peso líq ${kg(i.peso_liquido)} | total ${brl(i.valor_total)}${i.valor_icms == null ? '' : ` | ICMS ${brl(i.valor_icms)}`}`),
    '',
    `TOTAL GERAL: ${brl(p.totais.valor)}`,
    `PESO LÍQUIDO GERAL: ${kg(p.totais.peso_liquido)} kg`,
    `PESO BRUTO GERAL: ${kg(p.totais.peso_bruto)} kg`,
    '',
    'ICMS (estimativa - conferir antes de emitir):',
    ...linhasIcms(p.icms).map(([r, v]) => `${r} ${v}`),
    p.observacoes ? `\nOBSERVAÇÕES: ${p.observacoes}` : null,
    p.solicitante ? `SOLICITANTE: ${p.solicitante}` : null,
  ].filter((l) => l !== null).join('\n');

  return { assunto, html, texto };
}

async function enviarEmail({ para, cc, assunto, html, texto }) {
  if (!smtpConfigurado()) {
    const e = new Error('SMTP não configurado. Defina SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS e SMTP_FROM no arquivo .env.');
    e.status = 400;
    throw e;
  }
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  try {
    return await transport().sendMail({ from, to: para, cc: cc || undefined, subject: assunto, html, text: texto });
  } catch (e) {
    console.error('[smtp] falha no envio:', e.code || '', e.message);
    throw erroSmtp(e);
  }
}

async function testarSmtp() {
  if (!smtpConfigurado()) return { ok: false, mensagem: 'SMTP não configurado no .env' };
  try { await transport().verify(); } catch (e) { return { ok: false, mensagem: erroSmtp(e).message }; }
  return { ok: true, mensagem: `Conectado em ${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587}` };
}

module.exports = { montarEmail, enviarEmail, testarSmtp, smtpConfigurado };
