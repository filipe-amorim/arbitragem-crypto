// scanner.js — FASE 5
// Busca TODOS os pares USDT de 5 corretoras (APIs públicas, sem chave),
// calcula o melhor spread por moeda e devolve o ranking.
// Requer Node 18+ (fetch nativo).

const express = require('express');
const router = express.Router();

// ---------- CONFIG ----------
// Taxa TAKER por lado (%), sempre ordem a mercado. Ajuste conforme seu nível/VIP.
const FEES = { Binance: 0.10, KuCoin: 0.10, 'Gate.io': 0.20, MEXC: 0.05, Bitget: 0.10 };
const MIN_VOLUME_USD = 50000; // ignora pares com volume 24h menor (evita lixo/ilíquidos)
const MAX_SPREAD_PCT = 30;    // spreads acima disso quase sempre são moedas diferentes com mesmo ticker
const CACHE_MS = 4000;

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(url + ' -> ' + r.status);
  return r.json();
};

// Cada fetcher devolve: [{ base, bid, ask, vol }]  (vol = volume 24h em USDT)
const fetchers = {
  async Binance() {
    const [book, t24] = await Promise.all([
      get('https://api.binance.com/api/v3/ticker/bookTicker'),
      get('https://api.binance.com/api/v3/ticker/24hr'),
    ]);
    const vol = {}; t24.forEach((t) => (vol[t.symbol] = num(t.quoteVolume)));
    return book.filter((b) => b.symbol.endsWith('USDT')).map((b) => ({
      base: b.symbol.slice(0, -4), bid: num(b.bidPrice), ask: num(b.askPrice), vol: vol[b.symbol] || 0,
    }));
  },
  async KuCoin() {
    const d = await get('https://api.kucoin.com/api/v1/market/allTickers');
    return d.data.ticker.filter((t) => t.symbol.endsWith('-USDT')).map((t) => ({
      base: t.symbol.split('-')[0], bid: num(t.buy), ask: num(t.sell), vol: num(t.volValue),
    }));
  },
  async 'Gate.io'() {
    const d = await get('https://api.gateio.ws/api/v4/spot/tickers');
    return d.filter((t) => t.currency_pair.endsWith('_USDT')).map((t) => ({
      base: t.currency_pair.split('_')[0], bid: num(t.highest_bid), ask: num(t.lowest_ask), vol: num(t.quote_volume),
    }));
  },
  async MEXC() {
    const [book, t24] = await Promise.all([
      get('https://api.mexc.com/api/v3/ticker/bookTicker'),
      get('https://api.mexc.com/api/v3/ticker/24hr'),
    ]);
    const vol = {}; t24.forEach((t) => (vol[t.symbol] = num(t.quoteVolume)));
    return book.filter((b) => b.symbol.endsWith('USDT')).map((b) => ({
      base: b.symbol.slice(0, -4), bid: num(b.bidPrice), ask: num(b.askPrice), vol: vol[b.symbol] || 0,
    }));
  },
  async Bitget() {
    const d = await get('https://api.bitget.com/api/v2/spot/market/tickers');
    return d.data.filter((t) => t.symbol.endsWith('USDT')).map((t) => ({
      base: t.symbol.slice(0, -4), bid: num(t.bidPr), ask: num(t.askPr), vol: num(t.usdtVolume),
    }));
  },
};

let cache = { at: 0, data: null };

async function build() {
  const names = Object.keys(fetchers);
  const results = await Promise.allSettled(names.map((n) => fetchers[n]()));
  const status = {}; const bySymbol = {};

  results.forEach((r, i) => {
    const ex = names[i];
    if (r.status !== 'fulfilled') { status[ex] = 'erro'; return; }
    status[ex] = 'ok';
    r.value.forEach((t) => {
      if (!(t.bid > 0 && t.ask > 0) || t.vol < MIN_VOLUME_USD) return;
      (bySymbol[t.base] = bySymbol[t.base] || []).push({ ex, ...t });
    });
  });

  const rows = [];
  for (const [base, list] of Object.entries(bySymbol)) {
    if (list.length < 2) continue;
    // compra onde o ASK é menor; vende onde o BID é maior (corretoras diferentes)
    let best = null;
    for (const buy of list) for (const sell of list) {
      if (buy.ex === sell.ex) continue;
      const gross = (sell.bid / buy.ask - 1) * 100;
      if (!best || gross > best.gross) best = { buy, sell, gross };
    }
    if (!best || best.gross > MAX_SPREAD_PCT) continue;
    const feeBuy = FEES[best.buy.ex], feeSell = FEES[best.sell.ex];
    rows.push({
      symbol: base,
      buy: { ex: best.buy.ex, price: best.buy.ask, vol: best.buy.vol },
      sell: { ex: best.sell.ex, price: best.sell.bid, vol: best.sell.vol },
      gross: best.gross,
      fees: feeBuy + feeSell,
      net: best.gross - feeBuy - feeSell,
      liquidity: Math.min(best.buy.vol, best.sell.vol), // volume 24h do lado mais fraco
    });
  }
  rows.sort((a, b) => b.net - a.net);
  return { updatedAt: Date.now(), status, count: rows.length, rows: rows.slice(0, 100) };
}

router.get('/opportunities', async (req, res) => {
  try {
    if (!cache.data || Date.now() - cache.at > CACHE_MS) {
      cache = { at: Date.now(), data: await build() };
    }
    res.json(cache.data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;