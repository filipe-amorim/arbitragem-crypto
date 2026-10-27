'use strict';
/**
 * Taxas TAKER em % (ordem a mercado), nível padrão (VIP 0).
 * ⚠️ VERIFICAR CADA UMA no site da corretora — mudam com VIP, token de desconto e promoções.
 * Edite aqui; o resto do sistema lê deste arquivo.
 */
module.exports = {
  binance:     { spot: 0.10, futures: 0.05 },
  bybit:       { spot: 0.10, futures: 0.055 },
  okx:         { spot: 0.10, futures: 0.05 },
  mexc:        { spot: 0.05, futures: 0.02 },
  htx:         { spot: 0.20, futures: 0.05 },
  whitebit:    { spot: 0.10, futures: 0.055 },
  gate:        { spot: 0.20, futures: 0.05 },
  kucoin:      { spot: 0.10, futures: 0.06 },
  bingx:       { spot: 0.10, futures: 0.05 },
  bitget:      { spot: 0.10, futures: 0.06 },
  ourbit:      { spot: 0.00, futures: 0.04 },   // fonte: CoinGecko (indireta)
  xt:          { spot: 0.20, futures: 0.06 },
  brasilbitcoin: { spot: 0.50 },                // PLACEHOLDER — conferir
  mercadobitcoin:{ spot: 0.70 },                // PLACEHOLDER — conferir
  foxbit:      { spot: 0.50 },                  // PLACEHOLDER — conferir
  hyperliquid: { futures: 0.045 },
};