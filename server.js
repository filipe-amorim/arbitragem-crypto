/**
 * ARBITRAGEM CRYPTO - FASE 1 + FASE 2 + LOG (FASE 2.5)
 * ---------------------------------------------------------------------------
 * Objetivo: servidor local (localhost) que consulta preços de criptoativos
 * (BTC) em corretoras (Binance e Coinbase), calcula spread e custo de taxas
 * e registra um histórico em CSV para análise.
 *
 * Como funciona, em 3 passos:
 *   1. O navegador abre http://localhost:3000 e carrega a página da pasta /public.
 *   2. A página chama as rotas /api/quote e /api/spread deste servidor.
 *   3. Este servidor consulta as APIs públicas das corretoras, faz as contas e
 *      devolve tudo em JSON para a página exibir.
 *   Em paralelo, a cada 60 segundos o servidor grava uma linha no log-spread.csv.
 *
 * Por que passar pelo servidor (e não consultar a corretora direto da página)?
 *   - Evita bloqueio de CORS do navegador.
 *   - Centraliza as contas em um só lugar.
 *   - Prepara o terreno para chaves de API e alertas, que nunca devem ficar
 *     expostas no navegador.
 *
 * Requisitos: Node.js 18+ (usa o fetch nativo) e a dependência "express".
 * Segurança: usa apenas dados PÚBLICOS. Não há chave de API.
 */

// ---------------------------------------------------------------------------
// 1. IMPORTAÇÕES E CONFIGURAÇÃO DO SERVIDOR
// ---------------------------------------------------------------------------

// Express: biblioteca que cria o servidor web e define as rotas (endereços).
// FASE 8: carrega as chaves API do .env (somente leitura). Sem .env = segue só com dados públicos.
require('dotenv').config({ quiet: true });

const express = require('express');

// Funções que buscam cotação (bid/ask) em cada corretora.
const { binance, coinbase } = require('./exchanges');

// calc: calcula spread bruto, líquido e oportunidade entre as duas corretoras.
const { calc } = require('./spread');

// Taxas taker (decimal). Fonte única, definida em config.js e usada também
// pelo spread.js. Para ajustar suas taxas, edite APENAS o config.js.
const { FEES } = require('./config');

// Gravador do histórico em CSV (log-spread.csv).
const { registrar } = require('./logger');

// Cria a aplicação. "app" é o objeto onde registramos rotas e configurações.
const app = express();

// Porta onde o servidor escuta. Usa a variável de ambiente PORT, se existir;
// caso contrário, usa 3000. Para trocar: no PowerShell, $env:PORT=4000; npm start
const PORT = process.env.PORT || 3000;
  app.use('/api', require('./scanner'));

  // FASE 8: diagnóstico das chaves (GET /api/private/health) — nunca devolve as chaves
  app.use('/api/private', require('./fase8/router'));

  // FASE 6: 16 corretoras (Spot/Futuros). Isolado em ./fase6, não mexe nas rotas antigas.
const { getQuotesCached } = require('./fase6/exchanges');
const { findOpportunities } = require('./fase6/opportunities');

// Ex.: /api/fase6/opportunities?min=0.2&mercado=futures&corretora=bybit&todos=1
app.get('/api/fase6/opportunities', async (req, res) => {
  try {
    const r = await getQuotesCached(5000);
    let items = findOpportunities(r.quotes, {
      minNetPct: Number(req.query.min ?? -999),
      includeSuspicious: req.query.todos === '1',
      limit: Number(req.query.limit ?? 100),
    });
    if (req.query.mercado)   // só oportunidades em que as duas pontas são desse mercado
      items = items.filter(o => o.buy.market === req.query.mercado && o.sell.market === req.query.mercado);
    if (req.query.corretora) // qualquer ponta nessa corretora
      items = items.filter(o => o.buy.exchange === req.query.corretora || o.sell.exchange === req.query.corretora);
    res.json({ at: r.at, fx: r.fx, status: r.status, items });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});
// ---------------------------------------------------------------------------
// 2. PARÂMETROS DA FASE 1 (ativo e corretora)
// ---------------------------------------------------------------------------

// Par negociado. Formato Binance: ATIVO + MOEDA DE COTAÇÃO (BTC cotado em USDT).
const SYMBOL = 'BTCUSDT';

// Dados da corretora usada na rota /api/quote.
// takerFee = taxa cobrada quando você executa uma ordem a mercado ("taker").
// O valor vem do config.js (0.001 equivale a 0,10%).
const EXCHANGE = { name: 'Binance', takerFee: FEES.Binance };

// ---------------------------------------------------------------------------
// 3. ARQUIVOS DA PÁGINA (FRONT-END)
// ---------------------------------------------------------------------------

// Serve tudo que está na pasta /public (HTML, CSS, JS da página).
// Ao abrir http://localhost:3000, o Express entrega public/index.html.
app.use(express.static('public'));

// ---------------------------------------------------------------------------
// 4. ROTA DA API: GET /api/quote  (Fase 1: só Binance)
// ---------------------------------------------------------------------------
// Devolve a cotação atual, o spread e o custo das taxas.
// Teste direto no navegador: http://localhost:3000/api/quote

app.get('/api/quote', async (req, res) => {
  try {
    // 4.1 Consulta a API pública da Binance.
    // Endpoint bookTicker = melhor preço de compra (bid) e de venda (ask)
    // do livro de ofertas, no momento da chamada. Não exige chave de API.
    const r = await fetch(
      `https://api.binance.com/api/v3/ticker/bookTicker?symbol=${SYMBOL}`
    );

    // Se a Binance responder com erro (ex.: 429 limite de requisições,
    // 451 bloqueio regional), interrompe e cai no catch abaixo.
    if (!r.ok) throw new Error(`HTTP ${r.status}`);

    // Converte a resposta em objeto JavaScript.
    const d = await r.json();

    // 4.2 Extrai os preços.
    // A Binance devolve os preços como TEXTO; parseFloat converte para número.
    //   bid = maior preço que alguém paga agora (é o preço em que VOCÊ VENDE)
    //   ask = menor preço que alguém vende agora (é o preço em que VOCÊ COMPRA)
    const bid = parseFloat(d.bidPrice);
    const ask = parseFloat(d.askPrice);

    // 4.3 Spread (diferença entre ask e bid).
    // É um custo implícito: comprar no ask e vender logo em seguida no bid
    // já gera perda, mesmo sem taxas.
    //   spreadAbs = diferença em dólares (USDT)
    //   spreadPct = diferença em % sobre o bid
    const spreadAbs = ask - bid;
    const spreadPct = (spreadAbs / bid) * 100;

    // 4.4 Efeito das taxas (compra no ask e venda no bid, ambas a mercado).
    //   custoCompra  = quanto você paga por 1 unidade comprando, já com a taxa
    //                  (a taxa SOBE o custo, por isso 1 + taxa)
    //   receitaVenda = quanto você recebe vendendo 1 unidade, já com a taxa
    //                  (a taxa REDUZ a receita, por isso 1 - taxa)
    const custoCompra = ask * (1 + EXCHANGE.takerFee);
    const receitaVenda = bid * (1 - EXCHANGE.takerFee);

    // 4.5 Perda de ida e volta (%).
    // Comprar e vender de volta na MESMA corretora, no mesmo instante.
    // Mostra quanto o mercado precisa se mexer a seu favor só para você
    // empatar. Na arbitragem, o ganho entre corretoras (A x B) precisa ser
    // MAIOR que este custo para valer a pena.
    const perdaIdaVoltaPct = ((custoCompra - receitaVenda) / custoCompra) * 100;

    // 4.6 Resposta enviada para a página, em JSON.
    res.json({
      exchange: EXCHANGE.name,              // nome da corretora
      symbol: SYMBOL,                       // par consultado
      bid, ask, spreadAbs, spreadPct,       // preços e spread
      takerFeePct: EXCHANGE.takerFee * 100, // taxa em % (0.001 -> 0.1)
      custoCompra, receitaVenda, perdaIdaVoltaPct,
      ts: new Date().toISOString()          // horário da consulta (UTC)
    });
  } catch (e) {
    // Qualquer falha (internet, Binance fora do ar, bloqueio) vira erro 502
    // (bad gateway = o servidor externo falhou) com a mensagem do problema.
    res.status(502).json({ error: e.message });
  }
});

// ---------------------------------------------------------------------------
// 5. ROTA DA API: GET /api/spread  (Fase 2: Binance x Coinbase)
// ---------------------------------------------------------------------------
// Consulta as duas corretoras ao mesmo tempo e devolve o spread entre elas.
// Promise.allSettled espera as duas respostas, mesmo que uma delas falhe.
// Teste direto no navegador: http://localhost:3000/api/spread

app.get('/api/spread', async (req, res) => {
  const [a, b] = await Promise.allSettled([binance(), coinbase()]);

  // Se qualquer corretora falhar, devolve erro 502 indicando qual falhou.
  if (a.status !== 'fulfilled' || b.status !== 'fulfilled') {
    return res.status(502).json({
      erro: 'Falha ao cotar',
      binance: a.status === 'fulfilled' ? 'ok' : String(a.reason),
      coinbase: b.status === 'fulfilled' ? 'ok' : String(b.reason),
    });
  }

  res.json({ cotacoes: [a.value, b.value], ...calc(a.value, b.value) });
});

// ---------------------------------------------------------------------------
// 6. LOG EM CSV (Fase 2.5)
// ---------------------------------------------------------------------------
// Grava 1 linha por minuto em log-spread.csv: preços (bid/ask) das duas
// corretoras, spread bruto, spread líquido e se houve oportunidade.
// Usa as mesmas funções da rota /api/spread, então o log e a página
// sempre mostram o mesmo cálculo. O arquivo está no .gitignore.

async function coletarELogar() {
  const [a, b] = await Promise.allSettled([binance(), coinbase()]);
  if (a.status !== 'fulfilled' || b.status !== 'fulfilled') {
    throw new Error('cotação indisponível');
  }
  const r = calc(a.value, b.value);
  registrar({ a: a.value, b: b.value, r });
}

// Executa o log sem derrubar o servidor: se der erro, só avisa no terminal.
const logar = () =>
  coletarELogar().catch(e => console.error('log falhou:', e.message));

logar();                        // grava 1 linha ao iniciar
setInterval(logar, 60 * 1000);  // depois, 1 linha por minuto (1.440/dia)

// ---------------------------------------------------------------------------
// 7. INICIA O SERVIDOR
// ---------------------------------------------------------------------------
// Fica escutando na porta definida e avisa no terminal quando está no ar.
// FASE 8: atualiza redes/taxas privadas a cada 10 min em segundo plano
require('./fase8/private').start();

app.listen(PORT, () => console.log(`Rodando em http://localhost:${PORT}`));