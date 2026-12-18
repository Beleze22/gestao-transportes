import { useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { brl, dataBR } from "@/lib/formato";
import { nomeDaLinha } from "@/lib/conciliacao";

// Justificativa longa de um lançamento (spec 06: "abre Textarea para texto longo").
//
// Também é o passo obrigatório da categoria Outros: com `categoria` preenchida, o diálogo
// grava as duas juntas, porque o banco recusa Outros sem justificativa (TRV01) — gravar a
// categoria antes e a justificativa depois daria erro no meio.
export default function ModalJustificativa({ lancamento, categoria, onSalvar, onFechar }) {
  const [texto, setTexto] = useState(lancamento.justificativa ?? "");
  const [salvando, setSalvando] = useState(false);
  const obrigatoria = Boolean(categoria);
  const vazio = texto.trim() === "";

  const enviar = async (e) => {
    e.preventDefault();
    if (salvando || (obrigatoria && vazio)) return;
    setSalvando(true);
    try {
      await onSalvar(texto.trim() || null);
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{obrigatoria ? `Categoria ${categoria.nome}` : "Justificativa"}</DialogTitle>
          <DialogDescription>
            {nomeDaLinha(lancamento)}, {dataBR(lancamento.data)}, {brl(Number(lancamento.valor))}.
            {obrigatoria && " Na categoria Outros, escreva o que é este lançamento."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={enviar} className="flex flex-col gap-4">
          <div className="space-y-1.5">
            <Label htmlFor="justificativa-longa">Justificativa</Label>
            <Textarea
              id="justificativa-longa"
              rows={5}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              required={obrigatoria}
              autoFocus
            />
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={onFechar}>
              Cancelar
            </Button>
            <Button type="submit" className="min-h-11" disabled={salvando || (obrigatoria && vazio)}>
              {obrigatoria ? "Salvar categoria e justificativa" : "Salvar justificativa"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
