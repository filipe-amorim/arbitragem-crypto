'use strict';
// fase6/opportunities.js — FASE 6.4 (+ Fase 9.1: pares com tokens diferentes bloqueados via fase6/tokens.js)
// Mudanças em relação à 6.3:
//  - buy/sell agora levam `quote` e `quality` (antes o scanner lia o.buy.quote, que vinha undefined:
//    o par aparecia como "/?" e linhas em BRL entravam na fila do book como se fossem USDT).
//  - alertas extraídos para buildAlerts() (reaproveitado na visão por moeda).
//  - nova função pairsForBase(): TODAS as combinações compra/venda de uma moeda (visão por moeda).
const FEES = require('./fees');
const { sameToken } = require('./tokens'); // Fase 9.1: ticker igual, token diferente

const takerPct = (ex, mkt) => (FEES[ex] && FEES[ex][mkt] != null ? FEES[ex][mkt] : 0.1);
const SKIP_BASES = new Set(['USDT', 'USDC', 'USD', 'BRL']); // referências de câmbio, não são ativos de arbitragem
const validQuote = (q) => q && Number(q.ask) > 0 && Number(q.bid) > 0;

function buildAlerts(buy, sell, suspicious) {
  const alerts = [];
  if (sell.market === 'spot') alerts.push('venda no spot: só depois de receber a moeda comprada no spot (transferência) ou com estoque já na corretora');
  if (buy.market === 'spot' && sell.market === 'spot' && buy.exchange !== sell.exchange) alerts.push('exige transferência (taxa de rede + tempo)');
  if (buy.market === 'futures' || sell.market === 'futures') alerts.push('futuros: considerar funding e margem');
  if (buy.quality === 'last' || sell.quality === 'last') alerts.push('preço last (sem bid/ask)');
  if (buy.quote === 'USDC' || sell.quote === 'USDC') alerts.push('cotado em USDC');
  if (String(buy.quote).includes('BRL') || String(sell.quote).includes('BRL')) alerts.push('BRL convertido por USDT/BRL — custo de câmbio não incluso');
  if (buy.vol == null || sell.vol == null) alerts.push('volume 24h indisponível');
  if (suspicious) alerts.push('spread suspeito: conferir se é o mesmo token');
  return alerts;
}

// Formato de saída comum às duas visões (ranking e moeda)
function toOpp(base, buy, sell, gross, fees, venuesCount, maxGrossPct) {
  const net = gross - fees;
  return {
    base,
    buy:  { exchange: buy.exchange,  market: buy.market,  price: buy.ask,  vol: buy.vol,  quote: buy.quote,  quality: buy.quality },
    sell: { exchange: sell.exchange, market: sell.market, price: sell.bid, vol: sell.vol, quote: sell.quote, quality: sell.quality },
    grossPct: +gross.toFixed(4),
    feesPct: +fees.toFixed(4),
    netPct: +net.toFixed(4),
    liquidity: buy.vol != null && sell.vol != null ? Math.min(buy.vol, sell.vol) : null,
    type: buy.market + '->' + sell.market,
    venues: venuesCount,
    alerts: buildAlerts(buy, sell, gross > maxGrossPct),
  };
}

/**
 * Ranking geral: para cada ativo, o melhor par (comprar na menor ASK, vender na maior BID), taxa taker nas duas pontas.
 *
 * opts:
 *  minNetPct         lucro líquido mínimo em % (default -999 = tudo)
 *  maxGrossPct       acima disso = suspeito (ticker igual/token diferente/mercado travado). Default 30
 *  includeSuspicious true = não descarta os suspeitos
 *  minVol            volume 24h mínimo (USDT) exigido nas DUAS pontas. Default 0
 *  includeNoVol      true = aceita venues sem dado de volume. Default true
 *  mercado           'all' | 'spot' (spot x spot) | 'futures' (fut x fut) | 'mixed' (spot x fut)
 *  corretora         id da corretora que precisa estar em uma das pontas (ex.: 'bybit')
 *  limit             máximo de linhas. Default 100
 *  minGrossPct       spread bruto mínimo em % (6.4). Default -999 = sem filtro
 */
function findOpportunities(quotes, opts = {}) {
  const {
    minNetPct = -999, maxGrossPct = 30, includeSuspicious = false,
    minVol = 0, includeNoVol = true, mercado = 'all', corretora = '', limit = 100, minGrossPct = -999,
  } = opts;

  const byBase = new Map();
  for (const q of quotes) {
    if (SKIP_BASES.has(q.base)) continue;
    if (q.vol == null ? !includeNoVol : q.vol < minVol) continue;
    if (!byBase.has(q.base)) byBase.set(q.base, []);
    byBase.get(q.base).push(q);
  }

  const out = [];
  for (const [base, venues] of byBase) {
    if (venues.length < 2) continue;
    let best = null;
    for (const buy of venues) {
      for (const sell of venues) {
        if (buy.exchange === sell.exchange && buy.market === sell.market) continue;
        if (!sameToken(base, buy.exchange, sell.exchange)) continue; // Fase 9.1
        if (buy.market !== 'spot' && sell.market === 'spot') continue; // Fase 9.3: comprar futuro não entrega moeda → não dá para vender no spot
        const type = buy.market === sell.market ? buy.market : 'mixed';
        if (mercado !== 'all' && type !== mercado) continue;
        if (corretora && buy.exchange !== corretora && sell.exchange !== corretora) continue;
        const gross = ((sell.bid - buy.ask) / buy.ask) * 100;
        if (gross > maxGrossPct && !includeSuspicious) continue;
        if (gross < minGrossPct) continue;
        const fees = takerPct(buy.exchange, buy.market) + takerPct(sell.exchange, sell.market);
        const net = gross - fees;
        if (!best || net > best.net) best = { buy, sell, gross, fees, net };
      }
    }
    if (!best || best.net < minNetPct) continue;
    out.push(toOpp(base, best.buy, best.sell, best.gross, best.fees, venues.length, maxGrossPct));
  }
  out.sort((a, b) => b.netPct - a.netPct);
  return out.slice(0, limit);
}

/**
 * Visão por moeda (6.4): TODAS as combinações compra/venda de um ativo, ordenadas por lucro líquido.
 * Não aplica lucro mínimo nem liquidez mínima (o objetivo é ver a moeda inteira).
 * Spreads suspeitos NÃO são descartados: entram com alerta.
 *
 * opts: mercado, corretora, minGrossPct (mesmo significado de findOpportunities), maxGrossPct (default 30), limit (default 300)
 * retorna { venues: [cotações da moeda], pairs: [oportunidades] }
 */
function pairsForBase(quotes, base, opts = {}) {
  const { mercado = 'all', corretora = '', maxGrossPct = 30, limit = 300, minGrossPct = -999 } = opts;
  const B = String(base || '').toUpperCase();
  const venues = quotes.filter((q) => q.base === B && validQuote(q));
  const pairs = [];
  for (const buy of venues) {
    for (const sell of venues) {
      if (buy.exchange === sell.exchange && buy.market === sell.market) continue;
      if (!sameToken(B, buy.exchange, sell.exchange)) continue; // Fase 9.1
      if (buy.market !== 'spot' && sell.market === 'spot') continue; // Fase 9.3: Futuros → Spot bloqueado
      const type = buy.market === sell.market ? buy.market : 'mixed';
      if (mercado !== 'all' && type !== mercado) continue;
      if (corretora && buy.exchange !== corretora && sell.exchange !== corretora) continue;
      const gross = ((sell.bid - buy.ask) / buy.ask) * 100;
      if (gross < minGrossPct) continue;
      const fees = takerPct(buy.exchange, buy.market) + takerPct(sell.exchange, sell.market);
      pairs.push(toOpp(B, buy, sell, gross, fees, venues.length, maxGrossPct));
    }
  }
  pairs.sort((a, b) => b.netPct - a.netPct);
  return { venues, pairs: pairs.slice(0, limit) };
}

// Lista de moedas negociáveis (2+ corretoras/mercados) para o dropdown
function listBases(quotes) {
  const m = new Map();
  for (const q of quotes) {
    if (SKIP_BASES.has(q.base) || !validQuote(q)) continue;
    const e = m.get(q.base) || { symbol: q.base, venues: 0, spot: 0, futures: 0 };
    e.venues++;
    if (q.market === 'spot') e.spot++; else e.futures++;
    m.set(q.base, e);
  }
  return [...m.values()].filter((e) => e.venues >= 2).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

module.exports = { findOpportunities, pairsForBase, listBases, buildAlerts, takerPct };