// fase6/check-withdraw.js — testa quais corretoras entregam taxa de saque por rede
// Uso (dentro da pasta fase6): node check-withdraw.js
// IMPORTANTE: ajuste os nomes em EXS para serem IGUAIS aos usados no seu scanner/config.

const { getNetworks } = require('./withdraw');

const EXS = [
  'BINANCE', 'BYBIT', 'OKX', 'MEXC', 'HTX', 'WHITEBIT', 'GATE', 'KUCOIN',
  'BINGX', 'BITGET', 'XT', 'BRASILBITCOIN', 'MERCADOBITCOIN', 'FOXBIT',
];
const COINS = ['USDT', 'BTC'];

(async () => {
  console.log('CORRETORA        MOEDA  FONTE    REDES  AMOSTRA (rede:taxa)');
  console.log('-'.repeat(78));
  for (const ex of EXS) {
    for (const coin of COINS) {
      const r = await getNetworks(ex, coin);
      const amostra = r.list.slice(0, 3).map((n) => `${n.network}:${n.fee}`).join('  ');
      console.log(
        ex.padEnd(16), coin.padEnd(6),
        (r.source || 'SEM DADO').padEnd(8),
        String(r.list.length).padEnd(6), amostra
      );
    }
  }
  console.log('\nSEM DADO = preencher em withdraw-fees.json (tabela manual).');
})();