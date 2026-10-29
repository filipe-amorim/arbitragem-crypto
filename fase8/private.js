// fase8/private.js
// ---------------------------------------------------------------
// Camada PRIVADA (com chave API, somente leitura).
// Extrai apenas o necessário de cada corretora:
//   1) Status de depósito/saque por rede (ERC20, TRC20, BEP20, SOL...)
//   2) Taxa de saque por rede (na moeda) e saque mínimo
//   3) Sua taxa taker real (nível VIP / desconto)
// Os dados mudam devagar -> cache de 10 min, atualizado em segundo plano.
// Nada daqui expõe chaves para o navegador.
// ---------------------------------------------------------------
const ccxt = require('ccxt');
const { listConfigured } = require('./keys');

const TTL_MS = 10 * 60 * 1000;      // refresh a cada 10 min
const TIMEOUT_MS = 20000;

const instances = {};
let refreshing = null;
const cache = { ts: 0, data: {}, errors: {} };

function getInstance(c) {
  if (!instances[c.name]) {
    const Klass = ccxt[c.ccxtId];
    if (!Klass) throw new Error(`ccxt não tem a corretora "${c.ccxtId}"`);
    instances[c.name] = new Klass({
      apiKey: c.apiKey,
      secret: c.secret,
      password: c.password,
      enableRateLimit: true,
      timeout: TIMEOUT_MS,
      options: { defaultType: 'spot' },
    });
    // Fase 8.1: carregar SÓ mercados spot. Sem isso o ccxt baixa futuros/opções
    // (na Gate: centenas de chamadas de opções) e o teste parece "travado".
    const ex = instances[c.name];
    const fm = ex.options.fetchMarkets;
    if (Array.isArray(fm)) ex.options.fetchMarkets = fm.includes('spot') ? ['spot'] : fm;
    else if (fm && Array.isArray(fm.types) && fm.types.includes('spot')) fm.types = ['spot'];
    else if (fm && fm.types && typeof fm.types === 'object' && fm.types.spot) {
      for (const k of Object.keys(fm.types)) if (k !== 'spot') fm.types[k] = false; // MEXC, HTX
    }
  }
  return instances[c.name];
}

// Fase 8.1: nenhuma corretora segura o ciclo por mais de 60 s
const LOAD_LIMIT_MS = 60000;
function limit(p, ms, msg) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })])
    .finally(() => clearTimeout(t));
}

const bool = (v) => (v === true ? true : v === false ? false : null);

async function loadOne(c) {
  const ex = getInstance(c);
  const out = { currencies: {}, takerFee: null, feeError: null, updatedAt: Date.now() };

  // 1 + 2) Moedas, redes, status e taxa de saque
  if (!ex.has.fetchCurrencies) throw new Error('corretora não informa redes via API');
  const cur = await ex.fetchCurrencies();
  for (const [code, info] of Object.entries(cur || {})) {
    const networks = {};
    for (const [net, n] of Object.entries(info.networks || {})) {
      networks[net] = {
        deposit: bool(n.deposit),
        withdraw: bool(n.withdraw),
        fee: n.fee ?? null,                         // na própria moeda
        minWithdraw: n.limits?.withdraw?.min ?? null,
      };
    }
    out.currencies[code] = {
      deposit: bool(info.deposit),
      withdraw: bool(info.withdraw),
      networks,
    };
  }

  // 2b) Fase 8.1: taxa de saque por rede (endpoint PRIVADO na maioria das corretoras —
  //     é aqui que a chave faz diferença: preenche a taxa que a API pública não dá)
  if (ex.has.fetchDepositWithdrawFees) {
    try {
      const all = await ex.fetchDepositWithdrawFees();
      for (const [code, f] of Object.entries(all || {})) {
        const cur = out.currencies[code];
        if (!cur) continue;
        for (const [net, nf] of Object.entries(f.networks || {})) {
          const fee = nf?.withdraw?.fee;
          if (fee == null || nf?.withdraw?.percentage) continue;
          if (cur.networks[net] && cur.networks[net].fee == null) cur.networks[net].fee = fee;
        }
      }
    } catch (e) {
      out.withdrawFeeError = e.message.slice(0, 160);
    }
  }

  // 3) Taxa taker real da conta (opcional — não derruba se falhar)
  if (ex.has.fetchTradingFees) {
    try {
      const fees = await ex.fetchTradingFees();
      const ref = fees['BTC/USDT'] || Object.values(fees)[0];
      out.takerFee = ref?.taker ?? null;            // decimal (0.001 = 0,1%)
    } catch (e) {
      out.feeError = e.message.slice(0, 160);
    }
  }
  return out;
}

async function refresh() {
  const list = listConfigured();
  const results = await Promise.allSettled(
    list.map((c) => {
      const t0 = Date.now();
      return limit(loadOne(c), LOAD_LIMIT_MS, `demorou mais de ${LOAD_LIMIT_MS / 1000}s`)
        .then((v) => { console.log(`[fase8] ${c.name}: ok em ${((Date.now() - t0) / 1000).toFixed(1)}s`); return v; });
    })
  );
  results.forEach((r, i) => {
    const name = list[i].name;
    if (r.status === 'fulfilled') {
      cache.data[name] = r.value;
      delete cache.errors[name];
    } else {
      // mantém o último dado bom; só registra o erro
      cache.errors[name] = classifyError(r.reason);
    }
  });
  cache.ts = Date.now();
  return cache;
}

function classifyError(e) {
  const msg = (e && e.message) || String(e);
  if (e instanceof ccxt.AuthenticationError) return `chave inválida/permissão: ${msg.slice(0, 120)}`;
  if (e instanceof ccxt.PermissionDenied) return `IP não liberado ou sem permissão de leitura: ${msg.slice(0, 120)}`;
  if (e instanceof ccxt.RateLimitExceeded) return 'limite de requisições — tentará no próximo ciclo';
  if (e instanceof ccxt.NetworkError) return `rede/timeout: ${msg.slice(0, 120)}`;
  return msg.slice(0, 160);
}

function ensureFresh() {
  if (Date.now() - cache.ts > TTL_MS && !refreshing) {
    refreshing = refresh().finally(() => (refreshing = null));
  }
  return refreshing || Promise.resolve(cache);
}

let timer = null;
function start() {
  if (timer) return;
  const n = listConfigured().length;
  if (!n) { console.log('[fase8] nenhuma chave no .env — usando só dados públicos'); return; }
  console.log(`[fase8] ${n} corretora(s) com chave somente leitura — atualizando redes a cada 10 min`);
  ensureFresh();
  timer = setInterval(ensureFresh, TTL_MS);
}

// ---------------------------------------------------------------
// Rota de transferência: comprar na A -> sacar da A -> depositar na B
// verde    = existe rede comum com saque A ON e depósito B ON
// amarelo  = falta dado (sem chave / API não informa)
// vermelho = há redes comuns, mas todas suspensas
// ---------------------------------------------------------------
function routeStatus(buyEx, sellEx, coin) {
  const a = cache.data[buyEx]?.currencies?.[coin];
  const b = cache.data[sellEx]?.currencies?.[coin];
  if (!a) return { status: 'yellow', reason: `${buyEx}: sem dado privado (chave ausente ou erro)` };
  if (!b) return { status: 'yellow', reason: `${sellEx}: sem dado privado (chave ausente ou erro)` };

  const routes = [];
  for (const [net, na] of Object.entries(a.networks)) {
    const nb = b.networks[net];
    if (!nb) continue;
    routes.push({
      network: net,
      ok: na.withdraw === true && nb.deposit === true,
      unknown: na.withdraw === null || nb.deposit === null,
      fee: na.fee,
      minWithdraw: na.minWithdraw,
    });
  }

  if (!routes.length) return { status: 'red', reason: `nenhuma rede em comum entre ${buyEx} e ${sellEx}` };

  const ok = routes.filter((r) => r.ok).sort((x, y) => (x.fee ?? Infinity) - (y.fee ?? Infinity));
  if (ok.length) {
    const best = ok[0];
    return {
      status: 'green',
      network: best.network,
      withdrawFee: best.fee,
      minWithdraw: best.minWithdraw,
      reason: `saque ${buyEx} → depósito ${sellEx} via ${best.network}` +
              (best.fee != null ? ` (taxa ${best.fee} ${coin})` : ''),
      alternatives: ok.slice(1).map((r) => r.network),
    };
  }
  if (routes.some((r) => r.unknown)) return { status: 'yellow', reason: 'corretora não informou status da rede' };
  return {
    status: 'red',
    reason: `saque/depósito suspenso em todas as redes comuns (${routes.map((r) => r.network).join(', ')})`,
  };
}

// Usado pelo fase6/withdraw.js: redes de uma moeda numa corretora, no formato da Fase 6.2/7
// [{ network, fee, withdraw, deposit }] — só redes com status conhecido.
// Lista vazia = sem chave / sem dado -> withdraw.js cai na API pública (comportamento antigo).
function networksFor(exchange, coin) {
  const c = cache.data[String(exchange || '').toLowerCase()]?.currencies?.[String(coin || '').toUpperCase()];
  if (!c) return [];
  return Object.entries(c.networks)
    .filter(([, n]) => typeof n.withdraw === 'boolean' && typeof n.deposit === 'boolean')
    .map(([net, n]) => ({
      network: net,
      fee: n.fee != null ? Number(n.fee) : NaN,
      withdraw: n.withdraw,
      deposit: n.deposit,
    }));
}

// Taxa taker real (decimal) ou null -> o scanner cai no config.FEES
function takerFee(exchange) {
  return cache.data[exchange]?.takerFee ?? null;
}

// Resumo seguro para o navegador (sem chaves)
function health() {
  const { listAll } = require('./keys');
  return {
    updatedAt: cache.ts,
    exchanges: listAll().map((e) => ({
      name: e.name,
      configured: e.configured,
      ok: !!cache.data[e.name] && !cache.errors[e.name],
      currencies: Object.keys(cache.data[e.name]?.currencies || {}).length,
      takerFee: cache.data[e.name]?.takerFee ?? null,
      error: cache.errors[e.name] || null,
    })),
  };
}

module.exports = { start, refresh, ensureFresh, routeStatus, networksFor, takerFee, health, getInstance };
