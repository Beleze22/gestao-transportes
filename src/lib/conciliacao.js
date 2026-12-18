// Regras da tela Conciliação (spec 06) que não dependem do React nem do banco.
//
// A regra de negócio de verdade (o que pode ser ligado a quê, Outros exige justificativa,
// campos do banco imutáveis) está nas travas da migration 011. Aqui só se ANTECIPA o que o
// banco vai dizer, para a tela oferecer as opções certas — quem recusa é ele, com TRV01.

import { brl, dataCurta } from "./formato.js";

// A ordem é a do resumo do mês e do Select de categoria.
export const GRUPOS = [
  "Receita da operação",
  "Custos da operação",
  "Entre empresas",
  "Retiradas",
  "Financiamentos e investimentos",
  "Outros",
];

export const SEM_EXPLICACAO = "Sem explicação";

// Distância máxima, em dias, entre a data do lançamento e a da ordem recebida ou da
// despesa, para ela ser sugerida no "Ligar a…" (spec 06).
export const DIAS_DE_TOLERANCIA = 5;

const NOMES_MES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

// "2026-12" -> "Dezembro de 2026"
export function rotuloMes(aaaamm) {
  const [a, m] = aaaamm.split("-").map(Number);
  return `${NOMES_MES[m - 1]} de ${a}`;
}

// Do mês atual até o do início do espelho, do mais novo para o mais antigo. Sem início
// (antes da migration 011), só o mês atual.
export function mesesDoEspelho(inicioISO, hojeISO) {
  const fim = hojeISO.slice(0, 7);
  const inicio = (inicioISO ?? hojeISO).slice(0, 7);
  const meses = [];
  let [a, m] = fim.split("-").map(Number);
  for (;;) {
    const atual = `${a}-${String(m).padStart(2, "0")}`;
    meses.push({ valor: atual, rotulo: rotuloMes(atual) });
    if (atual <= inicio) break;
    m -= 1;
    if (m === 0) {
      m = 12;
      a -= 1;
    }
  }
  return meses;
}

// Primeiro e último dia do mês, para o filtro da consulta.
export function intervaloDoMes(aaaamm) {
  const [a, m] = aaaamm.split("-").map(Number);
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return [`${aaaamm}-01`, `${aaaamm}-${String(ultimo).padStart(2, "0")}`];
}

// O Select agrupado. Categoria desativada some, a não ser a que o lançamento já usa —
// senão o Select abriria em branco numa linha antiga.
export function categoriasPorGrupo(categorias, idAtual = null) {
  return GRUPOS.map((grupo) => ({
    grupo,
    itens: categorias
      .filter((c) => c.grupo === grupo && (c.ativa || c.id === idAtual))
      .sort((x, y) => x.ordem - y.ordem || x.nome.localeCompare(y.nome)),
  })).filter((g) => g.itens.length > 0);
}

export const exigeJustificativa = (categoria) => categoria?.grupo === "Outros";

// O cartão do resumo, a partir das linhas de `extrato_resumo_mensal` de um mês. `numeric`
// pode chegar como string no JSON, daí o Number().
export function resumoDoMes(linhas) {
  const porGrupo = Object.fromEntries([...GRUPOS, SEM_EXPLICACAO].map((g) => [g, 0]));
  for (const l of linhas) porGrupo[l.grupo] = (porGrupo[l.grupo] ?? 0) + Number(l.total);
  const receita = porGrupo["Receita da operação"];
  const custos = porGrupo["Custos da operação"];
  return {
    receita,
    custos,
    resultado: receita + custos,
    entreEmpresas: porGrupo["Entre empresas"],
    retiradas: porGrupo["Retiradas"],
    financiamentos: porGrupo["Financiamentos e investimentos"],
    outros: porGrupo["Outros"],
    semExplicacao: porGrupo[SEM_EXPLICACAO],
    // A soma de tudo é a variação do saldo no mês (critério 8).
    variacao: Object.values(porGrupo).reduce((s, v) => s + v, 0),
  };
}

// Para o cabeçalho: quantas linhas faltam explicar e quanto elas movimentam. Entradas e
// saídas vão separadas: somadas, uma anularia a outra e o número não diria nada.
export function pendenciasDoExtrato(valores) {
  let entradas = 0;
  let saidas = 0;
  for (const v of valores) {
    const n = Number(v);
    if (n > 0) entradas += n;
    else saidas -= n;
  }
  return { quantidade: valores.length, entradas, saidas };
}

// "Usar nos outros": a faixa de valor sugerida em volta da linha que acabou de ganhar
// categoria, da metade ao dobro, em reais inteiros. A mesma contraparte costuma ter
// lançamentos de naturezas diferentes em faixas diferentes (o motorista recebe ~R$ 400 de
// combustível e mais de R$ 1.000 de pagamento), e a faixa separa um do outro. É só o ponto
// de partida: o diálogo deixa editar e desmarcar linha a linha.
export function faixaSugerida(valor) {
  const v = Math.abs(Number(valor));
  return { de: Math.floor(v / 2), ate: Math.ceil(v * 2) };
}

// Valor digitado num campo de faixa: "1.200", "1.200,50", "R$ 350" ou "350.5". Vazio quer
// dizer "sem limite" e volta null; texto que não é número volta NaN, para a tela avisar.
export function valorDigitado(texto) {
  let s = String(texto ?? "").replace(/[^\d,.]/g, "");
  if (s === "") return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

// Para preencher o campo: 200 vira "200,00".
export const valorParaCampo = (v) =>
  v == null ? "" : v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// O valor (em módulo: saída é negativa no banco) está dentro da faixa? Limite null não
// limita.
export function naFaixa(valor, de, ate) {
  const v = Math.abs(Number(valor));
  return (de == null || v >= de) && (ate == null || v <= ate);
}

// Diferença da conferência de saldo que merece aviso. Abaixo de meio centavo é
// arredondamento.
export const conferenciaNaoBate = (conferencia) =>
  conferencia?.saldo_banco != null && Math.abs(Number(conferencia.diferenca)) >= 0.005;

export function fraseConferencia(conferencia) {
  const d = Number(conferencia.diferenca);
  const lado = d > 0 ? "acima" : "abaixo";
  return `A soma do extrato está ${brl(Math.abs(d))} ${lado} do saldo do Inter: falta ou sobra lançamento. Sincronize de novo; se a diferença continuar, avise.`;
}

// --- Vínculos ---------------------------------------------------------------------------

const centavos = (v) => Math.round(Number(v) * 100);
const distanciaEmDias = (a, b) =>
  Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000;

const rotuloMovimento = (m) =>
  `${m.tipo === "ajuste" ? "Ajuste" : "Repasse"} de ${dataCurta(m.data)}: ${m.de_empresa} → ${m.para_empresa}`;

// Candidatos do "Ligar a…", pela regra da spec, sem IA:
//   entrada — ordens recebidas na conta da empresa, com o mesmo valor e recebidas a até 5
//             dias; e movimentos que chegam à empresa, do mesmo valor e data;
//   saída   — despesas com o mesmo valor e data a até 5 dias; e movimentos que saem da
//             empresa, do mesmo valor e data.
// O movimento na entrada não está escrito na spec, mas é o que a trava da 011 aceita (o
// repasse da TransBeleze que chega à Rohan); sem ele, essa entrada não teria como ser ligada.
export function candidatosDeVinculo(lancamento, { ordens, resumoOrdens, despesas, movimentos }) {
  const valor = centavos(lancamento.valor);
  const candidatos = [];

  if (valor > 0) {
    for (const o of ordens) {
      if (o.legado || o.status !== "recebida" || !o.recebida_em) continue;
      if (o.empresa_recebedora !== lancamento.empresa) continue;
      const total = resumoOrdens[o.id]?.total;
      if (total == null || centavos(total) !== valor) continue;
      const dias = distanciaEmDias(o.recebida_em, lancamento.data);
      if (dias > DIAS_DE_TOLERANCIA) continue;
      candidatos.push({
        tipo: "ordem",
        id: o.id,
        rotulo: `Ordem #${o.id}`,
        detalhe: `${o.clientes?.nome ?? "Cliente"} · recebida em ${dataCurta(o.recebida_em)} · ${brl(total)}`,
        dias,
      });
    }
  } else {
    for (const d of despesas) {
      if (centavos(d.valor) !== -valor) continue;
      const dias = distanciaEmDias(d.data, lancamento.data);
      if (dias > DIAS_DE_TOLERANCIA) continue;
      candidatos.push({
        tipo: "despesa",
        id: d.id,
        rotulo: `Despesa de ${dataCurta(d.data)}`,
        detalhe: [d.categoriasdespesas?.categoria, d.descricao, d.empresa, brl(d.valor)]
          .filter(Boolean).join(" · "),
        dias,
      });
    }
  }

  for (const m of movimentos) {
    if (centavos(m.valor) !== Math.abs(valor) || m.data !== lancamento.data) continue;
    const direcaoCerta = valor > 0
      ? m.para_empresa === lancamento.empresa
      : m.de_empresa === lancamento.empresa;
    if (!direcaoCerta) continue;
    candidatos.push({
      tipo: "movimento",
      id: m.id,
      rotulo: rotuloMovimento(m),
      detalhe: [m.observacao, brl(m.valor)].filter(Boolean).join(" · "),
      dias: 0,
    });
  }

  return candidatos.sort((a, b) => a.dias - b.dias);
}

// "Buscar a ordem pelo número": acha a ordem mesmo com valor ou data diferentes (boleto
// pago com juros, por exemplo), mas diz quando a trava vai recusar.
export function ordemPorNumero(texto, lancamento, { ordens, resumoOrdens }) {
  const numero = Number(String(texto).replace(/\D/g, ""));
  if (!numero) return { erro: "Digite o número da ordem." };
  if (Number(lancamento.valor) < 0) {
    return { erro: "Só entrada de dinheiro pode ser ligada a uma ordem. Este lançamento é uma saída." };
  }
  const o = ordens.find((x) => x.id === numero);
  if (!o) return { erro: `A ordem #${numero} não existe.` };
  if (o.status !== "recebida") {
    return { erro: `A ordem #${numero} está ${o.status}. Registre o recebimento dela primeiro.` };
  }
  const total = resumoOrdens[o.id]?.total;
  return {
    candidato: {
      tipo: "ordem",
      id: o.id,
      rotulo: `Ordem #${o.id}`,
      detalhe: [
        o.clientes?.nome,
        o.recebida_em && `recebida em ${dataCurta(o.recebida_em)}`,
        total != null && brl(total),
      ].filter(Boolean).join(" · "),
    },
  };
}

// Campos do update: um vínculo só, os outros dois vazios. A trava recusa dois de uma vez.
export function camposDoVinculo(candidato) {
  return {
    ordem_id: candidato?.tipo === "ordem" ? candidato.id : null,
    despesa_id: candidato?.tipo === "despesa" ? candidato.id : null,
    movimento_id: candidato?.tipo === "movimento" ? candidato.id : null,
  };
}

// O vínculo atual, como texto para a linha. Sem o registro na memória (despesa de outro
// mês, por exemplo), mostra só o tipo e o número.
export function descreverVinculo(lancamento, { despesas, movimentos }) {
  if (lancamento.ordem_id) {
    return { texto: `Ordem #${lancamento.ordem_id}`, rota: `/financeiro/ordens/${lancamento.ordem_id}` };
  }
  if (lancamento.despesa_id) {
    const d = despesas.find((x) => x.id === lancamento.despesa_id);
    return { texto: d ? `Despesa de ${dataCurta(d.data)}` : `Despesa #${lancamento.despesa_id}` };
  }
  if (lancamento.movimento_id) {
    const m = movimentos.find((x) => x.id === lancamento.movimento_id);
    return {
      texto: m ? `${m.tipo === "ajuste" ? "Ajuste" : "Repasse"} de ${dataCurta(m.data)}` : `Movimento #${lancamento.movimento_id}`,
      rota: "/financeiro/entre-empresas",
    };
  }
  return null;
}

// Quem aparece na linha: a contraparte, ou a descrição do banco quando o Inter não manda
// contraparte (tarifas, por exemplo).
export const nomeDaLinha = (l) => l.contraparte ?? l.descricao_banco ?? l.tipo_banco;
