import { useMemo, useState } from "react";
import { useOutletContext } from "react-router";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import CabecalhoFinanceiro from "@/components/CabecalhoFinanceiro";
import ResumoConciliacao from "@/components/ResumoConciliacao";
import LancamentosExtrato from "@/components/LancamentosExtrato";
import ModalJustificativa from "@/components/ModalJustificativa";
import ModalUsarNosOutros from "@/components/ModalUsarNosOutros";
import ModalVincularLancamento from "@/components/ModalVincularLancamento";
import useConciliacao from "@/hooks/useConciliacao";
import { brl, dataBR } from "@/lib/formato";
import { hojeISO } from "@/lib/campos";
import {
  camposDoVinculo, conferenciaNaoBate, descreverVinculo, exigeJustificativa,
  fraseConferencia, mesesDoEspelho, pendenciasDoExtrato, resumoDoMes,
} from "@/lib/conciliacao";

const FILTROS = [
  { valor: "sem", rotulo: "Sem explicação" },
  { valor: "todas", rotulo: "Todas" },
];

// "17/12 às 07:00", no fuso de quem olha (o mesmo de Brasília, para os gerentes).
const momento = (iso) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
};

// Conciliação (spec 06): o extrato da conta da Rohan no Inter, com a explicação de cada
// entrada e saída. As linhas chegam pela Edge Function `sincronizar-extrato` (botão daqui e
// pg_cron diário); a tela só explica — categoria, justificativa e vínculo.
export default function Conciliacao() {
  const ctx = useOutletContext();
  const hoje = hojeISO();
  const [mes, setMes] = useState(hoje.slice(0, 7));
  const [filtro, setFiltro] = useState("sem");
  // Linhas explicadas nesta visita continuam na lista "Sem explicação" até trocar o mês ou
  // o filtro: sumir no meio da edição (com a justificativa ainda por escrever) confunde.
  const [explicadasAgora, setExplicadasAgora] = useState(() => new Set());
  const [salvandoId, setSalvandoId] = useState(null);
  // { tipo: 'justificativa', lancamento, categoria? } | { tipo: 'vinculo', lancamento }
  // | { tipo: 'outros', proposta }
  const [modal, setModal] = useState(null);

  const c = useConciliacao(mes, ctx.atualizarContadorConciliacao);

  const meses = useMemo(
    () => mesesDoEspelho(c.conferencia?.extrato_inicio, hoje),
    [c.conferencia?.extrato_inicio, hoje],
  );
  const resumo = useMemo(() => resumoDoMes(c.resumo), [c.resumo]);
  const pendentes = useMemo(() => pendenciasDoExtrato(c.valoresPendentes), [c.valoresPendentes]);

  const visiveis = useMemo(
    () => (filtro === "todas"
      ? c.lancamentos
      : c.lancamentos.filter((l) => !l.categoria_id || explicadasAgora.has(l.id))),
    [c.lancamentos, filtro, explicadasAgora],
  );

  const dadosDeVinculo = useMemo(
    () => ({
      ordens: ctx.listaOrdens,
      resumoOrdens: ctx.resumoOrdens,
      despesas: ctx.listaDespesas,
      movimentos: ctx.movimentos,
    }),
    [ctx.listaOrdens, ctx.resumoOrdens, ctx.listaDespesas, ctx.movimentos],
  );
  const vinculoDe = (l) => descreverVinculo(l, dadosDeVinculo);

  const trocarMes = (v) => {
    setMes(v);
    setExplicadasAgora(new Set());
  };
  const trocarFiltro = (v) => {
    setFiltro(v);
    setExplicadasAgora(new Set());
  };

  // Toda gravação passa por aqui: trava a linha, mostra o erro do banco (TRV01, já escrito
  // para a tela) e mantém a linha visível no filtro "Sem explicação".
  const gravar = async (lancamento, campos) => {
    setSalvandoId(lancamento.id);
    try {
      const salvo = await c.salvar(lancamento.id, campos);
      setExplicadasAgora((prev) => new Set(prev).add(lancamento.id));
      return salvo;
    } catch (err) {
      toast.error(err.message);
      return null;
    } finally {
      setSalvandoId(null);
    }
  };

  // Depois de dar categoria a uma linha, oferece a mesma categoria às outras linhas sem
  // explicação da mesma contraparte. Em Outros não oferece: cada uma precisa da própria
  // justificativa, e o banco recusaria o lote.
  const proporNosOutros = async (lancamento, categoria) => {
    if (!categoria || exigeJustificativa(categoria) || !lancamento.contraparte) return;
    try {
      const linhas = await c.outrasSemExplicacao(lancamento);
      if (linhas.length) {
        setModal({
          tipo: "outros",
          proposta: { categoria, contraparte: lancamento.contraparte, valorBase: lancamento.valor, linhas },
        });
      }
    } catch (err) {
      toast.error(err.message);
    }
  };

  const onCategoria = async (lancamento, categoriaId) => {
    const categoria = c.categorias.find((x) => x.id === categoriaId) ?? null;
    if (exigeJustificativa(categoria) && !lancamento.justificativa) {
      setModal({ tipo: "justificativa", lancamento, categoria });
      return;
    }
    const salvo = await gravar(lancamento, { categoria_id: categoriaId });
    if (salvo) await proporNosOutros(salvo, categoria);
  };

  const onSalvarJustificativa = async (texto) => {
    const { lancamento, categoria } = modal;
    const campos = categoria ? { categoria_id: categoria.id, justificativa: texto } : { justificativa: texto };
    const salvo = await gravar(lancamento, campos);
    if (salvo) setModal(null);
  };

  const onEscolherVinculo = async (candidato) => {
    const salvo = await gravar(modal.lancamento, camposDoVinculo(candidato));
    if (salvo) {
      setModal(null);
      toast.success(candidato ? `Ligado a ${candidato.rotulo}.` : "Vínculo retirado.");
    }
  };

  // `ids` são as linhas que ficaram marcadas no diálogo, dentro da faixa de valor.
  const onUsarNosOutros = async (ids) => {
    const { categoria } = modal.proposta;
    try {
      const alteradas = await c.usarNosOutros(ids, categoria.id);
      setModal(null);
      // Se alguém explicou uma das linhas no meio-tempo, ela não foi sobrescrita: o número
      // muda, e a tela diz.
      toast.success(
        alteradas === ids.length
          ? `${categoria.nome} aplicada em ${alteradas} ${alteradas === 1 ? "lançamento" : "lançamentos"}.`
          : `${categoria.nome} aplicada em ${alteradas} de ${ids.length}: os outros já tinham categoria.`,
      );
    } catch (err) {
      toast.error(err.message);
    }
  };

  const sincronizar = async () => {
    try {
      const r = await c.sincronizar();
      toast.success(
        r.novas === 0
          ? "Extrato em dia: nenhum lançamento novo."
          : `${r.novas} ${r.novas === 1 ? "lançamento novo" : "lançamentos novos"}.`,
      );
    } catch (err) {
      toast.error(err.message);
    }
  };

  const ultima = c.ultimaSincronizacao;
  const nuncaSincronizou = !ultima && !c.carregando;

  return (
    <>
      <CabecalhoFinanceiro
        titulo="Conciliação"
        descricao="Extrato da conta da Rohan no Inter, com a explicação de cada entrada e saída."
        numeros={[
          {
            rotulo: "Saldo no Inter",
            valor: c.conferencia?.saldo_banco != null ? brl(Number(c.conferencia.saldo_banco)) : "—",
            destaque: true,
          },
          {
            rotulo: "Sem explicação",
            valor: String(pendentes.quantidade),
            detalhe: pendentes.quantidade
              ? `${brl(pendentes.entradas)} em entradas\n${brl(pendentes.saidas)} em saídas`
              : null,
          },
        ]}
        acao={
          // "Sincronizado em" fica embaixo do botão, e não como terceiro número: com os três
          // lado a lado o cabeçalho quebra em duas linhas na largura do computador com o menu
          // aberto.
          <div className="flex flex-col gap-1.5 sm:items-end">
            <Button type="button" className="min-h-11" disabled={c.sincronizando} onClick={sincronizar}>
              <RefreshCw aria-hidden="true" className={c.sincronizando ? "animate-spin motion-reduce:animate-none" : ""} />
              {c.sincronizando ? "Sincronizando…" : "Sincronizar agora"}
            </Button>
            <p className="text-[13px] text-muted-foreground tabular-nums">
              Sincronizado em {c.conferencia?.sincronizado_em ? momento(c.conferencia.sincronizado_em) : "nunca"}
            </p>
          </div>
        }
      />

      {/* Faixas de alerta. Cor nunca é a única informação: o texto diz o que houve e o que
          fazer. */}
      {ultima?.erro && (
        <p role="alert" className="mb-4 rounded-md bg-status-vencida px-4 py-3 text-sm text-status-vencida-foreground">
          A sincronização de {momento(ultima.iniciada_em)} falhou: {ultima.erro}
        </p>
      )}
      {conferenciaNaoBate(c.conferencia) && (
        <p role="alert" className="mb-4 rounded-md bg-status-vencida px-4 py-3 text-sm text-status-vencida-foreground">
          {fraseConferencia(c.conferencia)}
        </p>
      )}
      {c.erroCarga && (
        <p role="alert" className="mb-4 rounded-md bg-status-vencida px-4 py-3 text-sm text-status-vencida-foreground">
          Não foi possível carregar o extrato: {c.erroCarga}{" "}
          <button type="button" className="font-semibold underline" onClick={c.recarregar}>
            Tentar de novo
          </button>
        </p>
      )}

      <ResumoConciliacao resumo={resumo} />

      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Select value={mes} onValueChange={trocarMes}>
          <SelectTrigger className="min-h-11 sm:w-60" aria-label="Mês do extrato">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {meses.map((m) => (
              <SelectItem key={m.valor} value={m.valor}>
                {m.rotulo}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* Escolha entre duas opções: dois botões lado a lado, o escolhido em verde. Por
            trás, um grupo de rádios (docs/design.md). */}
        <div role="radiogroup" aria-label="Quais lançamentos mostrar" className="inline-flex overflow-hidden rounded-md border">
          {FILTROS.map((f) => (
            <label
              key={f.valor}
              className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center px-4 text-sm font-medium sm:flex-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring ${
                filtro === f.valor ? "bg-brand-green text-white" : "bg-card hover:bg-secondary"
              }`}>
              <input
                type="radio"
                name="filtro-conciliacao"
                className="sr-only"
                checked={filtro === f.valor}
                onChange={() => trocarFiltro(f.valor)}
              />
              {f.rotulo}
            </label>
          ))}
        </div>
      </div>

      {c.carregando ? (
        <div className="flex justify-center py-12">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary" />
        </div>
      ) : (
        <LancamentosExtrato
          lancamentos={visiveis}
          categorias={c.categorias}
          vinculoDe={vinculoDe}
          salvandoId={salvandoId}
          vazio={
            nuncaSincronizou
              ? `O extrato ainda não foi carregado. Clique em Sincronizar agora para trazer os lançamentos desde ${dataBR(c.conferencia?.extrato_inicio ?? "2026-01-01")}.`
              : filtro === "sem"
                ? "Todos os lançamentos deste mês estão explicados."
                : "Nenhum lançamento neste mês."
          }
          onCategoria={onCategoria}
          onJustificativa={(l, texto) => gravar(l, { justificativa: texto })}
          onAbrirJustificativa={(l) => setModal({ tipo: "justificativa", lancamento: l })}
          onVincular={(l) => setModal({ tipo: "vinculo", lancamento: l })}
        />
      )}

      {modal?.tipo === "justificativa" && (
        <ModalJustificativa
          lancamento={modal.lancamento}
          categoria={modal.categoria}
          onSalvar={onSalvarJustificativa}
          onFechar={() => setModal(null)}
        />
      )}
      {modal?.tipo === "vinculo" && (
        <ModalVincularLancamento
          lancamento={modal.lancamento}
          dados={dadosDeVinculo}
          vinculoAtual={vinculoDe(modal.lancamento)}
          onEscolher={onEscolherVinculo}
          onFechar={() => setModal(null)}
        />
      )}
      {modal?.tipo === "outros" && (
        <ModalUsarNosOutros
          proposta={modal.proposta}
          onConfirmar={onUsarNosOutros}
          onFechar={() => setModal(null)}
        />
      )}
    </>
  );
}
