// fase6/missing-withdraw.js — lista QUAIS (corretora, moeda) faltam na tabela de saque,
// ordenado por frequência nas oportunidades Spot x Spot. Preencha só o topo da lista.
// Uso (dentro da pasta fase6): node missing-withdraw.js
const { getQuotesCached, NAMES } = require('./exchanges');
const { findOpportunities } = require('./opportunities');
const { getNetworks } = require('./withdraw');

(async () => {
  const r = await getQuotesCached(0);
  const rows = findOpportunities(r.quotes, {
    minNetPct: 0, minVol: 50000, includeNoVol: false,
    mercado: 'spot', corretora: '', includeSuspicious: false, limit: 300,
  }).filter((o) => o.buy.market === 'spot' && o.sell.market === 'spot');

  const falta = new Map(); // "CORRETORA|MOEDA" -> contagem
  let ok = 0;
  for (const o of rows) {
    let completo = true;
    for (const exId of [o.buy.exchange, o.sell.exchange]) {
      const n = await getNetworks(exId, o.base);
      if (!n.list.length) {
        completo = false;
        const k = `${NAMES[exId] || exId}|${o.base}`;
        falta.set(k, (falta.get(k) || 0) + 1);
      }
    }
    if (completo) ok++;
  }

  console.log(`Oportunidades Spot x Spot analisadas: ${rows.length} | com dado nas 2 pontas: ${ok}`);
  console.log('\nFALTA PREENCHER (mais frequentes primeiro):');
  [...falta.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)
    .forEach(([k, c]) => console.log(String(c).padStart(4), 'x', k.replace('|', '  ')));
})();