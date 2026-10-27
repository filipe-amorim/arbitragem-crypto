'use strict';
const FEES = require('./fees');

const takerPct = (ex, mkt) => (FEES[ex] && FEES[ex][mkt] != null ? FEES[ex][mkt] : 0.1);

/**
 * Para cada ativo: acha o melhor par (comprar na menor ASK, vender na maior BID),
 * desconta taxa taker das duas pontas e classifica o tipo de operação.
 *
 * opts:
 *  minNetPct        - filtra por spread líquido mínimo (default -999 = mostra tudo)
 *  maxGrossPct      - acima disso é provável ticker igual / token diferente / mercado travado (default 20)
 *  includeSuspicious- true para não descartar os "bons demais"
 *  limit            - máximo de linhas (default 100)
 */
function findOpportunities(quotes, opts = {}) {
  const { minNetPct = -999, maxGrossPct = 20, includeSuspicious = false, limit = 100 } = opts;
  const byBase = new Map();
  for (const q of quotes) {
    if (!byBase.has(q.base)) byBase.set(q.base, []);
    byBase.get(q.base).push(q);
  }

  const out = [];
  for (const [base, venues] of byBase) {
    if (venues.length < 2) continue;
    let best = null;
    for (const buy of venues) {
      for (const sell of venues) {
        if (buy.exchange === sell.exchange && buy.market === sell.market) continue;
        const gross = ((sell.bid - buy.ask) / buy.ask) * 100;
        const fees = takerPct(buy.exchange, buy.market) + takerPct(sell.exchange, sell.market);
        const net = gross - fees;
        if (!best || net > best.netPct) best = { buy, sell, gross, fees, net };
      }
    }
    if (!best) continue;
    const suspicious = best.gross > maxGrossPct;
    if (suspicious && !includeSuspicious) continue;
    if (best.net < minNetPct) continue;

    const { buy, sell } = best;
    const alerts = [];
    if (sell.market === 'spot') alerts.push('venda no spot exige ter o ativo em estoque');
    if (buy.market === 'spot' && sell.market === 'spot' && buy.exchange !== sell.exchange) alerts.push('exige transferência (taxa de rede + tempo)');
    if (buy.market === 'futures' || sell.market === 'futures') alerts.push('futuros: considerar funding e margem');
    if (buy.quality === 'last' || sell.quality === 'last') alerts.push('preço last (sem bid/ask)');
    if (buy.quote === 'USDC' || sell.quote === 'USDC') alerts.push('cotado em USDC');
    if (String(buy.quote).includes('BRL') || String(sell.quote).includes('BRL')) alerts.push('BRL convertido por USDT/BRL — custo de câmbio não incluso');
    if (suspicious) alerts.push('spread suspeito: conferir se é o mesmo token');

    out.push({
      base,
      buy:  { exchange: buy.exchange,  market: buy.market,  price: buy.ask },
      sell: { exchange: sell.exchange, market: sell.market, price: sell.bid },
      grossPct: +best.gross.toFixed(4),
      feesPct: +best.fees.toFixed(4),
      netPct: +best.net.toFixed(4),
      type: buy.market + '->' + sell.market,
      venues: venues.length,
      alerts,
    });
  }
  out.sort((a, b) => b.netPct - a.netPct);
  return out.slice(0, limit);
}

module.exports = { findOpportunities, takerPct };