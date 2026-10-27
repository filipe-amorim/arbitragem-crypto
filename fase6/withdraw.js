// fase6/withdraw.js — Fase 6.2: custo de saque por rede (somente Spot x Spot)
// Fluxo: compra na corretora A -> saca a moeda (taxa fixa em moeda) -> deposita na B -> vende.
// Fonte de dados: API pública (quando existe) -> fallback tabela manual (withdraw-fees.json).
// Se não houver dado confiável, retorna status DESCONHECIDO (nunca chuta valor).

const fs = require('fs');
const path = require('path');

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // taxas de saque mudam pouco: renova a cada 6h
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
    return (r.data?.[0]?.chains || [])
      .filter((c) => c.withdrawFeeType === 'fixed')
      .map((c) => ({
        network: norm(c.baseChainProtocol || c.displayName),
        fee: Number(c.transactFeeWithdraw),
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
  cache.set(key, { at: Date.now(), val, ttl: val.list.length ? CACHE_TTL_MS : 5 * 60 * 1000 });
  return val;
}

// ---------- melhor rota de saque para uma oportunidade Spot x Spot ----------
// spreadNetPct: spread já líquido das taxas taker (em %), vindo do cálculo existente.
async function bestRoute({ coin, buyEx, sellEx, buyPrice, tradeUsd, spreadNetPct }) {
  const [src, dst] = await Promise.all([getNetworks(buyEx, coin), getNetworks(sellEx, coin)]);
  if (!src.list.length || !dst.list.length) return { status: 'DESCONHECIDO' };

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
  if (!cands.length) return { status: 'SEM_REDE_COMUM' };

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
  };
}

module.exports = { getNetworks, bestRoute, norm };