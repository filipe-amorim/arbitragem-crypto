'use strict';
const FEES = require('./fees');

const takerPct = (ex, mkt) => (FEES[ex] && FEES[ex][mkt] != null ? FEES[ex][mkt] : 0.1);
const SKIP_BASES = new Set(['USDT', 'USDC', 'USD', 'BRL']); // referências de câmbio, não são ativos de arbitragem

/**
 * Para cada ativo: melhor par (comprar na menor ASK, vender na maior BID), com taxa taker nas duas pontas.
 *
 * opts:
 *  minNetPct         lucro líquido mínimo em % (default -999 = tudo)
 *  maxGrossPct       acima disso = suspeito (ticker igual/token diferente/mercado travado). Default 30
 *  includeSuspicious true = não descarta os suspeitos
 *  minVol            volume 24h mínimo (USDT) exigido nas DUAS pontas. Default 0
 *  includeNoVol      true = aceita venues sem dado de volume. Default true
 *  mercado           'all' | 'spot' (spot x spot) | 'futures' (fut x fut) | 'mixed' (spot x fut)
 *  corretora         id da corretora que precisa estar em uma das pontas (ex.: 'bybit')
 *  limit             máximo de linhas. Default 100
 */
function findOpportunities(quotes, opts = {}) {
  const {
    minNetPct = -999, maxGrossPct = 30, includeSuspicious = false,
    minVol = 0, includeNoVol = true, mercado = 'all', corretora = '', limit = 100,
  } = opts;

  const byBase = new Map();
  for (const q of quotes) {
    if (SKIP_BASES.has(q.base)) continue;
    if (q.vol == null ? !includeNoVol : q.vol < minVol) continue;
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
        const type = buy.market === sell.market ? buy.market : 'mixed';
        if (mercado !== 'all' && type !== mercado) continue;
        if (corretora && buy.exchange !== corretora && sell.exchange !== corretora) continue;
        const gross = ((sell.bid - buy.ask) / buy.ask) * 100;
        if (gross > maxGrossPct && !includeSuspicious) continue;
        const fees = takerPct(buy.exchange, buy.market) + takerPct(sell.exchange, sell.market);
        const net = gross - fees;
        if (!best || net > best.net) best = { buy, sell, gross, fees, net };
      }
    }
    if (!best || best.net < minNetPct) continue;

    const { buy, sell } = best;
    const suspicious = best.gross > maxGrossPct;
    const alerts = [];
    if (sell.market === 'spot') alerts.push('venda no spot exige ter o ativo em estoque');
    if (buy.market === 'spot' && sell.market === 'spot' && buy.exchange !== sell.exchange) alerts.push('exige transferência (taxa de rede + tempo)');
    if (buy.market === 'futures' || sell.market === 'futures') alerts.push('futuros: considerar funding e margem');
    if (buy.quality === 'last' || sell.quality === 'last') alerts.push('preço last (sem bid/ask)');
    if (buy.quote === 'USDC' || sell.quote === 'USDC') alerts.push('cotado em USDC');
    if (String(buy.quote).includes('BRL') || String(sell.quote).includes('BRL')) alerts.push('BRL convertido por USDT/BRL — custo de câmbio não incluso');
    if (buy.vol == null || sell.vol == null) alerts.push('volume 24h indisponível');
    if (suspicious) alerts.push('spread suspeito: conferir se é o mesmo token');

    out.push({
      base,
      buy:  { exchange: buy.exchange,  market: buy.market,  price: buy.ask, vol: buy.vol },
      sell: { exchange: sell.exchange, market: sell.market, price: sell.bid, vol: sell.vol },
      grossPct: +best.gross.toFixed(4),
      feesPct: +best.fees.toFixed(4),
      netPct: +best.net.toFixed(4),
      liquidity: buy.vol != null && sell.vol != null ? Math.min(buy.vol, sell.vol) : null,
      type: buy.market + '->' + sell.market,
      venues: venues.length,
      alerts,
    });
  }
  out.sort((a, b) => b.netPct - a.netPct);
  return out.slice(0, limit);
}

module.exports = { findOpportunities, takerPct };