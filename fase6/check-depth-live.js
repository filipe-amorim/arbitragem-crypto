// node fase6/check-depth-live.js — roda exatamente o caminho do scanner (mesmos ids/mercados) nas 15 primeiras linhas e mostra o erro real
const { getQuotesCached, NAMES } = require('./exchanges');
const { findOpportunities } = require('./opportunities');
const { analyze } = require('./depth');

(async () => {
  const r = await getQuotesCached(5000);
  const rows = findOpportunities(r.quotes, { minNetPct: -999, minVol: 50000, includeNoVol: false, mercado: 'all', corretora: '', includeSuspicious: false, limit: 15 });
  for (const o of rows) {
    const tag = `${o.base} ${o.buy.exchange}(${o.buy.market})/${o.buy.quote} → ${o.sell.exchange}(${o.sell.market})/${o.sell.quote}`;
    try {
      const d = await analyze({
        base: o.base,
        buy:  { ex: o.buy.exchange,  market: o.buy.market === 'spot' ? 's' : 'f', quote: o.buy.quote },
        sell: { ex: o.sell.exchange, market: o.sell.market === 'spot' ? 's' : 'f', quote: o.sell.quote },
        feePct: o.feesPct / 100,
      }, { ticket: 1000, tol: 0.005 });
      console.log('OK   ', tag, '| topo compra $' + d.buy.topUsdt.toFixed(0), '| topo venda $' + d.sell.topUsdt.toFixed(0), '| máx c/ lucro $' + d.arb.maxUsdt.toFixed(0));
    } catch (e) { console.log('FALHA', tag, '→', e.message); }
  }
})();