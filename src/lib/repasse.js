import { brl } from "@/lib/formato";

// ESPELHO da view `devidos_entre_empresas` (migration 007). Esta é a única regra de
// dinheiro duplicada no projeto, e a duplicação é deliberada: a prévia precisa do valor
// ANTES de a ordem ser recebida, quando ainda não existe linha para a view calcular.
//
// A view é a fonte de verdade — é ela que alimenta o extrato e o saldo. Isto aqui serve
// só para a tela mostrar o número antes de confirmar. Se as duas divergirem, a prévia
// promete um repasse e o extrato cobra outro.
//
// Os quatro casos abaixo são os exemplos da spec e estão testados nos DOIS lados: aqui
// pelos comentários e pelo olho, e no banco por docs/specs/03-repasses-testes.sql,
// critério 1. Mudou a regra? Mude os dois e rode o script.
//
// T = 1500 (Rohan 1000, TransBeleze 500), a = 9%:
//   sem nota, caiu na Rohan ......... Rohan deve    500,00 à TransBeleze
//   nota Rohan, caiu na Rohan ....... Rohan deve    455,00 à TransBeleze
//   nota Rohan, caiu na TransBeleze . TransBeleze deve 1.045,00 à Rohan
//   nota TransBeleze, caiu na Rohan . Rohan deve    590,00 à TransBeleze

export const DIAS_ATE_ALIQUOTA_VENCER = 35;

export const outraEmpresa = (empresa) =>
  empresa === "Rohan" ? "TransBeleze" : "Rohan";

// Centavos. O `round` do Postgres arredonda meio para cima, longe do zero; o Math.round
// faz o mesmo para valor positivo, que é o único caso aqui (o devido é sempre > 0).
const emCentavos = (v) => Math.round(v * 100) / 100;

// `totais` é { Rohan, TransBeleze } — a soma de frete das viagens da ordem por empresa.
export function calcularDevido({ totais, comNota, empresaNota, empresaRecebedora, aliquota }) {
  if (!empresaRecebedora) return null;

  const a = Number(aliquota ?? 0);
  const T = (totais.Rohan ?? 0) + (totais.TransBeleze ?? 0);
  // A parte da OUTRA empresa, não a de quem recebeu: é ela que precisa ser repassada.
  const V = totais[outraEmpresa(empresaRecebedora)] ?? 0;

  let valor;
  if (!comNota) {
    // Sem nota não há imposto no meio: vai a parte da outra, inteira.
    valor = V;
  } else if (empresaNota === empresaRecebedora) {
    // Nota de quem recebeu: desconta o imposto que ele vai pagar sobre essa parte.
    valor = V * (1 - a);
  } else {
    // Nota da outra: repassa a parte dela inteira e devolve o imposto das próprias
    // viagens, porque quem vai pagar o imposto da nota toda é a outra empresa.
    valor = V + a * (T - V);
  }

  const devido = emCentavos(valor);
  if (devido <= 0) return null;

  return {
    valor: devido,
    devedora: empresaRecebedora,
    credora: outraEmpresa(empresaRecebedora),
    aliquota: comNota ? a : 0,
    parteDaOutra: V,
    total: T,
  };
}

// Como o devido é explicado na tela. Sempre por extenso: "menos 9% de imposto" é o que
// permite ao gerente conferir a conta de cabeça.
export function explicarDevido(devido, { comNota, empresaNota, empresaRecebedora }) {
  if (!devido) return null;

  const pct = `${(devido.aliquota * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;

  if (!comNota) {
    return `A parte da ${devido.credora} (${brl(devido.parteDaOutra)}), sem desconto, porque esta ordem não tem nota.`;
  }
  if (empresaNota === empresaRecebedora) {
    return `A parte da ${devido.credora} (${brl(devido.parteDaOutra)}) menos ${pct} de imposto, porque a nota é da ${empresaNota}.`;
  }
  return `A parte da ${devido.credora} (${brl(devido.parteDaOutra)}) mais ${pct} de imposto sobre as viagens da ${devido.devedora}, porque a nota é da ${empresaNota} e é ela que vai pagar o imposto.`;
}

// O saldo vem da view no sentido TransBeleze -> Rohan. Positivo, a TransBeleze deve.
// Escrito por extenso, nunca só com sinal (docs/design.md).
export function fraseDoSaldo(saldo) {
  const valor = Number(saldo ?? 0);
  if (Math.abs(valor) < 0.005) return "Sem saldo entre as empresas.";
  return valor > 0
    ? `TransBeleze deve ${brl(valor)} à Rohan`
    : `Rohan deve ${brl(-valor)} à TransBeleze`;
}

// A alíquota é uma estimativa do imposto do mês anterior e deve mudar todo mês. Passando
// de 35 dias, ela provavelmente está velha — e um repasse calculado com a faixa errada
// transfere dinheiro a menos ou a mais.
export function aliquotaVencida(atualizadaEm) {
  if (!atualizadaEm) return true;
  const dias = (Date.now() - new Date(atualizadaEm).getTime()) / 86400000;
  return dias > DIAS_ATE_ALIQUOTA_VENCER;
}

export const diasDesdeAtualizacao = (atualizadaEm) =>
  atualizadaEm
    ? Math.floor((Date.now() - new Date(atualizadaEm).getTime()) / 86400000)
    : null;

export const comoPercentual = (aliquota) =>
  `${(Number(aliquota ?? 0) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;

// ---------------------------------------------------------------------------------------
// Spec 05 — repasses por ordem, crédito e histórico.
//
// O crédito é a outra regra que existe em dois lugares: na função `registrar_repasse`
// (migration 010), que é quem decide, e aqui, para a tela sugerir o valor antes de chamar a
// função. As duas usam a definição da spec:
//
//   crédito = soma líquida das ordens pendentes − saldo da spec 03
//
// no sentido TB -> Rohan da view de saldo: positivo é crédito da TransBeleze, negativo é
// da Rohan. Um ajuste também vira crédito ("TB passa a dever R$ 300" = a Rohan tem R$ 300
// para descontar do próximo repasse que fizer). Os casos dos critérios 3, 4 e 8 estão
// conferidos dos dois lados: docs/verificacoes/010-repasses-por-ordem-testes.sql e
// docs/verificacoes/010-repasses-por-ordem-verifica.mjs.

// Centavos com sinal: o `Math.round` sozinho arredonda -0,5 para cima, e aqui há negativos.
const centavos = (v) => (Math.sign(v) * Math.round(Math.abs(v) * 100)) / 100;

// Valor de uma linha de devido no sentido TB -> Rohan.
const comSinal = (linha) =>
  linha.devedora === "TransBeleze" ? Number(linha.valor) : -Number(linha.valor);

// Da mais antiga para a mais nova, como a função ordena para escolher a pagadora de um
// líquido zero, e como a tela lista "A repassar".
export const porRecebimento = (a, b) =>
  (a.recebida_em ?? "").localeCompare(b.recebida_em ?? "") || a.ordem_id - b.ordem_id;

export const somaLiquida = (linhas) => centavos(linhas.reduce((s, l) => s + comSinal(l), 0));

// `null` quando não há crédito; senão { empresa, valor }, valor sempre positivo.
export function creditoEntreEmpresas(pendentes, saldo) {
  const c = centavos(somaLiquida(pendentes) - Number(saldo ?? 0));
  if (Math.abs(c) < 0.005) return null;
  return c > 0 ? { empresa: "TransBeleze", valor: c } : { empresa: "Rohan", valor: -c };
}

// O que registrar um repasse com estas ordens significa. Espelha a função do banco:
// quem paga é a devedora do líquido (num líquido zero, a da ordem mais antiga); o crédito
// só conta se for de quem paga; o mínimo aceito é a soma menos esse crédito, nunca abaixo
// de zero. É o mínimo que vai no botão "Registrar repasse de R$ X".
export function repasseDaSelecao(selecionadas, credito) {
  if (!selecionadas.length) return null;
  const soma = somaLiquida(selecionadas);
  const maisAntiga = [...selecionadas].sort(porRecebimento)[0];
  const pagadora = soma > 0 ? "TransBeleze" : soma < 0 ? "Rohan" : maisAntiga.devedora;
  const total = Math.abs(soma);
  const creditoDaPagadora = credito?.empresa === pagadora ? credito.valor : 0;
  const creditoUsado = Math.min(total, creditoDaPagadora);
  return {
    pagadora,
    recebedora: outraEmpresa(pagadora),
    total,
    quantidade: selecionadas.length,
    creditoUsado,
    sobraDeCredito: centavos(creditoDaPagadora - creditoUsado),
    minimo: centavos(total - creditoUsado),
  };
}

const ordens = (n) => `${n} ${n === 1 ? "ordem" : "ordens"}`;

// O número grande do cabeçalho e a linha que explica a conta. Com pendências, é o mínimo de
// repassá-las todas — que é o saldo da spec 03 quando o crédito é de quem paga. Quando o
// crédito é da OUTRA empresa (um ajuste, ou uma antecipação excluída depois de usada), a
// dívida aparece somada, para o número continuar sendo o saldo.
export function faltaRepassar(pendentes, credito) {
  const r = repasseDaSelecao(pendentes, credito);
  if (!r) {
    return {
      frase: "Nada a repassar",
      conta: credito ? `Crédito da ${credito.empresa}: ${brl(credito.valor)}` : null,
    };
  }
  if (credito && credito.empresa !== r.pagadora) {
    return {
      frase: `${r.pagadora} deve ${brl(r.total + credito.valor)} à ${r.recebedora}`,
      conta: `${brl(r.total)} em ${ordens(r.quantidade)}, mais ${brl(credito.valor)} de crédito da ${credito.empresa}`,
    };
  }
  if (r.minimo === 0) {
    return {
      frase: "Nada a repassar",
      conta: `${brl(r.total)} em ${ordens(r.quantidade)}, cobertos pelo crédito da ${r.pagadora}`,
    };
  }
  return {
    frase: `${r.pagadora} deve ${brl(r.minimo)} à ${r.recebedora}`,
    conta: r.creditoUsado > 0
      ? `${brl(r.total)} em ${ordens(r.quantidade)}, menos ${brl(r.creditoUsado)} de crédito`
      : `${brl(r.total)} em ${ordens(r.quantidade)}`,
  };
}

// "hoje" no dia, nada no 1º e 2º dia, "há N dias" a partir do 3º (spec e protótipo).
export function idadeDoRecebimento(iso, hoje = new Date()) {
  if (!iso) return null;
  const meioDia = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const [a, m, d] = iso.split("-").map(Number);
  const dias = Math.round((meioDia(hoje) - Date.UTC(a, m - 1, d)) / 86400000);
  if (dias <= 0) return "hoje";
  if (dias < 3) return null;
  return `há ${dias} dias`;
}

// O mês para o qual a alíquota está sendo confirmada. A revisão costuma acontecer no fim do
// mês, para o mês que vem: depois do dia 20, é o seguinte (decisão da revisão do plano).
export function mesDaConfirmacao(hoje = new Date()) {
  const alvo = new Date(hoje.getFullYear(), hoje.getMonth() + (hoje.getDate() > 20 ? 1 : 0), 1);
  return alvo.toLocaleDateString("pt-BR", { month: "long" });
}

// Texto do aviso e do botão para as alíquotas vencidas. `todas` são as linhas da tabela,
// para saber se o aviso fala de uma empresa ou das duas.
export function avisoDeAliquota(vencidas, todas, hoje = new Date()) {
  if (!vencidas.length) return null;

  const pcts = vencidas.map((a) => comoPercentual(a.aliquota));
  const iguais = pcts.every((p) => p === pcts[0]);
  const maisAntiga = vencidas
    .map((a) => a.atualizada_em)
    .filter(Boolean)
    .sort()[0];
  const desde = maisAntiga
    ? new Date(maisAntiga).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })
    : null;

  let sujeito;
  if (vencidas.length === 1 && todas.length > 1) {
    sujeito = `A alíquota de repasse da ${vencidas[0].empresa} (${pcts[0]})`;
  } else if (iguais) {
    sujeito = `A alíquota de repasse (${pcts[0]} nas duas empresas)`;
  } else {
    sujeito = `A alíquota de repasse (${vencidas
      .map((a, i) => `${pcts[i]} na ${a.empresa}`)
      .join(" e ")})`;
  }

  const mes = mesDaConfirmacao(hoje);
  return {
    texto: `${sujeito} não é conferida ${desde ? `desde ${desde}` : "há muito tempo"}. Se continua a mesma, confirme; se mudou, atualize.`,
    botao: iguais ? `Confirmar ${pcts[0]} para ${mes}` : `Confirmar alíquotas para ${mes}`,
    empresas: vencidas.map((a) => a.empresa),
  };
}

// Quanto ainda resta de crédito em cada antecipação (repasse sem ordens). O crédito é um
// número só, global; aqui ele é atribuído às antecipações de quem o tem, da mais NOVA para a
// mais antiga — ou seja, o crédito é consumido na ordem em que foi feito. Antecipação da
// empresa que não tem crédito, ou que já foi consumida, fica com zero.
export function creditoRestantePorAntecipacao(antecipacoes, credito) {
  const restante = new Map();
  let sobra = credito?.valor ?? 0;
  const maisNovaPrimeiro = [...antecipacoes].sort(
    (a, b) => b.data.localeCompare(a.data) || b.id - a.id,
  );
  for (const m of maisNovaPrimeiro) {
    if (credito && m.de_empresa === credito.empresa && sobra > 0) {
      const aqui = Math.min(Number(m.valor), sobra);
      restante.set(m.id, centavos(aqui));
      sobra = centavos(sobra - aqui);
    } else {
      restante.set(m.id, 0);
    }
  }
  return restante;
}

const chaveDoMes = (iso) => iso.slice(0, 7);

export function nomeDoMes(chave, hoje = new Date()) {
  const [a, m] = chave.split("-").map(Number);
  const nome = new Date(a, m - 1, 1).toLocaleDateString("pt-BR", { month: "long" });
  const capitalizado = nome.charAt(0).toUpperCase() + nome.slice(1);
  return a === hoje.getFullYear() ? capitalizado : `${capitalizado} de ${a}`;
}

// O histórico agrupado por mês, do mais recente para o mais antigo. Por mês:
//   ordens e devido — ordens com devido recebidas no mês (pela data do recebimento);
//   repassado       — repasses do mês (pela data do repasse), antecipações incluídas;
//   pendente        — devido das ordens do mês que ainda não foram repassadas;
//   linhas          — repasses e ajustes do mês, do mais novo para o mais antigo, cada
//                     repasse com as ordens que quitou.
// Os totais são brutos (sem sinal), como no protótipo: o devido de um mês com ordens nos
// dois sentidos soma as duas direções. É o que o critério 10 compara com o banco.
export function historicoPorMes({ devidos, ordens: listaOrdens, movimentos, credito }) {
  const repassePorOrdem = new Map(listaOrdens.map((o) => [o.id, o.repasse_id ?? null]));
  const ordensPorRepasse = new Map();
  for (const d of devidos) {
    const rep = repassePorOrdem.get(d.ordem_id);
    if (rep == null) continue;
    if (!ordensPorRepasse.has(rep)) ordensPorRepasse.set(rep, []);
    ordensPorRepasse.get(rep).push(d);
  }

  const antecipacoes = movimentos.filter(
    (m) => m.tipo === "repasse" && !ordensPorRepasse.has(m.id),
  );
  const restante = creditoRestantePorAntecipacao(antecipacoes, credito);

  const meses = new Map();
  const mes = (chave) => {
    if (!meses.has(chave)) {
      meses.set(chave, { chave, ordens: 0, devido: 0, repassado: 0, pendente: 0, linhas: [] });
    }
    return meses.get(chave);
  };

  for (const d of devidos) {
    if (!d.recebida_em) continue;
    const g = mes(chaveDoMes(d.recebida_em));
    g.ordens += 1;
    g.devido += Number(d.valor);
    if (repassePorOrdem.get(d.ordem_id) == null) g.pendente += Number(d.valor);
  }

  for (const m of movimentos) {
    const g = mes(chaveDoMes(m.data));
    const valor = Number(m.valor);
    if (m.tipo === "ajuste") {
      g.linhas.push({ tipo: "ajuste", movimento: m, valor });
      continue;
    }
    g.repassado += valor;
    const quitadas = (ordensPorRepasse.get(m.id) ?? []).slice().sort(porRecebimento);
    if (!quitadas.length) {
      g.linhas.push({ tipo: "antecipacao", movimento: m, valor, restante: restante.get(m.id) ?? 0 });
    } else {
      g.linhas.push({
        tipo: valor === 0 ? "quitado_com_credito" : "repasse",
        movimento: m,
        valor,
        ordens: quitadas,
      });
    }
  }

  return [...meses.values()]
    .map((g) => ({
      ...g,
      devido: centavos(g.devido),
      repassado: centavos(g.repassado),
      pendente: centavos(g.pendente),
      linhas: g.linhas.sort(
        (a, b) => b.movimento.data.localeCompare(a.movimento.data) || b.movimento.id - a.movimento.id,
      ),
    }))
    .sort((a, b) => b.chave.localeCompare(a.chave));
}
