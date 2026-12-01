import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ChevronDown, ChevronRight, Ellipsis } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { nomeDoMes } from "@/lib/repasse";
import { brl, dataCurta } from "@/lib/formato";

// Quantos repasses um mês aberto mostra antes do "Mostrar mais" (spec).
const POR_MES = 6;

const mesAtual = () => {
  const hoje = new Date();
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`;
};

// O histórico, um cartão por mês, do mais recente para o mais antigo. `meses` vem de
// `historicoPorMes` (lib/repasse.js). O mês atual abre sozinho; os anteriores, recolhidos.
//
// `destaque` é o id de um repasse vindo do link "Repassada em dd/mm" do detalhe da ordem:
// o mês dele abre, a lista mostra tudo e a linha é trazida para a tela.
export default function HistoricoRepasses({ meses, destaque, onLancarAjuste, onEditar, onExcluir }) {
  const mesDoDestaque = destaque
    ? meses.find((g) => g.linhas.some((l) => l.movimento.id === destaque))?.chave
    : null;

  const [abertos, setAbertos] = useState(
    () => new Set([mesAtual(), mesDoDestaque].filter(Boolean)),
  );
  const [completos, setCompletos] = useState(() => new Set([mesDoDestaque].filter(Boolean)));

  useEffect(() => {
    if (!destaque) return;
    document.getElementById(`repasse-${destaque}`)?.scrollIntoView({ block: "center" });
  }, [destaque]);

  const alternar = (setter, chave) =>
    setter((prev) => {
      const proximo = new Set(prev);
      if (proximo.has(chave)) proximo.delete(chave);
      else proximo.add(chave);
      return proximo;
    });

  return (
    <section aria-labelledby="titulo-historico">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="titulo-historico" className="text-base font-semibold">Histórico</h2>
        <Button type="button" variant="link" className="h-auto min-h-11 px-0 text-[13px]" onClick={onLancarAjuste}>
          Lançar ajuste
        </Button>
      </div>

      {meses.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">
          Nenhum repasse ainda. As ordens aparecem em A repassar quando uma ordem com viagens
          das duas transportadoras é recebida.
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {meses.map((g) => {
            const aberto = abertos.has(g.chave);
            const visiveis = completos.has(g.chave) ? g.linhas : g.linhas.slice(0, POR_MES);
            const escondidas = g.linhas.length - visiveis.length;
            const nome = nomeDoMes(g.chave);

            return (
              <Card key={g.chave} className="overflow-hidden">
                <button
                  type="button"
                  onClick={() => alternar(setAbertos, g.chave)}
                  aria-expanded={aberto}
                  className="flex w-full flex-col gap-2 px-4 py-4 text-left hover:bg-secondary/50 md:flex-row md:items-center md:justify-between md:px-5">
                  <span className="flex items-center gap-3">
                    {aberto ? (
                      <ChevronDown aria-hidden="true" className="size-5 flex-none text-muted-foreground" />
                    ) : (
                      <ChevronRight aria-hidden="true" className="size-5 flex-none text-muted-foreground" />
                    )}
                    <span className="text-[15px] font-semibold">{nome}</span>
                    <span className="text-[13px] text-muted-foreground">
                      {g.ordens} {g.ordens === 1 ? "ordem" : "ordens"}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-6 gap-y-1 pl-8 text-sm tabular-nums md:pl-0">
                    <span className="text-muted-foreground">Devido {brl(g.devido)}</span>
                    <span className="text-muted-foreground">Repassado {brl(g.repassado)}</span>
                    {g.pendente > 0 ? (
                      <span className="font-semibold text-empresa-tb-foreground">
                        Pendente {brl(g.pendente)}
                      </span>
                    ) : (
                      <span className="rounded-full bg-status-recebida px-2.5 py-0.5 text-xs font-semibold text-status-recebida-foreground">
                        Tudo repassado
                      </span>
                    )}
                  </span>
                </button>

                {aberto && (
                  <div className="border-t">
                    {g.linhas.length === 0 ? (
                      <p className="px-4 py-3 text-sm text-muted-foreground md:px-5">
                        Nenhum repasse com data em {nome.toLowerCase()}.
                      </p>
                    ) : (
                      <ul>
                        {visiveis.map((l) => (
                          <LinhaDoHistorico
                            key={l.movimento.id}
                            linha={l}
                            destacada={l.movimento.id === destaque}
                            onEditar={() => onEditar(l)}
                            onExcluir={() => onExcluir(l)}
                          />
                        ))}
                      </ul>
                    )}
                    {escondidas > 0 && (
                      <div className="border-t px-4 md:px-5">
                        <Button
                          type="button"
                          variant="link"
                          className="h-auto min-h-11 px-0 text-[13px]"
                          onClick={() => alternar(setCompletos, g.chave)}>
                          Mostrar mais {escondidas} {escondidas === 1 ? "lançamento" : "lançamentos"} de{" "}
                          {nome.toLowerCase()}
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}

const ROTULO = {
  repasse: "Repasse",
  quitado_com_credito: "Quitado com crédito",
  antecipacao: "Antecipação",
  ajuste: "Ajuste",
};

function LinhaDoHistorico({ linha, destacada, onEditar, onExcluir }) {
  const m = linha.movimento;
  const rotulo = ROTULO[linha.tipo];

  return (
    <li
      id={`repasse-${m.id}`}
      className={`grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-start gap-x-3 gap-y-1 border-b px-4 py-3 text-sm last:border-b-0 md:grid-cols-[80px_190px_minmax(0,1fr)_130px_auto] md:gap-x-4 md:px-5 ${
        destacada ? "bg-aviso" : ""
      }`}>
      {/* Ordem no DOM = ordem de leitura (data, tipo, detalhe, valor, ações). No celular o
          detalhe desce para uma segunda linha, de largura inteira. */}
      <span className="col-start-1 row-start-1 tabular-nums">{dataCurta(m.data)}</span>

      <span className="col-start-2 row-start-1 min-w-0">
        <span className="font-semibold">{rotulo}</span>
        <span className="block text-xs text-muted-foreground">
          {linha.tipo === "ajuste"
            ? `${m.de_empresa} passa a dever à ${m.para_empresa}`
            : `da ${m.de_empresa} para a ${m.para_empresa}`}
        </span>
      </span>

      <span className="col-span-4 row-start-2 min-w-0 text-muted-foreground md:col-span-1 md:col-start-3 md:row-start-1">
        <Detalhe linha={linha} />
      </span>

      <span className="col-start-3 row-start-1 text-right font-medium tabular-nums md:col-start-4">
        {brl(linha.valor)}
      </span>

      <span className="col-start-4 row-start-1 -my-2 md:col-start-5">
        {/* `modal={false}`: o menu abre um Dialog (editar, excluir). Com os dois modais, o
            Radix pode deixar o body preso com pointer-events: none ao fechar — o mesmo
            problema descrito em ModalConfirmacao.jsx. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 md:size-9"
              aria-label={`Ações: ${rotulo.toLowerCase()} de ${dataCurta(m.data)}, ${brl(linha.valor)}`}>
              <Ellipsis aria-hidden="true" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onEditar}>Editar</DropdownMenuItem>
            <DropdownMenuItem onSelect={onExcluir} className="text-destructive focus:text-destructive">
              Excluir
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </li>
  );
}

function Detalhe({ linha }) {
  const obs = linha.movimento.observacao;
  let principal;

  if (linha.ordens?.length) {
    principal = (
      <span className="block">
        {linha.ordens.map((o) => (
          <span key={o.ordem_id} className="block">
            <Link
              to={`/financeiro/ordens/${o.ordem_id}`}
              className="font-medium text-foreground underline-offset-4 hover:underline">
              #{o.ordem_id}
            </Link>{" "}
            {o.cliente ?? "sem cliente"}, <span className="tabular-nums">{brl(Number(o.valor))}</span>
            {/* Numa seleção com ordens nos dois sentidos, a que vai contra o repasse é dita. */}
            {o.devedora !== linha.movimento.de_empresa && (
              <span> ({o.devedora} devia à {o.credora})</span>
            )}
          </span>
        ))}
      </span>
    );
  } else if (linha.tipo === "antecipacao") {
    const valor = Number(linha.movimento.valor);
    principal =
      linha.restante >= valor
        ? "Ainda não aplicada a nenhuma ordem"
        : linha.restante > 0
          ? `Resta ${brl(linha.restante)} de crédito`
          : "Crédito já usado";
  }

  return (
    <>
      {principal}
      {obs && <span className="block text-xs">{obs}</span>}
    </>
  );
}
