// fase6/check-network.js — Fase 7: testa o status de rede (saque/depósito) por corretora
// Uso (na raiz do projeto): node fase6/check-network.js        ou  node fase6/check-network.js SOL ETH
// Mostra, por rede: S = saque aberto, D = depósito aberto (minúsculo = fechado).
const { getNetworks } = require('./withdraw');

const EXS = ['HTX', 'KUCOIN', 'BITGET', 'WHITEBIT', 'GATE', 'XT', 'BINANCE', 'OKX', 'MEXC', 'BYBIT', 'BINGX'];
const COINS = process.argv.slice(2).length ? process.argv.slice(2).map((c) => c.toUpperCase()) : ['USDT', 'BTC'];

(async () => {
  console.log('CORRETORA   MOEDA  FONTE     BOLINHA   REDES (S/D)');
  console.log('-'.repeat(90));
  for (const ex of EXS) {
    for (const coin of COINS) {
      const r = await getNetworks(ex, coin);
      const dot = r.source !== 'api' ? 'AMARELA' : r.list.some((n) => n.withdraw) ? 'verde' : 'VERMELHA';
      const nets = r.list.slice(0, 6).map((n) => `${n.network}:${n.withdraw ? 'S' : 's'}${n.deposit ? 'D' : 'd'}`).join(' ');
      console.log(ex.padEnd(11), coin.padEnd(6), (r.source || 'SEM DADO').padEnd(9), dot.padEnd(9), nets);
    }
  }
  console.log('\nAMARELA = sem API pública de status (vai precisar da chave de API da corretora).');
})();
