/**
 * LOGGER - grava 1 linha por coleta em log-spread.csv
 * ---------------------------------------------------------------------------
 * Recebe: { a: cotação Binance, b: cotação Coinbase, r: resultado do calc() }
 *
 * Colunas (rota "X_Y" = compra em X no ask, vende em Y no bid):
 *   ts                  horário UTC da coleta
 *   binance_bid/ask     melhor venda/compra na Binance
 *   coinbase_bid/ask    melhor venda/compra na Coinbase
 *   bruto_bin_cb_pct    spread bruto comprando na Binance e vendendo na Coinbase (%)
 *   liq_bin_cb_pct      spread líquido da mesma rota, já com taxas taker (%)
 *   bruto_cb_bin_pct    spread bruto comprando na Coinbase e vendendo na Binance (%)
 *   liq_cb_bin_pct      spread líquido da mesma rota, já com taxas taker (%)
 *   oportunidade        true se a melhor rota tem líquido > 0
 *
 * Por que gravar as duas rotas: a "melhor" esconde o que acontece na rota
 * perdedora. Com as duas, dá para ver se existe assimetria sistemática.
 */

const fs = require('fs');
const path = require('path');

const ARQUIVO = path.join(__dirname, 'log-spread.csv');
const CAB =
  'ts,binance_bid,binance_ask,coinbase_bid,coinbase_ask,' +
  'bruto_bin_cb_pct,liq_bin_cb_pct,bruto_cb_bin_pct,liq_cb_bin_pct,oportunidade\n';

// Spread bruto em %: compra no ask de "comprar", vende no bid de "vender".
const brutoPct = (comprar, vender) =>
  ((vender.bid - comprar.ask) / comprar.ask) * 100;

function registrar({ a, b, r }) {
  // r.rotas[0] = comprar na Binance (a) e vender na Coinbase (b)
  // r.rotas[1] = comprar na Coinbase (b) e vender na Binance (a)
  const campos = [
    new Date().toISOString(),
    a.bid, a.ask, b.bid, b.ask,
    brutoPct(a, b), r.rotas[0].liquidoPct,
    brutoPct(b, a), r.rotas[1].liquidoPct,
    r.oportunidade
  ];

  // Proteção: não grava linha com dado faltando, para não contaminar o histórico.
  if (campos.some(v => v === undefined || v === null || Number.isNaN(v))) {
    throw new Error('campos inválidos: ' + JSON.stringify(campos));
  }

  if (!fs.existsSync(ARQUIVO)) fs.writeFileSync(ARQUIVO, CAB);
  fs.appendFileSync(ARQUIVO, campos.join(',') + '\n');
}

module.exports = { registrar };