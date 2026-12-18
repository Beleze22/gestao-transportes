import { useMemo, useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { brl, dataBR } from "@/lib/formato";
import { candidatosDeVinculo, nomeDaLinha, ordemPorNumero } from "@/lib/conciliacao";

// "Ligar a…" (spec 06): liga o lançamento à ordem recebida, à despesa ou ao movimento entre
// empresas que ele representa. Os candidatos saem por regra simples, sem IA — mesmo valor e
// data próxima (lib/conciliacao.js) —, e a ordem também pode ser achada pelo número.
//
// Quem decide se o vínculo vale é a trava da migration 011: a mensagem dela (TRV01) vai
// para o toast como está.
export default function ModalVincularLancamento({ lancamento, dados, vinculoAtual, onEscolher, onFechar }) {
  const [numero, setNumero] = useState("");
  const [busca, setBusca] = useState(null);
  const [salvando, setSalvando] = useState(false);

  const candidatos = useMemo(() => candidatosDeVinculo(lancamento, dados), [lancamento, dados]);
  const entrada = Number(lancamento.valor) > 0;

  const escolher = async (candidato) => {
    if (salvando) return;
    setSalvando(true);
    try {
      await onEscolher(candidato);
    } finally {
      setSalvando(false);
    }
  };

  const buscar = (e) => {
    e.preventDefault();
    setBusca(ordemPorNumero(numero, lancamento, dados));
  };

  const linhaCandidato = (c) => (
    <li key={`${c.tipo}-${c.id}`} className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <p className="font-medium">{c.rotulo}</p>
        <p className="text-sm text-muted-foreground">{c.detalhe}</p>
      </div>
      <Button type="button" variant="outline" className="min-h-11 flex-none" disabled={salvando} onClick={() => escolher(c)}>
        Ligar
      </Button>
    </li>
  );

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onFechar()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Ligar a…</DialogTitle>
          <DialogDescription>
            {entrada ? "Entrada" : "Saída"} de {brl(Math.abs(Number(lancamento.valor)))} em{" "}
            {dataBR(lancamento.data)}, {nomeDaLinha(lancamento)}.
          </DialogDescription>
        </DialogHeader>

        {vinculoAtual && (
          <div className="flex items-center justify-between gap-3 rounded-md border bg-secondary/50 px-3 py-2">
            <p className="text-sm">
              Ligado a <strong>{vinculoAtual.texto}</strong>
            </p>
            <Button type="button" variant="outline" className="min-h-11" disabled={salvando} onClick={() => escolher(null)}>
              Tirar vínculo
            </Button>
          </div>
        )}

        <section>
          <h3 className="text-sm font-semibold">
            Mesmo valor, data próxima
          </h3>
          {candidatos.length ? (
            <ul className="divide-y">{candidatos.map(linhaCandidato)}</ul>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              {entrada
                ? "Nenhuma ordem recebida nem repasse com este valor perto desta data."
                : "Nenhuma despesa nem repasse com este valor perto desta data."}
            </p>
          )}
        </section>

        {entrada && (
          <form onSubmit={buscar} className="space-y-1.5">
            <Label htmlFor="vinculo-numero-ordem">Buscar a ordem pelo número</Label>
            <div className="flex gap-2">
              <Input
                id="vinculo-numero-ordem"
                inputMode="numeric"
                placeholder="Ex.: 212"
                value={numero}
                onChange={(e) => {
                  setNumero(e.target.value);
                  setBusca(null);
                }}
              />
              <Button type="submit" variant="outline" className="min-h-10">
                Buscar
              </Button>
            </div>
            {busca?.erro && <p className="text-sm text-status-vencida-foreground">{busca.erro}</p>}
            {busca?.candidato && <ul>{linhaCandidato(busca.candidato)}</ul>}
          </form>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" onClick={onFechar}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
