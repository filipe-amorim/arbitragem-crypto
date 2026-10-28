// node fase6/check-depth.js  — testa os adapters e imprime profundidade de exemplos
const { analyze, getBook } = require('./depth');
const f = (n) => (n == null ? 'n/d' : n.toLocaleString('en-US', { maximumFractionDigits: 6 }));

(async () => {
  // 1) saúde de cada adapter (spot, BTC/USDT)
  const exs = ['binance','bybit','okx','mexc','htx','whitebit','gate','kucoin','bingx','bitget','xt'];
  for (const ex of exs) {
    for (const m of ['s', 'f']) {
      try {
        const b = await getBook(ex, m, 'BTC', 'USDT');
        console.log(`OK   ${ex}(${m})  bid ${f(b.bids[0][0])}  ask ${f(b.asks[0][0])}  níveis ${b.bids.length}/${b.asks.length}`);
      } catch (e) { console.log(`FALHA ${ex}(${m}) → ${e.message}`); }
    }
  }
  // 2) exemplo da tela: NIGHT comprar HTX(s), vender Binance(s), taxas 0,3%
  try {
    const r = await analyze({ base: 'NIGHT', quote: 'USDT', buy: { ex: 'htx', market: 's' }, sell: { ex: 'binance', market: 's' }, feePct: 0.003 }, { ticket: 1000, tol: 0.005 });
    console.log('\nNIGHT/USDT HTX→Binance', JSON.stringify(r, null, 2));
  } catch (e) { console.log('exemplo NIGHT falhou:', e.message); }
})();