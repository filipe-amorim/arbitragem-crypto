// fase8/check-keys.js
// Rode na raiz do projeto:  node fase8/check-keys.js
// Testa cada chave do .env, mostra o que foi extraído e
// (na Binance) confere se a chave está REALMENTE só como leitura.
const { listAll, listConfigured } = require('./keys');
const priv = require('./private');

(async () => {
  console.log('\n=== FASE 8 — Teste das chaves API (somente leitura) ===\n');

  const sem = listAll().filter((e) => !e.configured).map((e) => e.name);
  if (sem.length) console.log('Sem chave no .env (ignoradas):', sem.join(', '), '\n');

  if (!listConfigured().length) {
    console.log('Nenhuma chave preenchida. Copie .env.example para .env e preencha.');
    process.exit(0);
  }

  await priv.refresh();
  const h = priv.health();

  const rows = h.exchanges.filter((e) => e.configured).map((e) => ({
    corretora: e.name,
    status: e.ok ? 'OK' : 'ERRO',
    moedas: e.currencies,
    taker: e.takerFee != null ? (e.takerFee * 100).toFixed(3) + '%' : '-',
    erro: e.error || '',
  }));
  console.table(rows);

  // Auditoria de segurança (Binance expõe as restrições da chave)
  const bin = listConfigured().find((c) => c.name === 'binance');
  if (bin) {
    try {
      const r = await priv.getInstance(bin).sapiGetAccountApiRestrictions();
      const perigos = [];
      if (r.enableWithdrawals) perigos.push('SAQUE');
      if (r.enableSpotAndMarginTrading) perigos.push('TRADE SPOT/MARGEM');
      if (r.enableFutures) perigos.push('FUTUROS');
      if (r.enableInternalTransfer) perigos.push('TRANSFERÊNCIA INTERNA');
      console.log(
        perigos.length
          ? `\n⚠️  Binance: chave com permissões a mais (${perigos.join(', ')}). Recrie só com "Habilitar leitura".`
          : '\n✅ Binance: chave confirmada como somente leitura.'
      );
      console.log(`   IP restrito: ${r.ipRestrict ? 'sim' : 'não'}`);
    } catch (e) {
      console.log('\nBinance: não foi possível auditar permissões:', e.message.slice(0, 120));
    }
  }

  // Exemplo: redes de USDT na 1ª corretora configurada (o que o painel passa a usar)
  const first = h.exchanges.find((e) => e.ok);
  if (first) {
    console.log(`\nRedes de USDT na ${first.name} (via chave):`);
    console.table(priv.networksFor(first.name, 'USDT'));
  }
  process.exit(0);
})();
