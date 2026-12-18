import { useMemo, useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { brl, dataBR } from "@/lib/formato";
import { faixaSugerida, naFaixa, valorDigitado, valorParaCampo } from "@/lib/conciliacao";

// "Usar <categoria> em outros lançamentos de <contraparte>" (spec 06). É o que torna viável
// explicar mil linhas por ano.
//
// A prévia são as outras linhas sem explicação da contraparte, do mesmo sentido, em
// qualquer mês. Delas, o diálogo mostra só as que estão na faixa de valor, que começa da
// metade ao dobro da linha categorizada e pode ser editada; cada uma vem marcada e pode ser
// desmarcada. A mesma pessoa recebe combustível (~R$ 400) e pagamento (mais de R$ 1.000):
// sem a faixa, uma categoria iria para as duas coisas.
//
// O botão grava só nas linhas marcadas, e o banco só nas que continuarem sem categoria
// (critério 7).
export default function ModalUsarNosOutros({ proposta, onConfirmar, onFechar }) {
  const { categoria, contraparte, valorBase, linhas } = proposta;
  const sugerida = useMemo(() => faixaSugerida(valorBase), [valorBase]);
  const [deTexto, setDeTexto] = useState(() => valorParaCampo(sugerida.de));
  const [ateTexto, setAteTexto] = useState(() => valorParaCampo(sugerida.ate));
  // Guarda as desmarcadas, e não as marcadas: uma linha que entra na faixa ao mudar os
  // limites chega marcada, como as outras.
  const [desmarcadas, setDesmarcadas] = useState(() => new Set());
  const [salvando, setSalvando] = useState(false);

  const de = valorDigitado(deTexto);
  const ate = valorDigitado(ateTexto);
  const faixaInvalida = Number.isNaN(de) || Number.isNaN(ate) || (de != null && ate != null && de > ate);

  const naLista = useMemo(
    () => (faixaInvalida ? [] : linhas.filter((l) => naFaixa(l.valor, de, ate))),
    [linhas, de, ate, faixaInvalida],
  );
  const marcadas = naLista.filter((l) => !desmarcadas.has(l.id));
  const total = marcadas.reduce((s, l) => s + Math.abs(Number(l.valor)), 0);
  const foraDaFaixa = linhas.length - naLista.length;

  const saida = Number(valorBase) < 0;
  const palavra = (n) => (saida ? (n === 1 ? "saída" : "saídas") : n === 1 ? "entrada" : "entradas");

  const alternar = (id) =>
    setDesmarcadas((prev) => {
      const nova = new Set(prev);
      if (nova.has(id)) nova.delete(id);
      else nova.add(id);
      return nova;
    });

  const todasMarcadas = naLista.length > 0 && marcadas.length === naLista.length;
  const alternarTodas = () =>
    setDesmarcadas(todasMarcadas ? new Set(naLista.map((l) => l.id)) : new Set());

  const confirmar = async () => {
    if (salvando || marcadas.length === 0) return;
    setSalvando(true);
    try {
      await onConfirmar(marcadas.map((l) => l.id));
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && onFechar()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="pr-6">
            Usar {categoria.nome} em outras {saida ? "saídas" : "entradas"} de {contraparte}?
          </DialogTitle>
          <DialogDescription>
            Há mais {linhas.length} {palavra(linhas.length)} sem explicação de{" "}
            <strong className="text-foreground">{contraparte}</strong>, contando todos os meses.
            Aparecem as que estão na faixa de valor; desmarque as que forem outra coisa.
          </DialogDescription>
        </DialogHeader>

        <fieldset className="grid grid-cols-2 gap-3">
          <legend className="sr-only">Faixa de valor</legend>
          <div className="grid gap-1.5">
            <Label htmlFor="faixa-de">Valor a partir de</Label>
            <Input
              id="faixa-de"
              inputMode="decimal"
              placeholder="Sem limite"
              className="min-h-11 tabular-nums"
              value={deTexto}
              onChange={(e) => setDeTexto(e.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="faixa-ate">Até</Label>
            <Input
              id="faixa-ate"
              inputMode="decimal"
              placeholder="Sem limite"
              className="min-h-11 tabular-nums"
              value={ateTexto}
              onChange={(e) => setAteTexto(e.target.value)}
            />
          </div>
        </fieldset>

        {faixaInvalida ? (
          <p role="alert" className="text-sm text-status-vencida-foreground">
            Confira a faixa: use só números, como 1.200,00, e o primeiro valor menor que o segundo.
            Deixe um campo vazio para não ter limite.
          </p>
        ) : naLista.length === 0 ? (
          <p className="rounded-md bg-secondary px-4 py-3 text-sm text-muted-foreground">
            Nenhuma {palavra(1)} de {contraparte} nesta faixa. Mude os valores acima.
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <label className="flex min-h-11 cursor-pointer items-center gap-3 border-b bg-secondary px-3 text-xs font-medium">
              <input
                type="checkbox"
                className="size-4 accent-brand-gold"
                checked={todasMarcadas}
                onChange={alternarTodas}
              />
              {todasMarcadas ? "Desmarcar todas" : "Marcar todas"} ({naLista.length})
            </label>
            <ul className="max-h-64 overflow-y-auto">
              {naLista.map((l) => (
                <li key={l.id} className="border-b last:border-b-0">
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-brand-gold"
                      checked={!desmarcadas.has(l.id)}
                      onChange={() => alternar(l.id)}
                    />
                    <span className="tabular-nums">{dataBR(l.data)}</span>
                    <span className={`ml-auto tabular-nums ${saida ? "text-despesa" : ""}`}>
                      {brl(Number(l.valor))}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}

        {foraDaFaixa > 0 && !faixaInvalida && (
          <p className="text-[13px] text-muted-foreground">
            {foraDaFaixa === 1
              ? `1 ${palavra(1)} fora da faixa não aparece e não muda.`
              : `${foraDaFaixa} ${palavra(foraDaFaixa)} fora da faixa não aparecem e não mudam.`}
          </p>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-11" onClick={onFechar}>
            Agora não
          </Button>
          <Button
            type="button"
            className="min-h-11"
            disabled={salvando || marcadas.length === 0}
            onClick={confirmar}>
            {marcadas.length === 0
              ? "Nenhuma marcada"
              : `Usar em ${marcadas.length} ${palavra(marcadas.length)} (${brl(total)})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
