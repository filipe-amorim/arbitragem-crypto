// fase6/depth.js — Fase 6.3: profundidade do book (Node 18+, usa fetch nativo)
// Tudo normalizado para níveis [preço, quantidade_em_MOEDA]; bids em ordem decrescente, asks crescente.

const TTL_MS = 5000;
const cache = new Map();

async function getJSON(url, opts = {}) {
  const host = new URL(url).host;
  let r;
  try {
    r = await fetch(url, { ...opts, signal: AbortSignal.timeout(6000) });
  } catch (e) {
    // "fetch failed" esconde a causa real (DNS, timeout, bloqueio, certificado...)
    const c = e.cause && (e.cause.code || e.cause.message);
    throw new Error(`${host}: ${e.name === 'TimeoutError' ? 'timeout 6s' : (c || e.message)}`);
  }
  const txt = await r.text();
  if (!r.ok) throw new Error(`${host}: HTTP ${r.status} ${txt.slice(0, 80).replace(/\s+/g, ' ')}`);
  try { return JSON.parse(txt); }
  catch { throw new Error(`${host}: resposta não-JSON (${txt.slice(0, 60).replace(/\s+/g, ' ')})`); }
}

// converte linhas do formato da corretora em [p, q] numéricos (mult = tamanho do contrato, se futuros)
const lv = (rows, mult = 1, pick = (x) => [x[0], x[1]]) =>
  rows.map((x) => { const [p, q] = pick(x); return [Number(p), Number(q) * mult]; })
      .filter(([p, q]) => p > 0 && q > 0);
const book = (bids, asks, mult, pick) => ({
  bids: lv(bids, mult, pick).sort((a, b) => b[0] - a[0]),
  asks: lv(asks, mult, pick).sort((a, b) => a[0] - b[0]),
});
const obj = (x) => [x.p ?? x.px, x.s ?? x.sz ?? x.q];

const multCache = new Map();
async function mult(key, fn) {
  if (!multCache.has(key)) multCache.set(key, await fn());
  return multCache.get(key);
}

// market: 's' (spot) ou 'f' (futuros USDT linear)
const ADAPTERS = {
  binance: async (b, q, m) => {
    const u = m === 'f'
      ? `https://fapi.binance.com/fapi/v1/depth?symbol=${b}${q}&limit=100`
      : `https://api.binance.com/api/v3/depth?symbol=${b}${q}&limit=100`;
    const d = await getJSON(u); return book(d.bids, d.asks);
  },
  bybit: async (b, q, m) => {
    const d = (await getJSON(`https://api.bybit.com/v5/market/orderbook?category=${m === 'f' ? 'linear' : 'spot'}&symbol=${b}${q}&limit=50`)).result;
    return book(d.b, d.a);
  },
  okx: async (b, q, m) => {
    const id = m === 'f' ? `${b}-${q}-SWAP` : `${b}-${q}`;
    const d = (await getJSON(`https://www.okx.com/api/v5/market/books?instId=${id}&sz=50`)).data[0];
    const k = m === 'f'
      ? await mult('okx' + id, async () => Number((await getJSON(`https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=${id}`)).data[0].ctVal))
      : 1;
    return book(d.bids, d.asks, k);
  },
  mexc: async (b, q, m) => {
    if (m === 'f') {
      const d = (await getJSON(`https://contract.mexc.com/api/v1/contract/depth/${b}_${q}?limit=50`)).data;
      const k = await mult('mexc' + b + q, async () => Number((await getJSON(`https://contract.mexc.com/api/v1/contract/detail?symbol=${b}_${q}`)).data.contractSize));
      return book(d.bids, d.asks, k);
    }
    const d = await getJSON(`https://api.mexc.com/api/v3/depth?symbol=${b}${q}&limit=100`);
    return book(d.bids, d.asks);
  },
  htx: async (b, q, m) => {
    if (m === 'f') {
      const d = (await getJSON(`https://api.hbdm.com/linear-swap-ex/market/depth?contract_code=${b}-${q}&type=step0`)).tick;
      const k = await mult('htx' + b + q, async () => Number((await getJSON(`https://api.hbdm.com/linear-swap-api/v1/swap_contract_info?contract_code=${b}-${q}`)).data[0].contract_size));
      return book(d.bids, d.asks, k);
    }
    const d = (await getJSON(`https://api.huobi.pro/market/depth?symbol=${b.toLowerCase()}${q.toLowerCase()}&type=step0&depth=20`)).tick;
    return book(d.bids, d.asks);
  },
  whitebit: async (b, q) => {
    const d = await getJSON(`https://whitebit.com/api/v4/public/orderbook/${b}_${q}?limit=100`);
    return book(d.bids, d.asks);
  },
  gate: async (b, q, m) => {
    if (m === 'f') {
      const d = await getJSON(`https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=${b}_${q}&limit=50`);
      const k = await mult('gate' + b + q, async () => Number((await getJSON(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${b}_${q}`)).quanto_multiplier));
      return book(d.bids, d.asks, k, obj);
    }
    const d = await getJSON(`https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${b}_${q}&limit=50`);
    return book(d.bids, d.asks);
  },
  kucoin: async (b, q, m) => {
    if (m === 'f') throw new Error('kucoin futuros: sem adapter ainda');
    const d = (await getJSON(`https://api.kucoin.com/api/v1/market/orderbook/level2_100?symbol=${b}-${q}`)).data;
    return book(d.bids, d.asks);
  },
  bingx: async (b, q, m) => {
    const u = m === 'f'
      ? `https://open-api.bingx.com/openApi/swap/v2/quote/depth?symbol=${b}-${q}&limit=50`
      : `https://open-api.bingx.com/openApi/spot/v1/market/depth?symbol=${b}-${q}&limit=50`;
    const d = (await getJSON(u)).data; return book(d.bids, d.asks);
  },
  bitget: async (b, q, m) => {
    const u = m === 'f'
      ? `https://api.bitget.com/api/v2/mix/market/merge-depth?productType=USDT-FUTURES&symbol=${b}${q}&limit=50`
      : `https://api.bitget.com/api/v2/spot/market/orderbook?symbol=${b}${q}&type=step0&limit=50`;
    const d = (await getJSON(u)).data; return book(d.bids, d.asks);
  },
  xt: async (b, q, m) => {
    if (m === 'f') throw new Error('xt futuros: sem adapter ainda');
    const d = (await getJSON(`https://sapi.xt.com/v4/public/depth?symbol=${b.toLowerCase()}_${q.toLowerCase()}&limit=50`)).result;
    return book(d.bids, d.asks);
  },
  hyperliquid: async (b) => {
    const d = await getJSON('https://api.hyperliquid.xyz/info', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'l2Book', coin: b }),
    });
    return book(d.levels[0], d.levels[1], 1, obj);
  },
};

async function getBook(ex, m, b, q) {
  const key = `${ex}|${m}|${b}|${q}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL_MS) return hit.v;
  const fn = ADAPTERS[ex.toLowerCase().replace(/[.\s]/g, '').replace('xtcom', 'xt').replace('gateio', 'gate')];
  if (!fn) throw new Error(`sem adapter: ${ex}`);
  let v;
  try {
    v = await fn(b, q, m);
  } catch (e) {
    if (e instanceof TypeError) throw new Error(`${ex}(${m}) ${b}/${q}: formato inesperado (par não existe neste mercado?)`);
    throw e;
  }
  if (!v.bids.length || !v.asks.length) throw new Error(`${ex}(${m}) ${b}/${q}: book vazio`);
  cache.set(key, { t: Date.now(), v });
  return v;
}

// ---------- matemática ----------

// USDT disponível até desvio máximo `tol` (ex.: 0.005 = 0,5%) a partir do melhor preço
function capacity(levels, tol, side) {
  if (!levels.length) return { usdt: 0, qty: 0, limitPrice: null };
  const best = levels[0][0];
  const sign = side === 'bid' ? -1 : 1; // bids caem, asks sobem
  const limit = best * (1 + sign * tol);
  let usdt = 0, qty = 0;
  for (const [p, q] of levels) {
    if (sign === 1 ? p > limit : p < limit) break;
    usdt += p * q; qty += q;
  }
  return { usdt, qty, limitPrice: limit };
}

// preço médio real (VWAP) para executar `ticket` USDT
function fill(levels, ticket) {
  let left = ticket, qty = 0, spent = 0;
  for (const [p, q] of levels) {
    const take = Math.min(left, p * q);
    spent += take; qty += take / p; left -= take;
    if (left <= 1e-9) break;
  }
  return { filled: spent, avg: qty ? spent / qty : null, complete: left <= 1e-9 };
}

// ticket máximo em que o arbitrador ainda lucra: anda nos dois books ao mesmo tempo
function arbDepth(asks, bids, feePct, minNetPct = 0) {
  let i = 0, j = 0, aRem = asks[0]?.[1] ?? 0, bRem = bids[0]?.[1] ?? 0;
  let buy = 0, sell = 0, qty = 0;
  while (i < asks.length && j < bids.length) {
    const [ap] = asks[i], [bp] = bids[j];
    if ((bp - ap) / ap - feePct < minNetPct) break;
    const q = Math.min(aRem, bRem);
    buy += q * ap; sell += q * bp; qty += q;
    aRem -= q; bRem -= q;
    if (aRem <= 1e-12) { i++; aRem = asks[i]?.[1] ?? 0; }
    if (bRem <= 1e-12) { j++; bRem = bids[j]?.[1] ?? 0; }
  }
  return {
    maxUsdt: buy,
    avgBuy: qty ? buy / qty : null,
    avgSell: qty ? sell / qty : null,
    netPct: buy ? (sell - buy) / buy - feePct : null,
    profitUsdt: buy ? sell - buy - buy * feePct : 0,
  };
}

/**
 * opp = { base, quote?, buy:{ex, market, quote?}, sell:{ex, market, quote?}, feePct }  (feePct em decimal, ex.: 0.003)
 * opts = { ticket: 1000, tol: 0.005, minNetPct: 0 }
 */
async function analyze(opp, opts = {}) {
  const { ticket = 1000, tol = 0.005, minNetPct = 0 } = opts;
  const [bb, sb] = await Promise.all([
    getBook(opp.buy.ex, opp.buy.market, opp.base, opp.buy.quote || opp.quote || 'USDT'),
    getBook(opp.sell.ex, opp.sell.market, opp.base, opp.sell.quote || opp.quote || 'USDT'),
  ]);
  const buySide = {
    topPrice: bb.asks[0]?.[0], topQty: bb.asks[0]?.[1], topUsdt: bb.asks[0] ? bb.asks[0][0] * bb.asks[0][1] : 0,
    ...capacity(bb.asks, tol, 'ask'), ...fill(bb.asks, ticket),
  };
  const sellSide = {
    topPrice: sb.bids[0]?.[0], topQty: sb.bids[0]?.[1], topUsdt: sb.bids[0] ? sb.bids[0][0] * sb.bids[0][1] : 0,
    ...capacity(sb.bids, tol, 'bid'), ...fill(sb.bids, ticket),
  };
  const arb = arbDepth(bb.asks, sb.bids, opp.feePct, minNetPct);
  return {
    buy: buySide, sell: sellSide, arb,
    maxExecUsdt: Math.min(buySide.usdt, sellSide.usdt), // teto por liquidez nas duas pontas dentro da tolerância
    realSpreadPct: buySide.avg && sellSide.avg ? (sellSide.avg - buySide.avg) / buySide.avg : null, // para o ticket
  };
}

module.exports = { analyze, getBook, capacity, fill, arbDepth };