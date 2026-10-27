'use strict';
// Uso:  node check-exchanges.js            (testa todas)
//       node check-exchanges.js bybit okx  (testa só essas)
const { fetchAll } = require('./exchanges');
const { findOpportunities } = require('./opportunities');

(async () => {
  const only = process.argv.slice(2);
  const r = await fetchAll(only.length ? only : undefined);

  console.log('\n=== STATUS POR CORRETORA/MERCADO ===');
  for (const s of r.status) {
    const tag = s.ok ? (s.count > 0 ? 'OK  ' : 'VAZIO') : 'FALHA';
    console.log(
      tag.padEnd(6), s.id.padEnd(15), s.market.padEnd(8),
      String(s.count).padStart(5), 'pares', s.ms != null ? s.ms + 'ms' : '', s.error ? '-> ' + s.error : ''
    );
  }
  console.log('\n=== COBERTURA DE VOLUME (pares com volume 24h / total) ===');
  const cov = {};
  for (const q of r.quotes) { const k = q.exchange + ' ' + q.market; cov[k] = cov[k] || [0, 0]; cov[k][1]++; if (q.vol) cov[k][0]++; }
  for (const [k, [a, b]] of Object.entries(cov)) console.log(k.padEnd(24), String(a).padStart(5) + '/' + b, a === 0 ? '  <-- SEM VOLUME (campo errado ou ausente)' : '');
  console.log('\nUSDT/BRL usado na conversão:', r.fx ? r.fx.toFixed(4) : 'indisponível');
  console.log('Tempo total:', r.tookMs + 'ms | linhas de cotação:', r.quotes.length);

  console.log('\n=== BTC em cada corretora ===');
  r.quotes.filter((q) => q.base === 'BTC').forEach((q) =>
    console.log(q.exchange.padEnd(15), q.market.padEnd(8), 'bid', q.bid.toFixed(2).padStart(12), 'ask', q.ask.toFixed(2).padStart(12), q.quality));

  console.log('\n=== TOP 15 OPORTUNIDADES (líquido, já com taxa taker) ===');
  findOpportunities(r.quotes, { limit: 15 }).forEach((o) =>
    console.log(
      o.base.padEnd(10), 'net', String(o.netPct).padStart(8) + '%', '| bruto', String(o.grossPct).padStart(8) + '%',
      '| comprar', (o.buy.exchange + '/' + o.buy.market).padEnd(24), 'vender', (o.sell.exchange + '/' + o.sell.market).padEnd(24),
      '|', o.alerts.join('; ')
    ));
})();