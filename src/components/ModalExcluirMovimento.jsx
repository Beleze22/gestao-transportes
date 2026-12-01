import { useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { brl, dataCurta } from "@/lib/formato";

// Confirmação antes de excluir um repasse, uma antecipação ou um ajuste do histórico. Até a
// spec 05 o X da linha excluía direto; agora um repasse carrega ordens, e excluí-lo devolve
// essas ordens para "A repassar" — isso precisa estar escrito antes do clique.
//
// `linha` é uma linha de `historicoPorMes` (lib/repasse.js).
export default function ModalExcluirMovimento({ linha, onFechar, onConfirmar }) {
  const [excluindo, setExcluindo] = useState(false);
  const m = linha.movimento;
  const ordens = linha.ordens ?? [];

  const nome = {
    repasse: "este repasse",
    quitado_com_credito: "esta quitação com crédito",
    antecipacao: "esta antecipação",
    ajuste: "este ajuste",
  }[linha.tipo];

  let consequencia;
  if (ordens.length) {
    const lista = ordens.map((o) => `#${o.ordem_id}`).join(", ");
    consequencia = `${ordens.length === 1 ? "A ordem" : `As ${ordens.length} ordens`} que ele quitou (${lista}) ${
      ordens.length === 1 ? "volta" : "voltam"
    } para A repassar, e o saldo volta a contar a dívida ${ordens.length === 1 ? "dela" : "delas"}.`;
  } else if (linha.tipo === "antecipacao") {
    consequencia = linha.restante < Number(m.valor)
      ? "Parte deste crédito já foi usada para quitar ordens. Excluir não desfaz essas quitações: a diferença passa a aparecer no saldo, como dívida."
      : "O crédito que ela gerou deixa de existir.";
  } else {
    consequencia = "O saldo entre as empresas deixa de contar esta dívida.";
  }

  const confirmar = async () => {
    setExcluindo(true);
    try {
      await onConfirmar();
    } finally {
      setExcluindo(false);
    }
  };

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onFechar()}>
      <DialogContent className="sm:max-w-md" role="alertdialog">
        <DialogHeader>
          <DialogTitle>Excluir {nome}?</DialogTitle>
          <DialogDescription>
            {m.de_empresa} → {m.para_empresa}, {brl(Number(m.valor))}, em {dataCurta(m.data)}.
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm">{consequencia}</p>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={onFechar} disabled={excluindo}>
            Voltar
          </Button>
          <Button type="button" variant="destructive" onClick={confirmar} disabled={excluindo}>
            {excluindo ? "Excluindo..." : "Excluir"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
