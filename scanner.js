// scanner.js — FASE 6 (substitui o da Fase 5)
// Mesma rota /api/opportunities, agora alimentada por 16 corretoras (fase6/).
const express = require('express');
const router = express.Router();
const { getQuotesCached, NAMES } = require('./fase6/exchanges');
const { findOpportunities } = require('./fase6/opportunities');

const CACHE_MS = 5000;

router.get('/opportunities', async (req, res) => {
  try {
    const q = req.query;
    const r = await getQuotesCached(CACHE_MS);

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
      buy:  { id: o.buy.exchange,  ex: NAMES[o.buy.exchange]  || o.buy.exchange,  market: o.buy.market,  price: o.buy.price,  vol: o.buy.vol },
      sell: { id: o.sell.exchange, ex: NAMES[o.sell.exchange] || o.sell.exchange, market: o.sell.market, price: o.sell.price, vol: o.sell.vol },
      gross: o.grossPct, fees: o.feesPct, net: o.netPct,
      liquidity: o.liquidity, type: o.type, alerts: o.alerts,
    }));

    // estado por corretora: ok (todos os mercados), warn (parcial), erro (nenhum)
    const byEx = {};
    for (const s of r.status) (byEx[s.id] = byEx[s.id] || []).push(s.ok);
    const exchanges = Object.entries(byEx).map(([id, arr]) => ({
      id, name: NAMES[id] || id,
      state: arr.every(Boolean) ? 'ok' : arr.some(Boolean) ? 'warn' : 'erro',
    }));

    res.json({ updatedAt: r.at, fx: r.fx, exchanges, errors: r.status.filter((s) => !s.ok), count: rows.length, rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;