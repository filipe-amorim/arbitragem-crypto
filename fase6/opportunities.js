'use strict';
const FEES = require('./fees');

const takerPct = (ex, mkt) => (FEES[ex] && FEES[ex][mkt] != null ? FEES[ex][mkt] : 0.1);

/**
 * Para cada ativo: acha o melhor par (comprar na menor ASK, vender na maior BID),
 * desconta taxa taker das duas pontas e classifica o tipo de operação.
 *
 * opts:
 *  minNetPct         - spread líquido mínimo (default -999 = mostra tudo)
 *  maxGrossPct       - acima disso é provável ticker igual / token diferente / mercado travado (default 20)
 *  includeSuspicious - true para não descartar os "bons demais"
 *  minVol            - volume 24h mínimo (USDT) em CADA ponta
 *  includeNoVol      - true = aceita pontas sem dado de volume (volume conhecido ainda precisa ser >= minVol)
 *  mercado           - 'all' | 'spot' (spot x spot) | 'futures' (fut x fut) | 'mixed' (spot x fut)
 *  corretora         - id de corretora que precisa estar em uma das pontas ('' = todas)
 *  limit             - máximo de linhas (default 100)
 *
 * Todos os filtros são aplicados ANTES de escolher o melhor par de cada ativo,
 * para o melhor par ser sempre o melhor ENTRE os que passam nos filtros.
 */
function findOpportunities(quotes, opts = {}) {
  const {
    minNetPct = -999, maxGrossPct = 20, includeSuspicious = false, limit = 100,
    minVol = 0, includeNoVol = true, mercado = 'all', corretora = '',
  } = opts;

  const volOk = (q) => (q.vol == null ? includeNoVol : q.vol >= minVol);
  const mercadoOk = (b, s) => {
    if (mercado === 'spot') return b.market === 'spot' && s.market === 'spot';
    if (mercado === 'futures') return b.market === 'futures' && s.market === 'futures';
    if (mercado === 'mixed') return b.market !== s.market;
    return true;
  };
  const corretoraOk = (b, s) => !corretora || b.exchange === corretora || s.exchange === corretora;

  const byBase = new Map();
  for (const q of quotes) {
    if (!volOk(q)) continue;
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
        if (!mercadoOk(buy, sell) || !corretoraOk(buy, sell)) continue;
        const gross = ((sell.bid - buy.ask) / buy.ask) * 100;
        if (gross > maxGrossPct && !includeSuspicious) continue;
        const fees = takerPct(buy.exchange, buy.market) + takerPct(sell.exchange, sell.market);
        const net = gross - fees;
        // CORREÇÃO: antes comparava com best.netPct (inexistente), então o melhor par nunca era atualizado.
        if (!best || net > best.net) best = { buy, sell, gross, fees, net };
      }
    }
    if (!best) continue;
    if (best.net < minNetPct) continue;

    const { buy, sell } = best;
    const suspicious = best.gross > maxGrossPct;
    const alerts = [];
    if (sell.market === 'spot') alerts.push('venda no spot exige ter o ativo em estoque');
    if (buy.market === 'spot' && sell.market === 'spot' && buy.exchange !== sell.exchange) alerts.push('exige transferência (taxa de rede + tempo)');
    if (buy.market === 'futures' || sell.market === 'futures') alerts.push('futuros: considerar funding e margem');
    if (buy.quality === 'last' || sell.quality === 'last') alerts.push('preço last (sem bid/ask)');
    if (buy.quote === 'USDC' || sell.quote === 'USDC') alerts.push('cotado em USDC');
    if (String(buy.quote).includes('BRL') || String(sell.quote).includes('BRL')) alerts.push('BRL convertido por USDT/BRL — custo de câmbio não incluso');
    if (buy.vol == null || sell.vol == null) alerts.push('volume 24h indisponível em uma das pontas');
    if (suspicious) alerts.push('spread suspeito: conferir se é o mesmo token');

    const leg = (q, price) => ({ exchange: q.exchange, market: q.market, price, vol: q.vol, quote: q.quote, quality: q.quality });

    out.push({
      base,
      buy: leg(buy, buy.ask),
      sell: leg(sell, sell.bid),
      grossPct: +best.gross.toFixed(4),
      feesPct: +best.fees.toFixed(4),
      netPct: +best.net.toFixed(4),
      // liquidez = volume 24h do lado mais fraco; null se faltar dado em alguma ponta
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