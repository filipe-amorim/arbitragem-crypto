// fase8/keys.js
// ---------------------------------------------------------------
// Lê as chaves API do arquivo .env (NUNCA vai para o GitHub).
// Cada corretora usa o padrão:
//   <PREFIXO>_API_KEY, <PREFIXO>_SECRET e, quando exigido, <PREFIXO>_PASSPHRASE
// Corretora sem chave preenchida = ignorada (o painel mostra bolinha amarela).
// ---------------------------------------------------------------
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

// nome usado no projeto -> id no ccxt + prefixo no .env
// Se no seu scanner.js os nomes forem diferentes (ex.: 'gateio'), ajuste a chave do objeto.
const EXCHANGES = {
  binance:        { ccxtId: 'binance',  prefix: 'BINANCE' },
  bybit:          { ccxtId: 'bybit',    prefix: 'BYBIT' },
  okx:            { ccxtId: 'okx',      prefix: 'OKX',      needsPassphrase: true },
  mexc:           { ccxtId: 'mexc',     prefix: 'MEXC' },
  htx:            { ccxtId: 'htx',      prefix: 'HTX' },
  whitebit:       { ccxtId: 'whitebit', prefix: 'WHITEBIT' },
  gate:           { ccxtId: 'gate',     prefix: 'GATE' },
  kucoin:         { ccxtId: 'kucoin',   prefix: 'KUCOIN',   needsPassphrase: true },
  bingx:          { ccxtId: 'bingx',    prefix: 'BINGX' },
  bitget:         { ccxtId: 'bitget',   prefix: 'BITGET',   needsPassphrase: true },
  xt:             { ccxtId: 'xt',       prefix: 'XT' },
  mercadobitcoin: { ccxtId: 'mercado',  prefix: 'MB' },
  foxbit:         { ccxtId: 'foxbit',   prefix: 'FOXBIT' },
  coinbase:       { ccxtId: 'coinbase', prefix: 'COINBASE', pemSecret: true },
  // brasilbitcoin: sem suporte no ccxt -> segue só com dados públicos
  // hyperliquid:   DEX, não usa chave API -> segue só com dados públicos
};

function clean(v) {
  return (v || '').trim();
}

function credsFor(name) {
  const cfg = EXCHANGES[name];
  if (!cfg) return null;
  const apiKey = clean(process.env[`${cfg.prefix}_API_KEY`]);
  let secret = clean(process.env[`${cfg.prefix}_SECRET`]);
  const password = clean(process.env[`${cfg.prefix}_PASSPHRASE`]);

  if (!apiKey || !secret) return null;
  if (cfg.needsPassphrase && !password) return null;
  if (cfg.pemSecret) secret = secret.replace(/\\n/g, '\n'); // chave PEM da Coinbase em 1 linha no .env

  return { name, ccxtId: cfg.ccxtId, apiKey, secret, password: password || undefined };
}

// Lista só as corretoras com chave preenchida
function listConfigured() {
  return Object.keys(EXCHANGES).map(credsFor).filter(Boolean);
}

// Lista todas, com status de configuração (para o diagnóstico)
function listAll() {
  return Object.keys(EXCHANGES).map((name) => ({
    name,
    configured: !!credsFor(name),
    needsPassphrase: !!EXCHANGES[name].needsPassphrase,
  }));
}

module.exports = { EXCHANGES, credsFor, listConfigured, listAll };
