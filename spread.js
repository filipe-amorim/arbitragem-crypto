// Taxas taker em decimal. CONFIRME as suas nas corretoras.
const FEES = { Binance: 0.001, Coinbase: 0.006 };

function rota(comprar, vender) {
  const custo   = comprar.ask * (1 + FEES[comprar.name]);
  const receita = vender.bid  * (1 - FEES[vender.name]);
  return {
    comprarEm: comprar.name,
    venderEm: vender.name,
    brutoPct:   ((vender.bid - comprar.ask) / comprar.ask) * 100,
    liquidoPct: ((receita - custo) / custo) * 100,
    lucroPorBtc: receita - custo,
  };
}

function calc(a, b) {
  const rotas = [rota(a, b), rota(b, a)];
  const melhor = rotas.reduce((x, y) => (x.liquidoPct > y.liquidoPct ? x : y));
  return { rotas, melhor, oportunidade: melhor.liquidoPct > 0 };
}

module.exports = { calc, FEES };