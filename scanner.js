// scanner.js — FASE 6.3 (substitui o da Fase 6.2)
// Mesma rota /api/opportunities, 16 corretoras (fase6/) + custo de saque (6.2) + profundidade do book (6.3).
const express = require('express');
const router = express.Router();
const { getQuotesCached, NAMES } = require('./fase6/exchanges');
const { findOpportunities } = require('./fase6/opportunities');
const { bestRoute } = require('./fase6/withdraw');
const { analyze } = require('./fase6/depth');

const CACHE_MS = 5000;

// --- Fase 6.2 ---
const TRADE_USD_DEFAULT = 1000;   // ticket de referência (US$); sobrescreva com ?ticket=500
const WITHDRAW_TOP = 20;          // calcula saque só nas N primeiras Spot x Spot (cache de 6h)
const WITHDRAW_TIMEOUT_MS = 6000; // se a consulta de taxa demorar, não trava o scanner

// --- Fase 6.3 ---
const DEPTH_TOP = 25;             // busca o book só nas N primeiras linhas (evita rate limit)
const DEPTH_TIMEOUT_MS = 10000;    // book lento não trava o scanner
const TOL_DEFAULT_PCT = 0.5;      // tolerância de deslizamento (%) a partir do melhor preço; ?tol=1

const isSpotSpot = (row) => row.buy.market === 'spot' && row.sell.market === 'spot';
const mk = (m) => (m === 'spot' ? 's' : 'f'); // formato do depth.js

function withTimeout(promise, ms, msg) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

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

// Fase 6.3: order book real nas duas pontas (topo, capacidade em USDT, preço médio do ticket, ticket máx. com lucro)
// Calculado EM SEGUNDO PLANO, com no máximo DEPTH_POOL consultas simultâneas: a tela nunca espera o book
// (evita estourar timeout/rate limit com dezenas de requisições de uma vez). Enquanto não há resultado: status 'PEND'.
const DEPTH_POOL = 6;             // linhas analisadas ao mesmo tempo
const DEPTH_REFRESH_MS = 4000;    // idade máxima do book antes de recalcular
const depthCache = new Map();     // chave da linha -> { t, depth, busy, lastMsg }
const depthQueue = [];
let depthRunning = 0;

function depthPump() {
  while (depthRunning < DEPTH_POOL && depthQueue.length) {
    const job = depthQueue.shift();
    depthRunning++;
    job().finally(() => { depthRunning--; depthPump(); });
  }
}

function addDepth(rows, tradeUsd, tolPct) {
  const targets = rows.slice(0, DEPTH_TOP);
  if (depthCache.size > 3000) depthCache.clear(); // limpeza simples
  for (const row of targets) {
    const bq = row.buy.quote || 'USDT', sq = row.sell.quote || 'USDT';
    if (/BRL/.test(bq) || /BRL/.test(sq)) {
      row.depth = { status: 'NA', msg: 'cotação em BRL convertida: sem book em USDT' };
      continue;
    }
    const key = `${row.symbol}|${row.buy.id}${row.buy.market}|${row.sell.id}${row.sell.market}|${tradeUsd}|${tolPct}`;
    let e = depthCache.get(key);
    if (!e) { e = { t: 0, depth: null, busy: false, lastMsg: '' }; depthCache.set(key, e); }
    if (!e.busy && Date.now() - e.t > DEPTH_REFRESH_MS) {
      e.busy = true;
      const fees = row.fees, buy = row.buy, sell = row.sell, base = row.symbol;
      depthQueue.push(async () => {
        try {
          const d = await withTimeout(
            analyze(
              {
                base,
                buy:  { ex: buy.id,  market: mk(buy.market),  quote: bq },
                sell: { ex: sell.id, market: mk(sell.market), quote: sq },
                feePct: fees / 100, // fees vem em % (0.300 = 0,3%)
              },
              { ticket: tradeUsd, tol: tolPct / 100, minNetPct: 0 }
            ),
            DEPTH_TIMEOUT_MS,
            'book demorou demais'
          );
          e.depth = { status: 'OK', tol: tolPct / 100, ...d };
          e.lastMsg = '';
        } catch (err) {
          const msg = String(err.message || err).slice(0, 140);
          e.depth = { status: 'ERRO', msg };
          if (msg !== e.lastMsg) { console.warn(`[depth] ${base} ${buy.id}(${buy.market})→${sell.id}(${sell.market}): ${msg}`); e.lastMsg = msg; }
        }
        e.t = Date.now();
        e.busy = false;
      });
    }
    row.depth = e.depth || { status: 'PEND' };
  }
  depthPump();
  return rows;
}

router.get('/opportunities', async (req, res) => {
  try {
    const q = req.query;
    const r = await getQuotesCached(CACHE_MS);
    const tradeUsd = Number(q.ticket) > 0 ? Number(q.ticket) : TRADE_USD_DEFAULT;
    const tolPct = Number(q.tol) > 0 ? Math.min(Number(q.tol), 5) : TOL_DEFAULT_PCT;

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

    // saque (6.2) e book (6.3) em paralelo
    addDepth(rows, tradeUsd, tolPct); // não espera: roda em segundo plano
    await addWithdraw(rows, tradeUsd);

    // estado por corretora: ok (todos os mercados), warn (parcial), erro (nenhum)
    const byEx = {};
    for (const s of r.status) (byEx[s.id] = byEx[s.id] || []).push(s.ok);
    const exchanges = Object.entries(byEx).map(([id, arr]) => ({
      id, name: NAMES[id] || id,
      state: arr.every(Boolean) ? 'ok' : arr.some(Boolean) ? 'warn' : 'erro',
    }));

    res.json({ updatedAt: r.at, fx: r.fx, tradeUsd, tolPct, exchanges, errors: r.status.filter((s) => !s.ok), count: rows.length, rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;