'use strict';
// fase6/tokens.js — Fase 9.1: bloqueia pares com o MESMO ticker mas tokens DIFERENTES
// (ex.: RWA na MEXC = Allo; RWA na KuCoin = RWA Inc). Cadastro em fase6/tokens.json.
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, 'tokens.json');

let reg = {}, mtime = 0, checked = 0;
function load() {
  const now = Date.now();
  if (now - checked < 5000) return reg; // relê no máximo a cada 5 s
  checked = now;
  try {
    const m = fs.statSync(FILE).mtimeMs;
    if (m !== mtime) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      const next = {};
      for (const [sym, map] of Object.entries(raw)) {
        if (sym.startsWith('_') || !map || typeof map !== 'object') continue;
        next[sym.toUpperCase()] = Object.fromEntries(
          Object.entries(map).map(([ex, name]) => [ex.toLowerCase(), String(name).trim().toLowerCase()]));
      }
      reg = next; mtime = m;
      console.log(`[tokens] cadastro carregado: ${Object.keys(reg).length} símbolo(s) com nomes por corretora`);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('[tokens] erro lendo tokens.json:', e.message);
  }
  return reg;
}

// nome cadastrado do token (minúsculo) ou null
function tokenName(base, exchange) {
  const m = load()[String(base).toUpperCase()];
  return (m && m[String(exchange).toLowerCase()]) || null;
}

// true = mesmo token (ou sem informação suficiente); false = tokens diferentes → bloquear
function sameToken(base, exA, exB) {
  if (exA === exB) return true;
  const a = tokenName(base, exA), b = tokenName(base, exB);
  return !(a && b && a !== b);
}

module.exports = { sameToken, tokenName };
