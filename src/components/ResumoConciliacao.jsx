import { Card } from "@/components/ui/card";
import { brl } from "@/lib/formato";

// O cartão do resumo do mês (spec 06), lido de `extrato_resumo_mensal`. Com o mês todo
// explicado, "Resultado da operação", "Retiradas" e "Variação do saldo" respondem se a
// empresa aguenta uma retirada fixa.
//
// "Sem explicação" ganha o destaque de pendência (docs/design.md) enquanto não for zero:
// o resumo só é confiável quando ele zera.
export default function ResumoConciliacao({ resumo }) {
  const itens = [
    { rotulo: "Receita da operação", valor: resumo.receita },
    { rotulo: "Custos da operação", valor: resumo.custos },
    { rotulo: "Resultado da operação", valor: resumo.resultado, forte: true },
    { rotulo: "Entre empresas", valor: resumo.entreEmpresas },
    { rotulo: "Retiradas", valor: resumo.retiradas },
    { rotulo: "Financiamentos e investimentos", valor: resumo.financiamentos },
    { rotulo: "Outros", valor: resumo.outros },
    { rotulo: "Sem explicação", valor: resumo.semExplicacao, pendencia: resumo.semExplicacao !== 0 },
    { rotulo: "Variação do saldo", valor: resumo.variacao, forte: true },
  ];

  // Nove itens não fecham a grade de 2 nem a de 5 colunas: o último ("Variação do saldo")
  // ocupa duas colunas nelas, para não sobrar uma casa vazia no fim.
  return (
    <Card className="mb-5 overflow-hidden">
      <dl className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3 lg:grid-cols-5">
        {itens.map((i) => (
          <div
            key={i.rotulo}
            className={`px-4 py-3 last:col-span-2 sm:last:col-span-1 lg:last:col-span-2 ${i.pendencia ? "bg-aviso text-aviso-foreground" : "bg-card"}`}>
            <dt className={`text-xs ${i.pendencia ? "" : "text-muted-foreground"}`}>{i.rotulo}</dt>
            <dd
              className={`mt-0.5 tabular-nums ${i.forte ? "text-base font-bold" : "font-semibold"} ${
                i.valor < 0 && !i.pendencia ? "text-despesa" : ""
              }`}>
              {brl(i.valor)}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
