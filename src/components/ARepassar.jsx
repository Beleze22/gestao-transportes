import { useState } from "react";
import { Link } from "react-router";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { comoPercentual, idadeDoRecebimento, repasseDaSelecao } from "@/lib/repasse";
import { brl, dataCurta } from "@/lib/formato";

// As ordens recebidas que ainda não foram repassadas, da mais antiga para a mais nova, com
// seleção e o botão de registrar. Fica sempre no topo da tela: é o que precisa de ação.
//
// A seleção guarda as DESMARCADAS, e não as marcadas: a spec quer todas marcadas por padrão,
// e assim uma ordem que chega depois (outro gerente recebeu uma ordem) já entra marcada.
export default function ARepassar({ pendentes, credito, origemDoCredito, onRegistrar, onAntecipar }) {
  const [desmarcadas, setDesmarcadas] = useState(() => new Set());

  const selecionadas = pendentes.filter((p) => !desmarcadas.has(p.ordem_id));
  const resumo = repasseDaSelecao(selecionadas, credito);
  const todas = selecionadas.length === pendentes.length;

  const alternar = (ordemId) =>
    setDesmarcadas((prev) => {
      const proximo = new Set(prev);
      if (proximo.has(ordemId)) proximo.delete(ordemId);
      else proximo.add(ordemId);
      return proximo;
    });

  const alternarTodas = () =>
    setDesmarcadas(todas ? new Set(pendentes.map((p) => p.ordem_id)) : new Set());

  // Depois de registrar, as ordens quitadas saem da lista; o que estava desmarcado continua.
  const registrar = () => onRegistrar(selecionadas, resumo);

  return (
    <section aria-labelledby="titulo-a-repassar" className="mb-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="titulo-a-repassar" className="text-base font-semibold">A repassar</h2>
        {credito && (
          <p className="flex flex-wrap items-center gap-2.5 text-[13px]">
            <span className="rounded-full bg-status-recebida px-2.5 py-0.5 font-semibold tabular-nums text-status-recebida-foreground">
              Crédito da {credito.empresa}: {brl(credito.valor)}
            </span>
            {origemDoCredito && (
              <span className="text-muted-foreground">antecipação de {dataCurta(origemDoCredito)}</span>
            )}
          </p>
        )}
      </div>

      <Card className="overflow-hidden">
        {pendentes.length === 0 ? (
          <p className="px-4 py-8 text-center text-muted-foreground md:px-5">
            Nada a repassar.
            {credito && ` A ${credito.empresa} tem ${brl(credito.valor)} de crédito para os próximos repasses.`}
          </p>
        ) : (
          <>
            {/* Computador: tabela. */}
            <div className="hidden md:block">
              <Table>
                <TableHeader className="bg-secondary">
                  <TableRow>
                    <TableHead className="w-12 pl-5">
                      <input
                        type="checkbox"
                        className="size-4 accent-brand-gold"
                        aria-label="Selecionar todas as ordens"
                        checked={todas}
                        onChange={alternarTodas}
                      />
                    </TableHead>
                    <TableHead className="text-xs">Recebida</TableHead>
                    <TableHead className="text-xs">Ordem</TableHead>
                    <TableHead className="text-xs">Como foi calculado</TableHead>
                    <TableHead className="text-xs">Quem deve</TableHead>
                    <TableHead className="pr-5 text-right text-xs">Valor</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pendentes.map((p) => (
                    <TableRow key={p.ordem_id}>
                      <TableCell className="pl-5">
                        <input
                          type="checkbox"
                          className="size-4 accent-brand-gold"
                          aria-label={`Selecionar ordem ${p.ordem_id}`}
                          checked={!desmarcadas.has(p.ordem_id)}
                          onChange={() => alternar(p.ordem_id)}
                        />
                      </TableCell>
                      <TableCell className="tabular-nums">
                        <DataComIdade iso={p.recebida_em} />
                      </TableCell>
                      <TableCell>
                        <LinkOrdem pendente={p} />
                      </TableCell>
                      <TableCell className="text-muted-foreground">{comoFoiCalculado(p)}</TableCell>
                      <TableCell>
                        <Direcao de={p.devedora} para={p.credora} />
                      </TableCell>
                      <TableCell className="pr-5 text-right tabular-nums">{brl(Number(p.valor))}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            {/* Celular: um cartão por ordem. Sai "como foi calculado"; ficam data, ordem e
                cliente, direção, valor e a seleção (docs/design.md). O rótulo inteiro é a
                área de toque da caixa. */}
            <div className="md:hidden">
              <label className="flex min-h-12 items-center gap-3 border-b bg-secondary px-4 text-sm font-medium">
                <input
                  type="checkbox"
                  className="size-5 accent-brand-gold"
                  checked={todas}
                  onChange={alternarTodas}
                />
                Selecionar todas
              </label>
              <ul>
                {pendentes.map((p) => (
                  <li key={p.ordem_id} className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-5 flex-none accent-brand-gold"
                      aria-label={`Selecionar ordem ${p.ordem_id}`}
                      checked={!desmarcadas.has(p.ordem_id)}
                      onChange={() => alternar(p.ordem_id)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <LinkOrdem pendente={p} />
                        <span className="flex-none font-semibold tabular-nums">{brl(Number(p.valor))}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap justify-between gap-x-3 text-sm text-muted-foreground">
                        <span className="tabular-nums"><DataComIdade iso={p.recebida_em} /></span>
                        <Direcao de={p.devedora} para={p.credora} />
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}

        {/* Rodapé: o resumo da seleção e as ações. "Registrar antecipação" aparece também sem
            pendências — é justamente quando ela mais acontece. */}
        <div className="flex flex-col gap-3 border-t bg-secondary/40 px-4 py-3.5 md:flex-row md:items-center md:justify-between md:px-5">
          <ResumoDaSelecao resumo={resumo} haPendentes={pendentes.length > 0} />
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="button" variant="outline" className="min-h-11" onClick={onAntecipar}>
              Registrar antecipação
            </Button>
            {pendentes.length > 0 && (
              <Button type="button" className="min-h-11" disabled={!resumo} onClick={registrar}>
                {resumo ? `Registrar repasse de ${brl(resumo.minimo)}` : "Marque uma ordem"}
              </Button>
            )}
          </div>
        </div>
      </Card>
    </section>
  );
}

function ResumoDaSelecao({ resumo, haPendentes }) {
  if (!haPendentes) {
    return (
      <p className="text-sm text-muted-foreground">
        Antecipação é um repasse feito antes de a ordem ser recebida. Ela vira crédito e é
        descontada no próximo repasse.
      </p>
    );
  }
  if (!resumo) {
    return <p className="text-sm text-muted-foreground">Nenhuma ordem marcada.</p>;
  }

  let explicacao = null;
  if (resumo.minimo === 0 && resumo.creditoUsado > 0) {
    explicacao = `O crédito da ${resumo.pagadora} cobre a seleção: nenhum dinheiro sai${
      resumo.sobraDeCredito > 0 ? `, e sobram ${brl(resumo.sobraDeCredito)} de crédito` : ""
    }.`;
  } else if (resumo.creditoUsado > 0) {
    explicacao = `Usa os ${brl(resumo.creditoUsado)} de crédito e repassa o restante.`;
  }

  return (
    <p className="text-sm leading-relaxed text-foreground/80 tabular-nums">
      {resumo.quantidade} {resumo.quantidade === 1 ? "selecionada" : "selecionadas"},{" "}
      {brl(resumo.total)}: {resumo.pagadora} repassa à {resumo.recebedora}
      {explicacao && (
        <span className="block text-[13px] text-muted-foreground">{explicacao}</span>
      )}
    </p>
  );
}

function DataComIdade({ iso }) {
  const idade = idadeDoRecebimento(iso);
  return (
    <>
      {dataCurta(iso)}
      {idade && <span className="ml-1.5 text-[13px] text-muted-foreground">{idade}</span>}
    </>
  );
}

function LinkOrdem({ pendente }) {
  return (
    <span className="min-w-0">
      <Link
        to={`/financeiro/ordens/${pendente.ordem_id}`}
        className="font-semibold underline-offset-4 hover:underline">
        #{pendente.ordem_id}
      </Link>{" "}
      {pendente.cliente ?? "sem cliente"}
    </span>
  );
}

// Seta para o olho, frase para o leitor de tela: a direção nunca é só um símbolo.
function Direcao({ de, para }) {
  return (
    <span>
      <span aria-hidden="true">{de} → {para}</span>
      <span className="sr-only">{de} deve à {para}</span>
    </span>
  );
}

function comoFoiCalculado(p) {
  if (!p.com_nota) return `Sem nota, caiu na ${p.devedora}`;
  return `Nota da ${p.empresa_nota}, ${comoPercentual(p.aliquota)}, caiu na ${p.devedora}`;
}
