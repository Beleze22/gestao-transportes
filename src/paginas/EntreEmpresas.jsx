import { useMemo, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { toast } from "sonner";
import CabecalhoFinanceiro from "@/components/CabecalhoFinanceiro";
import AvisoAliquota from "@/components/AvisoAliquota";
import ARepassar from "@/components/ARepassar";
import HistoricoRepasses from "@/components/HistoricoRepasses";
import ModalMovimento from "@/components/ModalMovimento";
import ModalRegistrarRepasse from "@/components/ModalRegistrarRepasse";
import ModalExcluirMovimento from "@/components/ModalExcluirMovimento";
import {
  creditoEntreEmpresas, faltaRepassar, historicoPorMes, porRecebimento,
} from "@/lib/repasse";

// Entre empresas (spec 05). Até a spec 03 era um extrato corrido; agora são duas partes:
//
//   A repassar — as ordens recebidas que ainda não foram repassadas, com seleção e o botão
//                de registrar. Vêm da view `repasses_pendentes`.
//   Histórico  — por mês, cada repasse com as ordens que quitou.
//
// O dinheiro continua vindo do saldo da spec 03 (`saldo_entre_empresas`), que não mudou. O
// crédito não é gravado: é pendentes − saldo (lib/repasse.js). Registrar o repasse é uma
// chamada só à função `registrar_repasse` do banco, que confere tudo e liga as ordens.
export default function EntreEmpresas() {
  const ctx = useOutletContext();
  const [params] = useSearchParams();
  // `?repasse=ID` vem do "Repassada em dd/mm" do detalhe da ordem.
  const destaque = Number(params.get("repasse")) || null;

  // { tipo: 'registrar', ordens, resumo } | { tipo: 'antecipacao' } | { tipo: 'ajuste' }
  // | { tipo: 'editar', linha } | { tipo: 'excluir', linha }
  const [modal, setModal] = useState(null);

  const pendentes = useMemo(
    () => [...ctx.repassesPendentes].sort(porRecebimento),
    [ctx.repassesPendentes],
  );
  const credito = useMemo(
    () => creditoEntreEmpresas(ctx.repassesPendentes, ctx.saldoEntreEmpresas),
    [ctx.repassesPendentes, ctx.saldoEntreEmpresas],
  );
  const meses = useMemo(
    () => historicoPorMes({
      devidos: ctx.devidos,
      ordens: ctx.listaOrdens,
      movimentos: ctx.movimentos,
      credito,
    }),
    [ctx.devidos, ctx.listaOrdens, ctx.movimentos, credito],
  );

  // A antecipação mais recente que ainda tem crédito: é a data da etiqueta de crédito. Os
  // meses e as linhas já vêm do mais novo para o mais antigo.
  const origemDoCredito = meses
    .flatMap((g) => g.linhas)
    .find((l) => l.tipo === "antecipacao" && l.restante > 0)?.movimento.data;

  const falta = faltaRepassar(pendentes, credito);

  // Erro do banco (TRV01) já vem escrito para a tela; o diálogo fica aberto para corrigir.
  const executar = async (acao, mensagem) => {
    try {
      await acao();
      toast.success(mensagem);
      setModal(null);
    } catch (err) {
      toast.error(err.message);
    }
  };

  return (
    <>
      <CabecalhoFinanceiro
        titulo="Entre empresas"
        descricao="Ordens recebidas numa conta que têm parte da outra empresa, e os repasses que as quitaram."
        numeros={[
          { rotulo: "Falta repassar", valor: falta.frase, detalhe: falta.conta, destaque: true },
        ]}
      />

      <AvisoAliquota aliquotas={ctx.aliquotas} onConfirmar={ctx.confirmarAliquotas} />

      <ARepassar
        pendentes={pendentes}
        credito={credito}
        origemDoCredito={origemDoCredito}
        onRegistrar={(ordens, resumo) => setModal({ tipo: "registrar", ordens, resumo })}
        onAntecipar={() => setModal({ tipo: "antecipacao" })}
      />

      <HistoricoRepasses
        // Um destaque novo (outro link de ordem) remonta o histórico, para abrir o mês certo.
        key={destaque ?? "sem-destaque"}
        meses={meses}
        destaque={destaque}
        onLancarAjuste={() => setModal({ tipo: "ajuste" })}
        onEditar={(linha) => setModal({ tipo: "editar", linha })}
        onExcluir={(linha) => setModal({ tipo: "excluir", linha })}
      />

      {modal?.tipo === "registrar" && (
        <ModalRegistrarRepasse
          resumo={modal.resumo}
          ordens={modal.ordens}
          onFechar={() => setModal(null)}
          onConfirmar={(campos) =>
            executar(
              () => ctx.registrarRepasse({ ordens: modal.ordens.map((o) => o.ordem_id), ...campos }),
              modal.ordens.length === 1
                ? "Repasse registrado. A ordem saiu de A repassar."
                : `Repasse registrado. ${modal.ordens.length} ordens saíram de A repassar.`,
            )
          }
        />
      )}

      {(modal?.tipo === "antecipacao" || modal?.tipo === "ajuste") && (
        <ModalMovimento
          key={`novo-${modal.tipo}`}
          tipo={modal.tipo === "ajuste" ? "ajuste" : "repasse"}
          antecipacao={modal.tipo === "antecipacao"}
          onFechar={() => setModal(null)}
          onConfirmar={(campos) =>
            executar(
              () => ctx.salvarMovimento(campos),
              modal.tipo === "ajuste" ? "Ajuste lançado." : "Antecipação registrada. Ela vira crédito.",
            )
          }
        />
      )}

      {modal?.tipo === "editar" && (
        <ModalMovimento
          key={`editar-${modal.linha.movimento.id}`}
          tipo={modal.linha.movimento.tipo}
          movimento={modal.linha.movimento}
          antecipacao={modal.linha.tipo === "antecipacao"}
          ordensQuitadas={modal.linha.ordens?.length ?? 0}
          onFechar={() => setModal(null)}
          onConfirmar={(campos) =>
            executar(() => ctx.editarMovimento(modal.linha.movimento.id, campos), "Alterações salvas.")
          }
        />
      )}

      {modal?.tipo === "excluir" && (
        <ModalExcluirMovimento
          linha={modal.linha}
          onFechar={() => setModal(null)}
          onConfirmar={() =>
            executar(
              () => ctx.excluirMovimento(modal.linha.movimento.id),
              modal.linha.ordens?.length
                ? "Repasse excluído. As ordens voltaram para A repassar."
                : "Excluído.",
            )
          }
        />
      )}
    </>
  );
}
