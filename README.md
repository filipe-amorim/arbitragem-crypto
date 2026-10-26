# Arbitragem Crypto

Painel local (localhost) para monitorar oportunidades de arbitragem de criptoativos entre corretoras.

**Status:** Fase 1 concluída (1 corretora, 1 ativo). Fase 2 em planejamento.

## O que a Fase 1 faz

- Consulta o melhor preço de compra (`bid`) e de venda (`ask`) do **BTCUSDT** na **Binance**.
- Calcula o **spread** (absoluto e em %).
- Calcula o **custo das taxas** (taker 0,10%) e a **perda de ida e volta** (comprar e vender de volta na mesma corretora).
- Exibe tudo em uma página servida em `http://localhost:3000`.

Usa apenas a **API pública** da Binance. Não precisa de chave de API.

## Arquitetura

```
Navegador (public/)  -->  Servidor Node + Express (server.js)  -->  API pública da Binance
   página HTML            rota GET /api/quote                       /api/v3/ticker/bookTicker
```

| Item | Função |
|---|---|
| `server.js` | Servidor Express. Consulta a Binance, faz os cálculos e devolve JSON. |
| `public/` | Página (front-end) que chama `/api/quote` e mostra os dados. |
| `package.json` | Dependências e comando `npm start`. |
| `.gitignore` | Impede o envio de `node_modules` e arquivos locais ao GitHub. |

## Como rodar

**Requisitos:** [Node.js](https://nodejs.org) 18 ou superior e [Git](https://git-scm.com).

```bash
git clone https://github.com/filipe-amorim/arbitragem.git
cd arbitragem
npm install
npm start
```

Abra `http://localhost:3000`.

Para usar outra porta:

```bash
# Windows (PowerShell)
$env:PORT=4000; npm start

# Mac / Linux
PORT=4000 npm start
```

> **Atenção:** não mantenha o projeto dentro de Google Drive, OneDrive ou Dropbox. A sincronização trava a instalação do `node_modules` (erros `EBADF` e `TAR_ENTRY_ERROR`). O backup do código é o Git.

## API

### `GET /api/quote`

Retorna a cotação e os custos calculados.

Exemplo de resposta:

```json
{
  "exchange": "Binance",
  "symbol": "BTCUSDT",
  "bid": 67000.10,
  "ask": 67000.20,
  "spreadAbs": 0.10,
  "spreadPct": 0.00015,
  "takerFeePct": 0.1,
  "custoCompra": 67067.20,
  "receitaVenda": 66933.10,
  "perdaIdaVoltaPct": 0.2,
  "ts": "2026-10-26T12:00:00.000Z"
}
```

(Valores ilustrativos.)

| Campo | Significado |
|---|---|
| `bid` | Melhor preço de compra no livro. É o preço em que você **vende**. |
| `ask` | Melhor preço de venda no livro. É o preço em que você **compra**. |
| `spreadAbs` / `spreadPct` | Diferença entre `ask` e `bid`, em USDT e em %. |
| `takerFeePct` | Taxa de execução a mercado, em %. |
| `custoCompra` | `ask` + taxa. Quanto custa comprar 1 unidade. |
| `receitaVenda` | `bid` - taxa. Quanto se recebe vendendo 1 unidade. |
| `perdaIdaVoltaPct` | Perda % ao comprar e vender de volta na mesma corretora. É o **custo mínimo** que uma oportunidade precisa superar. |
| `ts` | Horário da consulta (UTC). |

Em caso de falha (internet, Binance indisponível, bloqueio regional), retorna HTTP 502 com `{ "error": "..." }`.

## Configuração

Em `server.js`:

| Constante | Valor atual | Observação |
|---|---|---|
| `SYMBOL` | `BTCUSDT` | Par consultado. |
| `EXCHANGE.takerFee` | `0.001` (0,10%) | Confirme na sua conta. Varia por nível de volume e desconto com BNB. |
| `PORT` | `3000` | Pode ser alterada pela variável de ambiente `PORT`. |

## Roadmap

- [x] **Fase 1:** Binance, BTCUSDT, spread e taxas, rodando em localhost.
- [ ] **Fase 2:** segunda corretora (B), spread **entre** corretoras e taxas de ambos os lados.
- [ ] **Fase 3:** vários ativos.
- [ ] **Fase 4:** regra de oportunidade (ganho líquido acima de um limite) e alertas por WhatsApp.
- [ ] **Fase 5:** acesso pelo celular fora de casa.

## Segurança

- Nunca envie chaves de API, tokens ou arquivos `.env` ao GitHub.
- Mantenha o repositório **privado**.
- Esta ferramenta é informativa. Não executa ordens e não é recomendação de investimento.

## Licença

Uso pessoal.
