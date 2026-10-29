// fase8/router.js
// Rotas da camada privada. Montar em server.js:  app.use('/api/private', require('./fase8/router'))
const express = require('express');
const priv = require('./private');

const router = express.Router();

// Diagnóstico: quais corretoras estão com chave OK (nunca devolve chaves)
router.get('/health', async (_req, res) => {
  await priv.ensureFresh();
  res.json(priv.health());
});

// Status de rota: /api/private/route?buy=binance&sell=okx&coin=USDT
router.get('/route', async (req, res) => {
  const { buy, sell, coin } = req.query;
  if (!buy || !sell || !coin) return res.status(400).json({ error: 'informe buy, sell e coin' });
  await priv.ensureFresh();
  res.json(priv.routeStatus(buy, sell, String(coin).toUpperCase()));
});

module.exports = router;
