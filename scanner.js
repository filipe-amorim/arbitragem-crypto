// scanner.js — FASE 6.2 (substitui o da Fase 6)
// Mesma rota /api/opportunities, 16 corretoras (fase6/) + custo de saque por rede (Spot x Spot).
const express = require('express');
const router = express.Router();
const { getQuotesCached, NAMES } = require('./fase6/exchanges');
const { findOpportunities } = require('./fase6/opportunities');
const { bestRoute } = require('./fase6/withdraw');

const CACHE_MS = 5000;

// --- Fase 6.2 ---
const TRADE_USD_DEFAULT = 1000;   // ticket de referência (US$); sobrescreva com ?ticket=500
const WITHDRAW_TOP = 20;          // calcula saque só nas N primeiras Spot x Spot (cache de 6h)
const WITHDRAW_TIMEOUT_MS = 6000; // se a consulta de taxa demorar, não trava o scanner

const isSpotSpot = (row) => row.buy.market === 'spot' && row.sell.market === 'spot';

async function addWithdraw(rows, tradeUsd) {
  const targets = rows.filter(isSpotSpot).slice(0, WITHDRAW_TOP);
  await Promise.all(targets.map(async (row) => {
    try {
      const w = await Promise.race([
        bestRoute({
          coin: row.symbol,
          buyEx: row.buy.id,
          sellEx: row.sell.id,
          buyPrice: row.buy.price,
          tradeUsd,
          spreadNetPct: row.net,
        }),
        new Promise((resolve) => setTimeout(() => resolve({ status: 'TIMEOUT' }), WITHDRAW_TIMEOUT_MS)),
      ]);
      row.withdraw = w;
      row.netFinal = w.status === 'OK' ? w.netPct : null; // spread após taxas taker E saque
    } catch (e) {
      row.withdraw = { status: 'ERRO' };
      row.netFinal = null;
    }
  }));
  return rows;
}

router.get('/opportunities', async (req, res) => {
  try {
    const q = req.query;
    const r = await getQuotesCached(CACHE_MS);
    const tradeUsd = Number(q.ticket) > 0 ? Number(q.ticket) : TRADE_USD_DEFAULT;

    const rows = findOpportunities(r.quotes, {
      minNetPct: q.min !== undefined && q.min !== '' ? Number(q.min) : -999,
      minVol: Number(q.minvol ?? 50000),
      includeNoVol: q.semvol === '1',
      mercado: ['spot', 'futures', 'mixed'].includes(q.mercado) ? q.mercado : 'all',
      corretora: String(q.corretora || ''),
      includeSuspicious: q.todos === '1',
      limit: Math.min(Number(q.limit ?? 150), 500),
    }).map((o) => ({
      symbol: o.base,
      buy:  { id: o.buy.exchange,  ex: NAMES[o.buy.exchange]  || o.buy.exchange,  market: o.buy.market,  price: o.buy.price,  vol: o.buy.vol,  quote: o.buy.quote },
      sell: { id: o.sell.exchange, ex: NAMES[o.sell.exchange] || o.sell.exchange, market: o.sell.market, price: o.sell.price, vol: o.sell.vol, quote: o.sell.quote },
      gross: o.grossPct, fees: o.feesPct, net: o.netPct,
      liquidity: o.liquidity, type: o.type, venues: o.venues, alerts: o.alerts,
    }));

    await addWithdraw(rows, tradeUsd);

    // estado por corretora: ok (todos os mercados), warn (parcial), erro (nenhum)
    const byEx = {};
    for (const s of r.status) (byEx[s.id] = byEx[s.id] || []).push(s.ok);
    const exchanges = Object.entries(byEx).map(([id, arr]) => ({
      id, name: NAMES[id] || id,
      state: arr.every(Boolean) ? 'ok' : arr.some(Boolean) ? 'warn' : 'erro',
    }));

    res.json({ updatedAt: r.at, fx: r.fx, tradeUsd, exchanges, errors: r.status.filter((s) => !s.ok), count: rows.length, rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;