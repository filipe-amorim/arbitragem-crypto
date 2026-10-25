const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

const SYMBOL = 'BTCUSDT';
const EXCHANGE = { name: 'Binance', takerFee: 0.001 }; // 0,10% (confirme na sua conta)

app.use(express.static('public'));

app.get('/api/quote', async (req, res) => {
  try {
    const r = await fetch(
      `https://api.binance.com/api/v3/ticker/bookTicker?symbol=${SYMBOL}`
    );
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();

    const bid = parseFloat(d.bidPrice);
    const ask = parseFloat(d.askPrice);

    const spreadAbs = ask - bid;
    const spreadPct = (spreadAbs / bid) * 100;

    const custoCompra = ask * (1 + EXCHANGE.takerFee);
    const receitaVenda = bid * (1 - EXCHANGE.takerFee);
    const perdaIdaVoltaPct = ((custoCompra - receitaVenda) / custoCompra) * 100;

    res.json({
      exchange: EXCHANGE.name,
      symbol: SYMBOL,
      bid, ask, spreadAbs, spreadPct,
      takerFeePct: EXCHANGE.takerFee * 100,
      custoCompra, receitaVenda, perdaIdaVoltaPct,
      ts: new Date().toISOString()
    });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`Rodando em http://localhost:${PORT}`));