// Confere o lado JavaScript do crédito e da sugestão de repasse (spec 05).
//
// POR QUE EXISTE
// Quem decide o repasse é a função `registrar_repasse` (migration 010). A tela calcula o
// mesmo crédito e o mesmo mínimo ANTES de chamá-la, para sugerir o valor e escrever o
// cabeçalho. Se as duas contas divergirem, o botão sugere um valor que o banco recusa.
//
// O lado do banco é verificado por docs/verificacoes/010-repasses-por-ordem-testes.sql
// (critérios 3, 4 e 8). Este arquivo verifica o lado do JavaScript com os MESMOS números,
// mais o texto do aviso de alíquota e a idade do recebimento.
//
// COMO RODAR (da raiz do projeto)
//
//   npx esbuild src/lib/repasse.js --bundle --format=esm --alias:@=./src \
//     --outfile=/tmp/repasse-010.mjs --log-level=error
//   node -e "Promise.all([import('/tmp/repasse-010.mjs'), import('./docs/verificacoes/010-repasses-por-ordem-verifica.mjs')]).then(([m,t])=>t.rodar(m))"
//
// O esbuild só resolve o alias `@/`; ele já vem com o Vite. O bundle vai para o /tmp para
// não aparecer no git. Sai com código 1 se algum caso divergir.

// O Intl escreve "R$" com espaço não separável; aqui ele vira espaço comum para comparar.
const texto = (s) => (s == null ? s : String(s).replace(/ /g, " "));

const rohanDeve = (ordem_id, valor, recebida_em = "2026-11-30") =>
  ({ ordem_id, valor, devedora: "Rohan", credora: "TransBeleze", recebida_em });
const tbDeve = (ordem_id, valor, recebida_em = "2026-11-30") =>
  ({ ordem_id, valor, devedora: "TransBeleze", credora: "Rohan", recebida_em });

export function rodar(m) {
  const casos = [];
  const confere = (o_que, esperado, obtido) =>
    casos.push({ o_que, esperado, obtido, passou: JSON.stringify(esperado) === JSON.stringify(obtido) });

  // ---- critério 3: antecipação de 1.000, duas ordens de 1.274 da Rohan -----------------
  // saldo = −2.548 (ordens) + 1.000 (repasse da Rohan) = −1.548
  {
    const pend = [rohanDeve(117, 1274), rohanDeve(120, 1274)];
    const cred = m.creditoEntreEmpresas(pend, -1548);
    confere("3: crédito", { empresa: "Rohan", valor: 1000 }, cred);
    const r = m.repasseDaSelecao(pend, cred);
    confere("3: sugestão", { pagadora: "Rohan", minimo: 1548 }, { pagadora: r.pagadora, minimo: r.minimo });
    const f = m.faltaRepassar(pend, cred);
    confere("3: cabeçalho",
      ["Rohan deve R$ 1.548,00 à TransBeleze", "R$ 2.548,00 em 2 ordens, menos R$ 1.000,00 de crédito"],
      [texto(f.frase), texto(f.conta)]);
    // Depois de registrar 1.548: nada pendente, saldo zero.
    confere("3: depois, sem crédito", null, m.creditoEntreEmpresas([], 0));
    confere("3: depois, cabeçalho", "Nada a repassar", m.faltaRepassar([], null).frase);
  }

  // ---- critério 4: antecipação de 3.000, seleção de 2.548 -----------------------------
  // saldo = −2.548 + 3.000 = 452
  {
    const pend = [rohanDeve(1, 1274), rohanDeve(2, 1274)];
    const cred = m.creditoEntreEmpresas(pend, 452);
    confere("4: crédito", { empresa: "Rohan", valor: 3000 }, cred);
    const r = m.repasseDaSelecao(pend, cred);
    confere("4: repasse de zero, sobra 452", { minimo: 0, sobra: 452 }, { minimo: r.minimo, sobra: r.sobraDeCredito });
    confere("4: depois, crédito restante", { empresa: "Rohan", valor: 452 }, m.creditoEntreEmpresas([], 452));
    const f = m.faltaRepassar(pend, cred);
    confere("4: cabeçalho", "Nada a repassar", f.frase);
  }

  // ---- critério 8: ordens nos dois sentidos -------------------------------------------
  {
    const r1 = m.repasseDaSelecao([rohanDeve(1, 1274), tbDeve(2, 1045)], null);
    confere("8: Rohan 1274 × TB 1045", { pagadora: "Rohan", recebedora: "TransBeleze", minimo: 229 },
      { pagadora: r1.pagadora, recebedora: r1.recebedora, minimo: r1.minimo });
    const r2 = m.repasseDaSelecao([tbDeve(1, 1045), rohanDeve(2, 455)], null);
    confere("8: TB 1045 × Rohan 455", { pagadora: "TransBeleze", recebedora: "Rohan", minimo: 590 },
      { pagadora: r2.pagadora, recebedora: r2.recebedora, minimo: r2.minimo });
    // Líquido zero: paga a devedora da ordem mais antiga, como na função.
    const r3 = m.repasseDaSelecao([tbDeve(2, 100, "2026-11-20"), rohanDeve(1, 100, "2026-11-10")], null);
    confere("8: líquido zero", { pagadora: "Rohan", minimo: 0 }, { pagadora: r3.pagadora, minimo: r3.minimo });
  }

  // ---- crédito da outra empresa (ajuste): não reduz o repasse, entra no cabeçalho -------
  // Rohan deve 1.274 numa ordem e mais 300 de ajuste: saldo −1.574.
  {
    const pend = [rohanDeve(1, 1274)];
    const cred = m.creditoEntreEmpresas(pend, -1574);
    confere("ajuste: vira crédito da TB", { empresa: "TransBeleze", valor: 300 }, cred);
    confere("ajuste: mínimo continua 1274", 1274, m.repasseDaSelecao(pend, cred).minimo);
    confere("ajuste: cabeçalho é o saldo", "Rohan deve R$ 1.574,00 à TransBeleze",
      texto(m.faltaRepassar(pend, cred).frase));
  }

  // ---- crédito restante em cada antecipação --------------------------------------------
  {
    const ants = [
      { id: 7, data: "2026-11-28", de_empresa: "Rohan", valor: 1000 },
      { id: 2, data: "2026-10-10", de_empresa: "TransBeleze", valor: 500 },
      { id: 3, data: "2026-10-01", de_empresa: "Rohan", valor: 400 },
    ];
    const rest = m.creditoRestantePorAntecipacao(ants, { empresa: "Rohan", valor: 1200 });
    confere("antecipações: a mais nova fica com o crédito", [1000, 0, 200],
      [rest.get(7), rest.get(2), rest.get(3)]);
  }

  // ---- aviso de alíquota e idade --------------------------------------------------------
  {
    const hoje = new Date(2026, 10, 30, 12);
    const aliqs = [
      { empresa: "Rohan", aliquota: 0.09, atualizada_em: "2026-10-01T12:00:00Z" },
      { empresa: "TransBeleze", aliquota: 0.09, atualizada_em: "2026-10-01T12:00:00Z" },
    ];
    const a = m.avisoDeAliquota(aliqs, aliqs, hoje);
    confere("aviso: texto da spec",
      "A alíquota de repasse (9% nas duas empresas) não é conferida desde 01/10. Se continua a mesma, confirme; se mudou, atualize.",
      a.texto);
    confere("aviso: botão", "Confirmar 9% para dezembro", a.botao);
    confere("mês: até o dia 20, o corrente", "novembro", m.mesDaConfirmacao(new Date(2026, 10, 20, 12)));
    confere("idade: hoje", "hoje", m.idadeDoRecebimento("2026-11-30", hoje));
    confere("idade: 2 dias, nada", null, m.idadeDoRecebimento("2026-11-28", hoje));
    confere("idade: 3 dias", "há 3 dias", m.idadeDoRecebimento("2026-11-27", hoje));
  }

  for (const c of casos) {
    console.log(`${c.passou ? "ok  " : "FALHOU"} ${c.o_que}`);
    if (!c.passou) console.log(`       esperado ${JSON.stringify(c.esperado)}\n       obtido   ${JSON.stringify(c.obtido)}`);
  }
  const falhas = casos.filter((c) => !c.passou).length;
  console.log(`\n${casos.length - falhas} de ${casos.length} casos conferem.`);
  if (falhas) process.exit(1);
}
