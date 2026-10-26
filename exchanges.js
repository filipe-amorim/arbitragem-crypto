const TIMEOUT_MS = 5000;

async function getJson(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'arbitragem/1.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.json();
}

async function binance() {
  const d = await getJson('https://api.binance.com/api/v3/ticker/bookTicker?symbol=BTCUSDT');
  return { name: 'Binance', pair: 'BTCUSDT', bid: +d.bidPrice, ask: +d.askPrice, ts: Date.now() };
}

async function coinbase() {
  const d = await getJson('https://api.exchange.coinbase.com/products/BTC-USD/ticker');
  return { name: 'Coinbase', pair: 'BTC-USD', bid: +d.bid, ask: +d.ask, ts: Date.now() };
}

module.exports = { binance, coinbase };