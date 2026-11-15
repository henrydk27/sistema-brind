'use strict';
const nodemailer = require('nodemailer');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const kg = (n) => Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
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
  });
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
      <th ${th}>QUANTIDADE</th><th ${th}>PESO UNITÁRIO KG</th><th ${th}>PESO LÍQUIDO / KG</th><th ${th}>VALOR TOTAL</th>
    </tr></thead>
    <tbody>${linhasItens}</tbody>
  </table>

  <table style="border-collapse:collapse;margin-top:12px">
    ${linhaCab('TOTAL GERAL:', brl(p.totais.valor))}
    ${linhaCab('PESO LÍQUIDO GERAL:', `${kg(p.totais.peso_liquido)} kg`)}
    ${linhaCab('PESO BRUTO GERAL:', `${kg(p.totais.peso_bruto)} kg`)}
  </table>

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
    ...p.itens.map((i) => `- ${i.codigo || '-'} | ${i.descricao} | ${brl(i.valor_unit)} | ${i.unidade} | qtd ${qtd(i.quantidade)} | peso un ${kg(i.peso_unit)} | peso líq ${kg(i.peso_liquido)} | total ${brl(i.valor_total)}`),
    '',
    `TOTAL GERAL: ${brl(p.totais.valor)}`,
    `PESO LÍQUIDO GERAL: ${kg(p.totais.peso_liquido)} kg`,
    `PESO BRUTO GERAL: ${kg(p.totais.peso_bruto)} kg`,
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
  return transport().sendMail({ from, to: para, cc: cc || undefined, subject: assunto, html, text: texto });
}

async function testarSmtp() {
  if (!smtpConfigurado()) return { ok: false, mensagem: 'SMTP não configurado no .env' };
  await transport().verify();
  return { ok: true, mensagem: `Conectado em ${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587}` };
}

module.exports = { montarEmail, enviarEmail, testarSmtp, smtpConfigurado };
