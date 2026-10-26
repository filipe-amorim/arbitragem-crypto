/**
 * ARBITRAGEM CRYPTO - FASE 1
 * ---------------------------------------------------------------------------
 * Objetivo: servidor local (localhost) que consulta o preço de UM ativo
 * (BTCUSDT) em UMA corretora (Binance) e calcula spread e custo de taxas.
 *
 * Como funciona, em 3 passos:
 *   1. O navegador abre http://localhost:3000 e carrega a página da pasta /public.
 *   2. A página chama a rota /api/quote deste servidor.
 *   3. Este servidor consulta a API pública da Binance, faz as contas e
 *      devolve tudo em JSON para a página exibir.
 *
 * Por que passar pelo servidor (e não consultar a Binance direto da página)?
 *   - Evita bloqueio de CORS do navegador.
 *   - Centraliza as contas em um só lugar (reaproveitável na Fase 2).
 *   - Prepara o terreno para chaves de API e alertas, que nunca devem ficar
 *     expostas no navegador.
 *
 * Requisitos: Node.js 18+ (usa o fetch nativo) e a dependência "express".
 * Segurança: esta fase usa apenas dados PÚBLICOS. Não há chave de API.
 */

// ---------------------------------------------------------------------------
// 1. IMPORTAÇÕES E CONFIGURAÇÃO DO SERVIDOR
// ---------------------------------------------------------------------------

// Express: biblioteca que cria o servidor web e define as rotas (endereços).
const express = require('express');

// Cria a aplicação. "app" é o objeto onde registramos rotas e configurações.
const app = express();

// Porta onde o servidor escuta. Usa a variável de ambiente PORT, se existir;
// caso contrário, usa 3000. Para trocar: no PowerShell, $env:PORT=4000; npm start
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// 2. PARÂMETROS DA FASE 1 (ativo e corretora)
// ---------------------------------------------------------------------------

// Par negociado. Formato Binance: ATIVO + MOEDA DE COTAÇÃO (BTC cotado em USDT).
// Na Fase 2 isto vira uma lista de ativos.
const SYMBOL = 'BTCUSDT';

// Dados da corretora.
// takerFee = taxa cobrada quando você executa uma ordem a mercado ("taker").
// 0.001 equivale a 0,10%. CONFIRME na sua conta: o valor muda com nível de
// volume, desconto por pagar taxa com BNB, etc.
const EXCHANGE = { name: 'Binance', takerFee: 0.001 }; // 0,10% (confirme na sua conta)

// ---------------------------------------------------------------------------
// 3. ARQUIVOS DA PÁGINA (FRONT-END)
// ---------------------------------------------------------------------------

// Serve tudo que está na pasta /public (HTML, CSS, JS da página).
// Ao abrir http://localhost:3000, o Express entrega public/index.html.
app.use(express.static('public'));

// ---------------------------------------------------------------------------
// 4. ROTA DA API: GET /api/quote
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


const { binance, coinbase } = require('./exchanges');
const { calc } = require('./spread');

app.get('/api/spread', async (req, res) => {
  const [a, b] = await Promise.allSettled([binance(), coinbase()]);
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
// 5. INICIA O SERVIDOR
// ---------------------------------------------------------------------------
// Fica escutando na porta definida e avisa no terminal quando está no ar.
app.listen(PORT, () => console.log(`Rodando em http://localhost:${PORT}`));


