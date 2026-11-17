'use strict';
// Estimativa de ICMS para a nota de brindes: alíquota interestadual + DIFAL do estado de destino.
// A mesma regra existe em web/public/app.js (calcularIcms) para o cálculo ao vivo na tela do pedido.

const UFS = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE',
  'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'];

// Alíquotas internas (modais) de 2026 — editáveis em Configurações. Conferir com a tabela usada pelo faturamento.
const ALIQUOTAS_PADRAO = {
  AC: 19, AL: 20.5, AM: 20, AP: 18, BA: 20.5, CE: 20, DF: 20, ES: 17, GO: 19, MA: 23, MG: 18, MS: 17, MT: 17,
  PA: 19, PB: 20, PE: 20.5, PI: 22.5, PR: 19.5, RJ: 20, RN: 20, RO: 19.5, RR: 20, RS: 17, SC: 17, SE: 20, SP: 18, TO: 20,
};

// Resolução do Senado 22/89: saídas do Sul/Sudeste (exceto ES) para Norte, Nordeste, Centro-Oeste e ES = 7%; demais = 12%.
const SUL_SUDESTE_SEM_ES = ['SP', 'RJ', 'MG', 'PR', 'SC', 'RS'];

function aliquotaInterestadual(origem, destino) {
  if (SUL_SUDESTE_SEM_ES.includes(origem) && !SUL_SUDESTE_SEM_ES.includes(destino)) return 7;
  return 12;
}

const r2 = (n) => Math.round(n * 100) / 100;

/** Retorna null se o destino não for uma UF conhecida. Valores em R$ sobre a base informada. */
function calcularIcms(ufDestino, base, cfg) {
  const destino = String(ufDestino || '').trim().toUpperCase();
  const origem = String(cfg.icms_uf_origem || 'SP').toUpperCase();
  const tabela = { ...ALIQUOTAS_PADRAO, ...(cfg.icms_aliquotas || {}) };
  if (!UFS.includes(destino) || !(destino in tabela)) return null;
  const valor = Number(base) || 0;
  const internaDestino = Number(tabela[destino]);
  if (origem === destino) {
    return { origem, destino, operacao: 'interna', base: valor, aliquota: internaDestino, valor_icms: r2(valor * internaDestino / 100),
      interna_destino: internaDestino, interestadual: null, difal_aliquota: 0, valor_difal: 0 };
  }
  const inter = aliquotaInterestadual(origem, destino);
  const difal = Math.max(0, r2(internaDestino - inter));
  return { origem, destino, operacao: 'interestadual', base: valor, aliquota: inter, valor_icms: r2(valor * inter / 100),
    interna_destino: internaDestino, interestadual: inter, difal_aliquota: difal, valor_difal: r2(valor * difal / 100) };
}

module.exports = { UFS, ALIQUOTAS_PADRAO, calcularIcms, aliquotaInterestadual };
