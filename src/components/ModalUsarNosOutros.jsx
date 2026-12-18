import { useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { brl } from "@/lib/formato";
import { pendenciasDoExtrato } from "@/lib/conciliacao";

// "Usar <categoria> nos outros N lançamentos de <contraparte>" (spec 06). É o que torna
// viável explicar mil linhas por ano.
//
// O N e o total mostrados são os da prévia (as outras linhas sem explicação da contraparte,
// do mesmo sentido, em qualquer mês), e o botão grava só nessas linhas, e só nas que
// continuarem sem categoria (critério 7).
export default function ModalUsarNosOutros({ proposta, onConfirmar, onFechar }) {
  const [salvando, setSalvando] = useState(false);
  const { categoria, contraparte, linhas } = proposta;
  const n = linhas.length;
  const { entradas, saidas } = pendenciasDoExtrato(linhas.map((l) => l.valor));
  // A prévia só traz linhas do mesmo sentido da que foi categorizada.
  const sentido = entradas > 0 ? { um: "entrada", varios: "entradas" } : { um: "saída", varios: "saídas" };

  const confirmar = async () => {
    if (salvando) return;
    setSalvando(true);
    try {
      await onConfirmar();
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Usar {categoria.nome} nos outros {n} {n === 1 ? "lançamento" : "lançamentos"}?
          </DialogTitle>
          <DialogDescription>
            {n === 1 ? `Há mais 1 ${sentido.um}` : `Há mais ${n} ${sentido.varios}`} sem explicação de{" "}
            <strong className="text-foreground">{contraparte}</strong>, somando {brl(entradas || saidas)},
            contando todos os meses. Lançamentos que já têm categoria não mudam.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-11" onClick={onFechar}>
            Agora não
          </Button>
          <Button type="button" className="min-h-11" disabled={salvando} onClick={confirmar}>
            Usar em {n} {n === 1 ? "lançamento" : "lançamentos"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
