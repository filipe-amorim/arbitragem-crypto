// scanner.js — FASE 9: valor alocado (?ticket=) → preço médio de compra/venda pelo book e spread médio
//   row.depth.vwap (fase6/depth.js). row.netAvg = spread médio − taxas (%); row.netFinal usa o médio quando há book.
// --- histórico: FASE 7 (status da rede por ponta: bolinhas verde/amarela/vermelha ao lado de cada corretora)
// Fase 7: saque/status agora consultado em TODAS as linhas Spot x Spot (antes só nas 20 primeiras).
//         Cada linha recebe row.withdraw.net = { buy:{state,msg}, sell:{state,msg} } (state g/y/r).
// Fase 7.2: status da rede em TODAS as linhas que vão para a tela (Spot e Futuros) — só nelas, nada além.
//           Spot x Spot: rota + custo de saque + status. Linhas com Futuros: só o status (sem custo).
// --- histórico: FASE 6.4b ---
// Mudanças de velocidade:
//  1) Cotações buscadas num CICLO CONTÍNUO em segundo plano (a cada QUOTES_INTERVAL_MS).
//     A rota responde na hora com a última foto: a tela nunca espera as 15 corretoras.
//  2) Saque/status da rede (6.2) agora também em segundo plano, com cache (antes segurava a resposta até 6 s).
//     O lucro após saque é recalculado a cada ciclo com o spread atual.
//  3) Book (6.3) continua em segundo plano, como antes.
//  4) A resposta informa os tempos (ciclo de cotações, idade dos dados, tempo do servidor) para a tela mostrar.
// Rotas de visão por moeda (/coins, /coin/:symbol) removidas junto com o menu de moedas.
const express = require('express');
const router = express.Router();
const { getQuotesCached, NAMES } = require('./fase6/exchanges');
const { findOpportunities } = require('./fase6/opportunities');
const { bestRoute, netStatus } = require('./fase6/withdraw');
const { analyze } = require('./fase6/depth');
const FEES = require('./fase6/fees');
const taker = (ex, m) => ((FEES[ex] || {})[m === 'spot' ? 'spot' : 'futures'] ?? 0.1) / 100; // decimal

// --- Fase 6.4b: ciclo de cotações ---
const QUOTES_INTERVAL_MS = 2000;  // intervalo mínimo entre buscas completas. Se aparecer erro 429 (rate limit), suba para 3000-5000
const QUOTES_MAX_AGE_MS = 1000;   // passado ao getQuotesCached: abaixo disso ele reaproveita o cache interno

// --- Fase 6.2 ---
const TRADE_USD_DEFAULT = 1000;   // ticket de referência (US$); sobrescreva com ?ticket=500
const WITHDRAW_TOP = 500;         // Fase 7: todas as Spot x Spot (o cache por corretora:moeda evita excesso de chamadas)
const WITHDRAW_TIMEOUT_MS = 8000; // consulta lenta não trava nada (roda em segundo plano)
const WITHDRAW_REFRESH_MS = 60000; // rota recalculada a cada 60 s (dado da corretora em cache de 5 min)
const WITHDRAW_POOL = 6;          // consultas de saque simultâneas

// --- Fase 6.3 ---
const DEPTH_TOP = 25;             // busca o book só nas N primeiras linhas (evita rate limit)
const DEPTH_TIMEOUT_MS = 10000;   // book lento não trava o scanner
const TOL_DEFAULT_PCT = 0.5;      // tolerância de deslizamento (%) a partir do melhor preço; ?tol=1
const DEPTH_POOL = 6;             // linhas analisadas ao mesmo tempo
const DEPTH_REFRESH_MS = 4000;    // idade máxima do book antes de recalcular

const isSpotSpot = (row) => row.buy.market === 'spot' && row.sell.market === 'spot';
const mk = (m) => (m === 'spot' ? 's' : 'f'); // formato do depth.js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(promise, ms, msg) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

// ---------------------------------------------------------------------------
// Ciclo contínuo de cotações (uma busca por vez; nunca sobrepõe)
// ---------------------------------------------------------------------------
let snap = null;          // última foto: { at, fx, quotes, status }
let snapMs = null;        // quanto levou a última busca completa (ms)
let loopErr = null;
let firstSnap = null;     // promessa da 1ª foto (as primeiras requisições esperam por ela)

async function quotesLoop() {
  for (;;) {
    const t0 = Date.now();
    try {
      const r = await getQuotesCached(QUOTES_MAX_AGE_MS);
      snap = r;
      snapMs = Date.now() - t0;
      loopErr = null;
    } catch (e) {
      loopErr = String(e.message || e);
      console.warn('[cotações] falha no ciclo:', loopErr);
    }
    const wait = QUOTES_INTERVAL_MS - (Date.now() - t0);
    await sleep(Math.max(250, wait));
  }
}

function getSnap() {
  if (snap) return Promise.resolve(snap);
  if (!firstSnap) {
    firstSnap = (async () => {
      quotesLoop(); // inicia o ciclo (roda para sempre)
      while (!snap) {
        if (loopErr) throw new Error(loopErr);
        await sleep(100);
      }
      return snap;
    })();
    firstSnap.catch(() => { firstSnap = null; });
  }
  return firstSnap;
}

// ---------------------------------------------------------------------------
// Fila genérica de trabalhos em segundo plano (limite de simultâneos)
// ---------------------------------------------------------------------------
function makePool(size) {
  const queue = [];
  let running = 0;
  const pump = () => {
    while (running < size && queue.length) {
      const job = queue.shift();
      running++;
      job().finally(() => { running--; pump(); });
    }
  };
  return (job) => { queue.push(job); pump(); };
}
const depthPool = makePool(DEPTH_POOL);
const withdrawPool = makePool(WITHDRAW_POOL);

// ---------------------------------------------------------------------------
// Saque / status da rede (6.2) — segundo plano + cache por rota
// O custo do saque é guardado em pontos percentuais (cost = net usado na consulta − netPct devolvido),
// assim o "lucro após saque" acompanha o spread atual sem reconsultar a corretora.
// ---------------------------------------------------------------------------
const withdrawCache = new Map(); // chave -> { t, w, cost, busy }

function addWithdraw(rows, tradeUsd, top = WITHDRAW_TOP) {
  if (withdrawCache.size > 3000) withdrawCache.clear();
  // Fase 7.2: só as linhas da resposta = as que estão na tela (já filtradas por mercado/corretora/spread)
  const targets = rows.slice(0, top);
  for (const row of targets) {
    const ss = isSpotSpot(row);
    const key = ss ? `${row.symbol}|${row.buy.id}|${row.sell.id}|${tradeUsd}` : `${row.symbol}|${row.buy.id}|${row.sell.id}|net`;
    let e = withdrawCache.get(key);
    if (!e) { e = { t: 0, w: null, cost: null, busy: false }; withdrawCache.set(key, e); }
    if (!e.busy && Date.now() - e.t > WITHDRAW_REFRESH_MS) {
      e.busy = true;
      const args = {
        coin: row.symbol, buyEx: row.buy.id, sellEx: row.sell.id,
        buyPrice: row.buy.price, tradeUsd, spreadNetPct: row.net,
      };
      withdrawPool(async () => {
        try {
          const w = ss
            ? await withTimeout(bestRoute(args), WITHDRAW_TIMEOUT_MS, 'TIMEOUT')
            : { status: 'NA', net: await withTimeout(netStatus(args), WITHDRAW_TIMEOUT_MS, 'TIMEOUT') };
          e.w = w;
          e.cost = w.status === 'OK' && isFinite(w.netPct) ? args.spreadNetPct - w.netPct : null;
        } catch (err) {
          const st = String(err.message) === 'TIMEOUT' ? 'TIMEOUT' : 'ERRO';
          const msg = st === 'TIMEOUT' ? 'Não foi possível checar: a consulta demorou demais.' : 'Não foi possível checar: a consulta falhou.';
          e.w = { status: st, net: { buy: { state: 'y', msg }, sell: { state: 'y', msg } } };
          e.cost = null;
        }
        e.t = Date.now();
        e.busy = false;
      });
    }
    if (!e.w) { row.withdraw = { status: 'PEND' }; row.netFinal = row.netAvg != null ? row.netAvg : null; continue; }
    if (e.w.status === 'OK' && e.cost != null) {
      const base = row.netAvg != null ? row.netAvg : row.net; // Fase 9: parte do spread médio quando há book
      const netPct = +(base - e.cost).toFixed(4);
      row.withdraw = { ...e.w, netPct, viavel: netPct > 0, checkedAt: e.t };
      row.netFinal = netPct; // spread após taxas taker E saque
    } else {
      row.withdraw = { ...e.w, checkedAt: e.t };
      row.netFinal = row.netAvg != null ? row.netAvg : null; // Fase 9
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Book (6.3) — segundo plano + cache por linha (igual à 6.3)
// ---------------------------------------------------------------------------
const depthCache = new Map(); // chave da linha -> { t, depth, busy, lastMsg }

function addDepth(rows, tradeUsd, tolPct, top = DEPTH_TOP) {
  const targets = rows.slice(0, top);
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
      depthPool(async () => {
        try {
          const d = await withTimeout(
            analyze(
              {
                base,
                buy:  { ex: buy.id,  market: mk(buy.market),  quote: bq },
                sell: { ex: sell.id, market: mk(sell.market), quote: sq },
                feePct: fees / 100, // fees vem em % (0.300 = 0,3%)
                buyFeePct: taker(buy.id, buy.market),   // Fase 9: taxa de cada ponta separada
                sellFeePct: taker(sell.id, sell.market),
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
    // Fase 9: spread e líquido pelo PREÇO MÉDIO do valor alocado (em %, como gross/net)
    const v = row.depth.status === 'OK' && row.depth.vwap;
    if (v && v.spreadPct != null) {
      row.grossAvg = +(v.spreadPct * 100).toFixed(4);
      row.netAvg = +(v.netPct * 100).toFixed(4);
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Rota
// ---------------------------------------------------------------------------
const toRow = (o) => ({
  symbol: o.base,
  buy:  { id: o.buy.exchange,  ex: NAMES[o.buy.exchange]  || o.buy.exchange,  market: o.buy.market,  price: o.buy.price,  vol: o.buy.vol,  quote: o.buy.quote },
  sell: { id: o.sell.exchange, ex: NAMES[o.sell.exchange] || o.sell.exchange, market: o.sell.market, price: o.sell.price, vol: o.sell.vol, quote: o.sell.quote },
  gross: o.grossPct, fees: o.feesPct, net: o.netPct,
  liquidity: o.liquidity, type: o.type, venues: o.venues, alerts: o.alerts,
});

function commonParams(q) {
  return {
    tradeUsd: Number(q.ticket) > 0 ? Math.min(Number(q.ticket), 10000000) : TRADE_USD_DEFAULT, // Fase 9: valor alocado
    tolPct: Number(q.tol) > 0 ? Math.min(Number(q.tol), 5) : TOL_DEFAULT_PCT,
    mercado: ['spot', 'futures', 'mixed'].includes(q.mercado) ? q.mercado : 'all',
    corretora: String(q.corretora || ''),
    // spread bruto mínimo (%) — ?gmin=5 mostra só pares com spread bruto >= 5%
    minGrossPct: q.gmin !== undefined && q.gmin !== '' && isFinite(Number(q.gmin)) ? Number(q.gmin) : -999,
  };
}

// estado por corretora: ok (todos os mercados), warn (parcial), erro (nenhum)
function exchangeStates(status) {
  const byEx = {};
  for (const s of status || []) (byEx[s.id] = byEx[s.id] || []).push(s.ok);
  return Object.entries(byEx).map(([id, arr]) => ({
    id, name: NAMES[id] || id,
    state: arr.every(Boolean) ? 'ok' : arr.some(Boolean) ? 'warn' : 'erro',
  }));
}

router.get('/opportunities', async (req, res) => {
  const t0 = Date.now();
  try {
    const q = req.query;
    const r = await getSnap();
    const { tradeUsd, tolPct, mercado, corretora, minGrossPct } = commonParams(q);

    // O ranking é recalculado sobre TODAS as moedas a cada ciclo; os filtros só reduzem o que volta para a tela.
    const rows = findOpportunities(r.quotes, {
      minNetPct: q.min !== undefined && q.min !== '' ? Number(q.min) : -999,
      minVol: Number(q.minvol ?? 50000),
      includeNoVol: q.semvol === '1',
      mercado,
      corretora,
      minGrossPct,
      includeSuspicious: q.todos === '1',
      limit: Math.min(Number(q.limit ?? 150), 500),
    }).map(toRow);

    addDepth(rows, tradeUsd, tolPct);   // segundo plano
    addWithdraw(rows, tradeUsd);        // segundo plano (não espera mais)

    res.json({
      fase: 9, // Fase 9: a tela confere se o servidor está com o código novo
      updatedAt: r.at, fx: r.fx, tradeUsd, tolPct,
      timing: {
        quotesMs: snapMs,                                  // duração da última busca completa nas corretoras
        ageMs: r.at ? Math.max(0, Date.now() - r.at) : null, // idade da foto de cotações
        serverMs: Date.now() - t0,                         // cálculo desta resposta
        intervalMs: QUOTES_INTERVAL_MS,
        loopErr,
      },
      exchanges: exchangeStates(r.status), errors: (r.status || []).filter((s) => !s.ok),
      count: rows.length, rows,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;