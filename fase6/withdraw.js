// fase6/withdraw.js — Fase 6.2: custo de saque por rede (somente Spot x Spot)
// Fluxo: compra na corretora A -> saca a moeda (taxa fixa em moeda) -> deposita na B -> vende.
// Fonte de dados: API pública (quando existe) -> fallback tabela manual (withdraw-fees.json).
// Se não houver dado confiável, retorna status DESCONHECIDO (nunca chuta valor).

const fs = require('fs');
const path = require('path');
// Fase 8: dados privados (chave API somente leitura) têm prioridade sobre a API pública
const priv = require('../fase8/private');

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // tabela manual (só taxa): renova a cada 6h
// Fase 7: dado vindo de API traz o STATUS da rede (saque/depósito aberto), que muda a qualquer hora → 5 min
const CACHE_TTL_API_MS = 5 * 60 * 1000;
const cache = new Map(); // "CORRETORA:MOEDA" -> { at, val }

// id de corretora padronizado: 'gate.io' / 'gateio' / 'GateIO' -> 'GATEIO'
// (o exchanges.js usa 'gate' para Gate.io; 'gateio' também é aceito)
const exKey = (ex) => {
  const k = String(ex || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return k === 'GATEIO' ? 'GATE' : k;
};

// ---------- tabela manual (fallback) ----------
let MANUAL = {};
try {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'withdraw-fees.json'), 'utf8'));
  for (const [k, v] of Object.entries(raw)) {
    if (!k.startsWith('_')) MANUAL[exKey(k)] = v;
  }
} catch (e) {
  MANUAL = {};
}

// ---------- normalização de nomes de rede ----------
const ALIAS = {
  TRX: 'TRC20', TRC20: 'TRC20', TRON: 'TRC20',
  BSC: 'BEP20', BEP20: 'BEP20', BNB: 'BEP20', BNBSMARTCHAIN: 'BEP20',
  ETH: 'ERC20', ERC20: 'ERC20', ETHEREUM: 'ERC20',
  SOL: 'SOL', SOLANA: 'SOL', SPL: 'SOL',
  ARB: 'ARB', ARBITRUM: 'ARB', ARBITRUMONE: 'ARB',
  OP: 'OP', OPTIMISM: 'OP',
  MATIC: 'POLYGON', POLYGON: 'POLYGON',
  AVAXC: 'AVAXC', 'AVAX-C': 'AVAXC',
  BTC: 'BTC', BITCOIN: 'BTC',
  LIGHTNING: 'LN', LIGHTNINGNETWORK: 'LN', LN: 'LN',
};
const norm = (n) => {
  const k = String(n || '').toUpperCase().replace(/[\s_]/g, '');
  return ALIAS[k] || k;
};

// ---------- helpers ----------
async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// XT: uma chamada traz todas as moedas → cache único (evita 1 requisição por moeda)
let xtCache = { at: 0, list: null, p: null };
async function xtAll() {
  if (xtCache.list && Date.now() - xtCache.at < CACHE_TTL_API_MS) return xtCache.list;
  if (!xtCache.p) {
    xtCache.p = getJson('https://sapi.xt.com/v4/public/wallet/support/currency')
      .then((r) => { xtCache = { at: Date.now(), list: Array.isArray(r.result) ? r.result : [], p: null }; return xtCache.list; })
      .catch((e) => { xtCache.p = null; throw e; });
  }
  return xtCache.p;
}

// ---------- fetchers públicos (sem chave de API) ----------
// Retorno padrão: [{ network, fee (em moeda), withdraw: bool, deposit: bool }]
const FETCHERS = {
  KUCOIN: async (coin) => {
    const r = await getJson(`https://api.kucoin.com/api/v3/currencies/${coin}`);
    return (r.data?.chains || []).map((c) => ({
      network: norm(c.chainName),
      fee: Number(c.withdrawalMinFee),
      withdraw: !!c.isWithdrawEnabled,
      deposit: !!c.isDepositEnabled,
    }));
  },
  HTX: async (coin) => {
    const r = await getJson(`https://api.huobi.pro/v2/reference/currencies?currency=${coin.toLowerCase()}`);
    // Fase 7: mantém todas as redes (status); taxa só quando é fixa (senão NaN = taxa desconhecida)
    return (r.data?.[0]?.chains || [])
      .map((c) => ({
        network: norm(c.baseChainProtocol || c.displayName),
        fee: c.withdrawFeeType === 'fixed' ? Number(c.transactFeeWithdraw) : NaN,
        withdraw: c.withdrawStatus === 'allowed',
        deposit: c.depositStatus === 'allowed',
      }));
  },
  BITGET: async (coin) => {
    const r = await getJson(`https://api.bitget.com/api/v2/spot/public/coins?coin=${coin}`);
    return (r.data?.[0]?.chains || []).map((c) => ({
      network: norm(c.chain),
      fee: Number(c.withdrawFee),
      withdraw: String(c.withdrawable) === 'true',
      deposit: String(c.rechargeable) === 'true',
    }));
  },
  // Fase 7: Gate.io — endpoint público de redes por moeda (traz status; não traz taxa)
  GATE: async (coin) => {
    const r = await getJson(`https://api.gateio.ws/api/v4/wallet/currency_chains?currency=${coin}`);
    return (Array.isArray(r) ? r : []).map((c) => ({
      network: norm(c.chain || c.name_en),
      fee: NaN,
      withdraw: !(Number(c.is_withdraw_disabled) || Number(c.is_disabled)),
      deposit: !(Number(c.is_deposit_disabled) || Number(c.is_disabled)),
    }));
  },
  // Fase 7: XT.com — lista pública de moedas com redes (status + taxa). Baixa a lista toda e guarda 5 min.
  XT: async (coin) => {
    const all = await xtAll();
    const c = all.find((x) => String(x.currency || '').toUpperCase() === coin);
    return (c?.supportChains || []).map((n) => ({
      network: norm(n.chain),
      fee: n.withdrawFeeAmount != null ? Number(n.withdrawFeeAmount) : NaN,
      withdraw: n.withdrawEnabled === true || String(n.withdrawEnabled) === 'true',
      deposit: n.depositEnabled === true || String(n.depositEnabled) === 'true',
    }));
  },
  WHITEBIT: async (coin) => {
    // API não separa por rede: usa 'ANY' (vale para qualquer rede da outra ponta)
    const all = await getJson('https://whitebit.com/api/v4/public/fee');
    const c = all[coin];
    if (!c) return [];
    return [{
      network: 'ANY',
      fee: Number(c.withdraw?.fixed),
      withdraw: !!c.can_withdraw,
      deposit: !!c.can_deposit,
    }];
  },
};

// ---------- redes de uma corretora para uma moeda ----------
async function getNetworks(exRaw, coinRaw) {
  const ex = exKey(exRaw);
  const coin = String(coinRaw || '').toUpperCase();
  const key = `${ex}:${coin}`;
  // Fase 8: com chave configurada, usa o status/taxa da própria conta (fonte 'api' = status real)
  const pl = priv.networksFor(String(exRaw || '').toLowerCase(), coin);
  if (pl.length) {
    return { source: 'api', list: pl.map((x) => ({ ...x, network: norm(x.network) })) }; // cache próprio da Fase 8 (10 min)
  }
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.val;

  let val = { source: null, list: [] };
  try {
    if (FETCHERS[ex]) {
      const list = await FETCHERS[ex](coin);
      if (list.length) val = { source: 'api', list };
    }
  } catch (e) { /* cai no manual */ }

  if (!val.list.length) {
    const m = MANUAL[ex]?.[coin];
    if (m && m.some((x) => Number(x.fee) > 0)) {
      val = {
        source: 'manual',
        list: m
          .filter((x) => Number(x.fee) > 0) // taxa 0 = placeholder não preenchido: ignora
          .map((x) => ({ network: norm(x.network), fee: Number(x.fee), withdraw: true, deposit: true })),
      };
    }
  }
  // resultado vazio: tenta de novo em 5 min (falha momentânea não trava 6h)
  cache.set(key, { at: Date.now(), val, ttl: !val.list.length ? 5 * 60 * 1000 : val.source === 'api' ? CACHE_TTL_API_MS : CACHE_TTL_MS });
  return val;
}

// ---------- Fase 7: status da rede por ponta (bolinhas na tela) ----------
// state: 'g' = verde (liberado), 'y' = amarelo (não conseguiu checar), 'r' = vermelho (bloqueado)
// Só a fonte 'api' traz status real. Tabela manual tem só taxa → amarelo.
const uniq = (a) => [...new Set(a)];
const sameNet = (a, b) => a === b || a === 'ANY' || b === 'ANY';

function sideStatus(src, dst) {
  const buy = (() => {
    if (src.source !== 'api') {
      return { state: 'y', msg: src.list.length
        ? 'Corretora sem API pública de status: há só a taxa na tabela manual. Confirme o saque no site da corretora.'
        : 'Não foi possível checar: a corretora não informa o status de saque sem chave de API (ou a consulta falhou).' };
    }
    const w = uniq(src.list.filter((x) => x.withdraw).map((x) => x.network));
    if (!w.length) return { state: 'r', msg: 'Saque SUSPENSO em todas as redes (' + uniq(src.list.map((x) => x.network)).join(', ') + ').' };
    return { state: 'g', msg: 'Saque aberto nas redes: ' + w.join(', ') + '.', nets: w };
  })();

  const sell = (() => {
    if (dst.source !== 'api') {
      return { state: 'y', msg: dst.list.length
        ? 'Corretora sem API pública de status: há só a taxa na tabela manual. Confirme o depósito no site da corretora.'
        : 'Não foi possível checar: a corretora não informa o status de depósito sem chave de API (ou a consulta falhou).' };
    }
    const d = uniq(dst.list.filter((x) => x.deposit).map((x) => x.network));
    if (!d.length) return { state: 'r', msg: 'Depósito SUSPENSO em todas as redes (' + uniq(dst.list.map((x) => x.network)).join(', ') + ').' };
    if (buy.state === 'g') {
      const common = uniq(d.filter((n) => buy.nets.some((s) => sameNet(s, n))));
      if (common.length) return { state: 'g', msg: 'Depósito aberto em rede compatível com o saque da compra: ' + common.join(', ') + '.' };
      return { state: 'y', msg: 'Depósito aberto (' + d.join(', ') + '), mas nenhuma rede bate com o saque da compra (' +
        buy.nets.join(', ') + '). Pode ser só nome de rede diferente entre corretoras: confirme manualmente.' };
    }
    return { state: 'g', msg: 'Depósito aberto nas redes: ' + d.join(', ') + '.' +
      (buy.state === 'y' ? ' (Rede da compra não verificada.)' : '') };
  })();

  delete buy.nets;
  return { buy, sell };
}

// ---------- melhor rota de saque para uma oportunidade Spot x Spot ----------
// spreadNetPct: spread já líquido das taxas taker (em %), vindo do cálculo existente.
async function bestRoute({ coin, buyEx, sellEx, buyPrice, tradeUsd, spreadNetPct }) {
  const [src, dst] = await Promise.all([getNetworks(buyEx, coin), getNetworks(sellEx, coin)]);
  const net = sideStatus(src, dst); // Fase 7: status por ponta, vai em todas as respostas
  if (!src.list.length || !dst.list.length) return { status: 'DESCONHECIDO', net };

  const cands = [];
  for (const s of src.list) {
    if (!s.withdraw || !isFinite(s.fee)) continue;
    const d = dst.list.find(
      (x) => x.deposit && (x.network === s.network || x.network === 'ANY' || s.network === 'ANY')
    );
    if (!d) continue;
    cands.push({
      network: s.network === 'ANY' ? d.network : s.network,
      feeCoin: s.fee,
      feeUsd: s.fee * buyPrice,
    });
  }
  if (!cands.length) {
    // rede em comum existe, mas a taxa não é informada (ex.: Gate.io) → taxa desconhecida, não "sem rede"
    const openCommon = src.list.some((s) => s.withdraw && dst.list.some((d) => d.deposit && sameNet(s.network, d.network)));
    return { status: openCommon ? 'DESCONHECIDO' : 'SEM_REDE_COMUM', net };
  }

  cands.sort((a, b) => a.feeUsd - b.feeUsd);
  const best = cands[0];
  const feePct = (best.feeUsd / tradeUsd) * 100;
  const netPct = spreadNetPct - feePct;

  return {
    status: 'OK',
    source: src.source === dst.source ? src.source : 'misto',
    network: best.network,
    feeCoin: best.feeCoin,
    feeUsd: best.feeUsd,
    feePct,
    netPct,
    // ticket mínimo (US$) para o saque não comer todo o spread
    minTicketUsd: spreadNetPct > 0 ? best.feeUsd / (spreadNetPct / 100) : null,
    viavel: netPct > 0,
    net,
  };
}

// Fase 7.2: só o status por ponta (linhas com Futuros, onde não se calcula custo de saque)
async function netStatus({ coin, buyEx, sellEx }) {
  const [src, dst] = await Promise.all([getNetworks(buyEx, coin), getNetworks(sellEx, coin)]);
  return sideStatus(src, dst);
}

module.exports = { getNetworks, bestRoute, sideStatus, netStatus, norm };