'use strict';
/**
 * FASE 6 — Adaptadores de corretoras (somente dados PÚBLICOS, sem chave de API).
 * Requer Node >= 18 (fetch nativo).
 *
 * Cada adaptador devolve linhas normalizadas:
 *   { exchange, market:'spot'|'futures', base, quote, bid, ask, quality:'book'|'last' }
 * quality 'last' = a corretora não deu bid/ask nesse endpoint; usamos último preço (menos preciso).
 */

const TIMEOUT_MS = 8000;

// Moedas consultadas nas corretoras BR (endpoints por moeda). Edite à vontade.
const BR_COINS = ['BTC', 'ETH', 'USDT', 'SOL', 'XRP', 'LTC', 'DOGE', 'ADA', 'LINK', 'AVAX'];

async function getJSON(url, opts = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      ...opts,
      signal: ctl.signal,
      headers: { 'User-Agent': 'arbitragem-local/1.0', Accept: 'application/json', ...(opts.headers || {}) },
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

// Normaliza nomes: XBT->BTC, 1000PEPE->PEPE (preço dividido por 1000), kPEPE (Hyperliquid) idem.
const K_SET = new Set(['PEPE', 'SHIB', 'BONK', 'FLOKI', 'LUNC', 'NEIRO', 'DOGS']);
function normBase(raw) {
  raw = String(raw);
  let f = 1;
  const k = /^k([A-Z]+)$/.exec(raw);
  if (k && K_SET.has(k[1])) return { base: k[1], f: 1000 };
  let base = raw.toUpperCase();
  if (base === 'XBT') base = 'BTC';
  const m = /^(1000000|10000|1000)([A-Z0-9]+)$/.exec(base);
  if (m) { f = Number(m[1]); base = m[2]; }
  return { base, f };
}

// "BTC-USDT" / "BTC_USDT" / "BTCUSDT" -> ['BTC','USDT']
function splitQuote(sym, quotes = ['USDT']) {
  const s = String(sym).replace(/[-_/]/g, '').toUpperCase();
  for (const q of quotes) if (s.endsWith(q) && s.length > q.length) return [s.slice(0, -q.length), q];
  return null;
}

function row(exchange, market, rawBase, quote, bid, ask, last, vol) {
  const { base, f } = normBase(rawBase);
  bid = num(bid); ask = num(ask); last = num(last);
  let quality = 'book';
  if (!bid || !ask) {
    if (!last) return null;
    bid = bid || last; ask = ask || last; quality = 'last';
  }
  if (quality === 'book' && bid > ask * 1.0001) return null; // book cruzado = dado ruim
  return { exchange, market, base, quote, bid: bid / f, ask: ask / f, quality, vol: num(vol) };
}

// Para endpoints BR onde "buy/sell" é ambíguo: menor = bid, maior = ask.
function brRow(exchange, base, buy, sell, last, vol) {
  const a = num(buy), b = num(sell);
  const volQ = num(vol) && num(last) ? num(vol) * num(last) : null;
  if (a && b) return row(exchange, 'spot', base, 'BRL', Math.min(a, b), Math.max(a, b), last, volQ);
  return row(exchange, 'spot', base, 'BRL', null, null, last || a || b, volQ);
}

const A = {};

/* ---------------- Binance / MEXC spot (mesmo formato bookTicker) ---------------- */
const bookTickerList = (ex, mkt, url, volUrl) => async () => {
  const [d, v] = await Promise.all([getJSON(url), volUrl ? getJSON(volUrl).catch(() => []) : []]);
  const vol = {};
  for (const t of v) vol[t.symbol] = t.quoteVolume;
  const out = [];
  for (const t of d) {
    const s = splitQuote(t.symbol); if (!s) continue;
    const r = row(ex, mkt, s[0], s[1], t.bidPrice, t.askPrice, null, vol[t.symbol]); if (r) out.push(r);
  }
  return out;
};

A.binance = {
  spot: bookTickerList('binance', 'spot', 'https://api.binance.com/api/v3/ticker/bookTicker', 'https://api.binance.com/api/v3/ticker/24hr'),
  futures: bookTickerList('binance', 'futures', 'https://fapi.binance.com/fapi/v1/ticker/bookTicker', 'https://fapi.binance.com/fapi/v1/ticker/24hr'),
};

/* ---------------- Bybit ---------------- */
const bybit = (mkt, cat) => async () => {
  const d = await getJSON('https://api.bybit.com/v5/market/tickers?category=' + cat);
  const out = [];
  for (const t of d.result.list) {
    const s = splitQuote(t.symbol); if (!s || t.symbol.includes('-')) continue;
    const r = row('bybit', mkt, s[0], s[1], t.bid1Price, t.ask1Price, t.lastPrice, t.turnover24h); if (r) out.push(r);
  }
  return out;
};
A.bybit = { spot: bybit('spot', 'spot'), futures: bybit('futures', 'linear') };

/* ---------------- OKX ---------------- */
const okx = (mkt, type) => async () => {
  const d = await getJSON('https://www.okx.com/api/v5/market/tickers?instType=' + type);
  const out = [];
  for (const t of d.data) {
    const p = t.instId.split('-');
    if (p[1] !== 'USDT') continue;
    if (type === 'SWAP' && p[2] !== 'SWAP') continue;
    const r = row('okx', mkt, p[0], 'USDT', t.bidPx, t.askPx, t.last, type === 'SWAP' ? Number(t.volCcy24h) * Number(t.last) : t.volCcy24h); if (r) out.push(r);
  }
  return out;
};
A.okx = { spot: okx('spot', 'SPOT'), futures: okx('futures', 'SWAP') };

/* ---------------- MEXC ---------------- */
A.mexc = {
  spot: bookTickerList('mexc', 'spot', 'https://api.mexc.com/api/v3/ticker/bookTicker', 'https://api.mexc.com/api/v3/ticker/24hr'),
  futures: async () => {
    const d = await getJSON('https://contract.mexc.com/api/v1/contract/ticker');
    const out = [];
    for (const t of d.data) {
      if (!/_USDT$/.test(t.symbol)) continue;
      const r = row('mexc', 'futures', t.symbol.split('_')[0], 'USDT', t.bid1, t.ask1, t.lastPrice, t.amount24); if (r) out.push(r);
    }
    return out;
  },
};

/* ---------------- HTX ---------------- */
A.htx = {
  spot: async () => {
    const d = await getJSON('https://api.huobi.pro/market/tickers');
    const out = [];
    for (const t of d.data) {
      const s = splitQuote(t.symbol); if (!s) continue;
      const r = row('htx', 'spot', s[0], s[1], t.bid, t.ask, t.close, t.vol); if (r) out.push(r);
    }
    return out;
  },
  futures: async () => {
    const d = await getJSON('https://api.hbdm.com/linear-swap-ex/market/detail/batch_merged');
    const out = [];
    for (const t of d.ticks) {
      const p = String(t.contract_code || '').split('-');
      if (p[1] !== 'USDT') continue;
      const r = row('htx', 'futures', p[0], 'USDT', t.bid && t.bid[0], t.ask && t.ask[0], t.close, t.trade_turnover); if (r) out.push(r);
    }
    return out;
  },
};

/* ---------------- WhiteBIT (confiança média nos campos bid/ask) ---------------- */
A.whitebit = {
  spot: async () => {
    const out = [];
    try { // v2 traz bid/ask
      const d = await getJSON('https://whitebit.com/api/v2/public/ticker');
      for (const t of d.result) {
        const s = splitQuote(t.market); if (!s) continue;
        const r = row('whitebit', 'spot', s[0], s[1], t.bid, t.ask, t.last, t.deal); if (r) out.push(r);
      }
      if (out.length) return out;
    } catch (_) { /* cai para v4 */ }
    const d = await getJSON('https://whitebit.com/api/v4/public/ticker');
    for (const [m, t] of Object.entries(d)) {
      const s = splitQuote(m); if (!s) continue;
      const r = row('whitebit', 'spot', s[0], s[1], null, null, t.last_price, t.quote_volume); if (r) out.push(r);
    }
    return out;
  },
  futures: async () => {
    const d = await getJSON('https://whitebit.com/api/v4/public/futures');
    const out = [];
    for (const t of d.result) {
      if (t.money_currency !== 'USDT') continue;
      const r = row('whitebit', 'futures', t.stock_currency, 'USDT', t.bid, t.ask, t.last_price, t.quote_volume); if (r) out.push(r);
    }
    return out;
  },
};

/* ---------------- Gate.io ---------------- */
A.gate = {
  spot: async () => {
    const d = await getJSON('https://api.gateio.ws/api/v4/spot/tickers');
    const out = [];
    for (const t of d) {
      const p = t.currency_pair.split('_'); if (p[1] !== 'USDT') continue;
      const r = row('gate', 'spot', p[0], 'USDT', t.highest_bid, t.lowest_ask, t.last, t.quote_volume); if (r) out.push(r);
    }
    return out;
  },
  futures: async () => {
    const d = await getJSON('https://api.gateio.ws/api/v4/futures/usdt/tickers');
    const out = [];
    for (const t of d) {
      const p = t.contract.split('_'); if (p[1] !== 'USDT') continue;
      const r = row('gate', 'futures', p[0], 'USDT', t.highest_bid, t.lowest_ask, t.last, t.volume_24h_quote); if (r) out.push(r);
    }
    return out;
  },
};

/* ---------------- KuCoin ---------------- */
A.kucoin = {
  spot: async () => {
    const d = await getJSON('https://api.kucoin.com/api/v1/market/allTickers');
    const out = [];
    for (const t of d.data.ticker) {
      const p = t.symbol.split('-'); if (p[1] !== 'USDT') continue;
      const r = row('kucoin', 'spot', p[0], 'USDT', t.buy, t.sell, t.last, t.volValue); if (r) out.push(r);
    }
    return out;
  },
  futures: async () => {
    const d = await getJSON('https://api-futures.kucoin.com/api/v1/allTickers');
    const out = [];
    for (const t of d.data) {
      if (!/USDTM$/.test(t.symbol)) continue;
      const r = row('kucoin', 'futures', t.symbol.slice(0, -5), 'USDT', t.bestBidPrice, t.bestAskPrice, t.price); if (r) out.push(r);
    }
    return out;
  },
};

/* ---------------- BingX (confiança média) ---------------- */
A.bingx = {
  spot: async () => {
    const d = await getJSON('https://open-api.bingx.com/openApi/spot/v1/ticker/24hr?timestamp=' + Date.now());
    const out = [];
    for (const t of d.data) {
      const p = t.symbol.split('-'); if (p[1] !== 'USDT') continue;
      const r = row('bingx', 'spot', p[0], 'USDT', t.bidPrice, t.askPrice, t.lastPrice, t.quoteVolume); if (r) out.push(r);
    }
    return out;
  },
  futures: async () => {
    const d = await getJSON('https://open-api.bingx.com/openApi/swap/v2/quote/ticker');
    const out = [];
    for (const t of d.data) {
      const p = t.symbol.split('-'); if (p[1] !== 'USDT') continue;
      const r = row('bingx', 'futures', p[0], 'USDT', t.bidPrice, t.askPrice, t.lastPrice, t.quoteVolume); if (r) out.push(r);
    }
    return out;
  },
};

/* ---------------- Bitget ---------------- */
const bitget = (mkt, url) => async () => {
  const d = await getJSON(url);
  const out = [];
  for (const t of d.data) {
    const s = splitQuote(t.symbol); if (!s) continue;
    const r = row('bitget', mkt, s[0], s[1], t.bidPr, t.askPr, t.lastPr, t.usdtVolume || t.quoteVolume); if (r) out.push(r);
  }
  return out;
};
A.bitget = {
  spot: bitget('spot', 'https://api.bitget.com/api/v2/spot/market/tickers'),
  futures: bitget('futures', 'https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES'),
};

/* ---------------- XT.com (confiança média no futuro) ---------------- */
A.xt = {
  spot: async () => {
    const d = await getJSON('https://sapi.xt.com/v4/public/ticker/book');
    const out = [];
    for (const t of d.result) {
      const p = t.s.split('_'); if (p[1] !== 'usdt') continue;
      const r = row('xt', 'spot', p[0], 'USDT', t.bp, t.ap); if (r) out.push(r);
    }
    return out;
  },
  futures: async () => {
    const d = await getJSON('https://fapi.xt.com/future/market/v1/public/q/tickers');
    const out = [];
    for (const t of d.result) {
      const p = String(t.s).split('_'); if (p[1] !== 'usdt') continue;
      const r = row('xt', 'futures', p[0], 'USDT', t.bp, t.ap, t.c); if (r) out.push(r);
    }
    return out;
  },
};

/* ---------------- Hyperliquid (DEX, perps, quote USDC) ---------------- */
A.hyperliquid = {
  futures: async () => {
    const d = await getJSON('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
    });
    const [meta, ctxs] = d;
    const out = [];
    meta.universe.forEach((u, i) => {
      if (u.isDelisted) return;
      const c = ctxs[i]; if (!c) return;
      const imp = c.impactPxs || [];
      const r = row('hyperliquid', 'futures', u.name, 'USDC', imp[0], imp[1], c.midPx || c.markPx, c.dayNtlVlm); if (r) out.push(r);
    });
    return out;
  },
};

/* ---------------- Corretoras BR (spot, BRL) ---------------- */
A.mercadobitcoin = {
  spot: async () => {
    const syms = BR_COINS.map((c) => c + '-BRL').join(',');
    const d = await getJSON('https://api.mercadobitcoin.net/api/v4/tickers?symbols=' + syms);
    const out = [];
    for (const t of d) {
      const r = brRow('mercadobitcoin', String(t.pair).split('-')[0], t.buy, t.sell, t.last, t.vol); if (r) out.push(r);
    }
    return out;
  },
};

A.brasilbitcoin = {
  spot: async () => {
    const res = await Promise.allSettled(
      BR_COINS.map(async (c) => ({ c, p: await getJSON('https://brasilbitcoin.com.br/API/prices/' + c) }))
    );
    const out = [];
    for (const x of res) {
      if (x.status !== 'fulfilled') continue;
      const { c, p } = x.value;
      const r = brRow('brasilbitcoin', c, p.buy, p.sell, p.last, p.vol); if (r) out.push(r);
    }
    if (!out.length) throw new Error('nenhuma moeda retornou');
    return out;
  },
};

A.foxbit = {
  spot: async () => {
    const d = await getJSON('https://api.foxbit.com.br/rest/v3/markets/ticker/24hr');
    const list = Array.isArray(d) ? d : d.data || [];
    const out = [];
    for (const t of list) {
      const m = String(t.market_symbol || '').toUpperCase();
      if (!m.endsWith('BRL')) continue;
      const bid = t.best && t.best.bid && t.best.bid.price;
      const ask = t.best && t.best.ask && t.best.ask.price;
      const last = t.last_trade && t.last_trade.price;
      const r = row('foxbit', 'spot', m.slice(0, -3), 'BRL', bid, ask, last, t.rolling_24h && t.rolling_24h.quote_volume); if (r) out.push(r);
    }
    return out;
  },
};

// OURBIT: sem API pública documentada confirmada -> DESATIVADO de propósito (ver README).
// Se você capturar o endpoint no DevTools (aba Network do site), me envie que eu adapto.

const NAMES = {
  binance: 'Binance', bybit: 'Bybit', okx: 'OKX', mexc: 'MEXC', htx: 'HTX', whitebit: 'WhiteBIT',
  gate: 'Gate.io', kucoin: 'KuCoin', bingx: 'BingX', bitget: 'Bitget', xt: 'XT.com',
  hyperliquid: 'Hyperliquid', mercadobitcoin: 'Mercado Bitcoin', brasilbitcoin: 'Brasil Bitcoin', foxbit: 'Foxbit',
};

/** Busca tudo em paralelo; uma corretora falhando NÃO derruba as outras. */
async function fetchAll(only) {
  const jobs = [];
  for (const [id, a] of Object.entries(A)) {
    if (only && !only.includes(id)) continue;
    for (const m of ['spot', 'futures']) if (a[m]) jobs.push({ id, m, fn: a[m] });
  }
  const t0 = Date.now();
  const settled = await Promise.allSettled(
    jobs.map(async (j) => { const s = Date.now(); const rows = await j.fn(); return { rows, ms: Date.now() - s }; })
  );
  let quotes = [];
  const status = settled.map((r, i) => {
    const j = jobs[i];
    if (r.status === 'fulfilled') { quotes = quotes.concat(r.value.rows); return { id: j.id, market: j.m, ok: true, count: r.value.rows.length, ms: r.value.ms }; }
    return { id: j.id, market: j.m, ok: false, count: 0, ms: null, error: String(r.reason && r.reason.message || r.reason) };
  });

  // Converte BRL -> USDT usando o meio do USDT/BRL do Mercado Bitcoin (ou outra BR disponível).
  const fxRow = quotes.find((q) => q.quote === 'BRL' && q.base === 'USDT' && q.exchange === 'mercadobitcoin')
             || quotes.find((q) => q.quote === 'BRL' && q.base === 'USDT');
  const fx = fxRow ? (fxRow.bid + fxRow.ask) / 2 : null;
  quotes = quotes
    .filter((q) => q.quote !== 'BRL' || fx)
    .map((q) => (q.quote === 'BRL' ? { ...q, bid: q.bid / fx, ask: q.ask / fx, vol: q.vol ? q.vol / fx : null, quote: 'USDT(BRL)', fx } : q))
    .filter((q) => !(q.base === 'USDT' && q.quote !== 'BRL')); // remove USDT/USDT
  return { quotes, status, fx, tookMs: Date.now() - t0, at: Date.now() };
}

// Cache simples para o front poder atualizar a cada poucos segundos sem estourar rate limit.
let cache = null, inflight = null;
async function getQuotesCached(ttlMs = 5000) {
  if (cache && Date.now() - cache.at < ttlMs) return cache;
  if (!inflight) inflight = fetchAll().then((r) => { cache = r; return r; }).finally(() => { inflight = null; });
  return inflight;
}

module.exports = { fetchAll, getQuotesCached, NAMES, adapters: A };