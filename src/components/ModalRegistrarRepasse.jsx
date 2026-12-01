import { useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { hojeISO } from "@/lib/campos";
import { brl } from "@/lib/formato";

// Registra o repasse das ordens marcadas em "A repassar". Quem grava é a função
// `registrar_repasse` do banco, numa transação só; este diálogo só coleta data, valor e
// observação e explica o que o valor escolhido significa.
//
// O valor vem com o mínimo (a soma menos o crédito de quem paga) e pode mudar:
//   para mais  — o excedente vira crédito de quem pagou;
//   para menos — não: as ordens ficariam quitadas sem estarem pagas. A tela avisa antes, e
//                o banco recusa de qualquer forma (critério 5).
export default function ModalRegistrarRepasse({ resumo, ordens, onFechar, onConfirmar }) {
  const [data, setData] = useState(hojeISO);
  const [valor, setValor] = useState(() => resumo.minimo.toFixed(2));
  const [observacao, setObservacao] = useState("");
  const [salvando, setSalvando] = useState(false);

  // Em centavos, para 1548.1 virar 1548.10 e um 0.1 + 0.2 nunca chegar ao banco.
  const numero = Number(String(valor).replace(",", "."));
  const valido = valor !== "" && Number.isFinite(numero) && numero >= 0;
  const emCentavos = valido ? Math.round(numero * 100) / 100 : null;
  const abaixoDoMinimo = valido && emCentavos < resumo.minimo;
  const excedente = valido ? Math.round((emCentavos - resumo.minimo) * 100) / 100 : 0;

  const enviar = async (e) => {
    e.preventDefault();
    if (salvando || !valido || abaixoDoMinimo) return;
    setSalvando(true);
    try {
      await onConfirmar({ data, valor: emCentavos, observacao: observacao.trim() });
    } finally {
      setSalvando(false);
    }
  };

  const listaOrdens = ordens.map((o) => `#${o.ordem_id}`).join(", ");

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Registrar repasse</DialogTitle>
          <DialogDescription>
            A {resumo.pagadora} repassa à {resumo.recebedora} e{" "}
            {ordens.length === 1 ? "a ordem" : `as ${ordens.length} ordens`} {listaOrdens}{" "}
            {ordens.length === 1 ? "sai" : "saem"} de A repassar.
          </DialogDescription>
        </DialogHeader>

        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-lg border bg-secondary px-3 py-2.5 text-sm tabular-nums">
          <dt className="text-muted-foreground">
            {ordens.length === 1 ? "Ordem" : `${ordens.length} ordens`}
          </dt>
          <dd className="text-right">{brl(resumo.total)}</dd>
          {resumo.creditoUsado > 0 && (
            <>
              <dt className="text-muted-foreground">Crédito da {resumo.pagadora} usado</dt>
              <dd className="text-right">− {brl(resumo.creditoUsado)}</dd>
            </>
          )}
          <dt className="font-semibold">Mínimo a transferir</dt>
          <dd className="text-right font-semibold">{brl(resumo.minimo)}</dd>
        </dl>

        <form onSubmit={enviar} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="repasse-data">Data do repasse</Label>
              <Input
                id="repasse-data"
                type="date"
                value={data}
                onChange={(e) => setData(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="repasse-valor">Valor transferido (R$)</Label>
              <Input
                id="repasse-valor"
                type="number"
                step="0.01"
                min="0"
                value={valor}
                onChange={(e) => setValor(e.target.value)}
                aria-describedby="repasse-valor-ajuda"
                aria-invalid={abaixoDoMinimo || undefined}
                required
              />
            </div>
          </div>

          <p
            id="repasse-valor-ajuda"
            className={
              abaixoDoMinimo ? "text-sm text-status-vencida-foreground" : "text-sm text-muted-foreground"
            }>
            {abaixoDoMinimo
              ? `O mínimo é ${brl(resumo.minimo)}: com menos, as ordens ficariam quitadas sem estarem pagas. Para repassar menos, desmarque ordens.`
              : emCentavos === 0
                ? "Nenhum dinheiro sai: as ordens são quitadas com o crédito. No histórico, aparece como Quitado com crédito."
                : excedente > 0
                  ? `Os ${brl(excedente)} acima do mínimo ficam como crédito da ${resumo.pagadora} para o próximo repasse.`
                  : "Valor exato das ordens, já descontado o crédito."}
          </p>

          <div className="space-y-1.5">
            <Label htmlFor="repasse-obs">Observação (opcional)</Label>
            <Textarea
              id="repasse-obs"
              value={observacao}
              onChange={(e) => setObservacao(e.target.value)}
              rows={2}
              placeholder="Ex: PIX do dia 12"
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onFechar} disabled={salvando}>
              Cancelar
            </Button>
            <Button type="submit" disabled={salvando || !valido || abaixoDoMinimo}>
              {salvando ? "Registrando..." : `Registrar repasse de ${valido ? brl(emCentavos) : "—"}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
