import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { aliquotaVencida, avisoDeAliquota } from "@/lib/repasse";

// Aviso de alíquota sem conferência há mais de 35 dias (a regra é da spec 03 e mora em
// lib/repasse.js). A spec 05 acrescenta a saída que faltava: a alíquota quase nunca muda de
// um mês para o outro, e até aqui o aviso só sumia editando o valor. "Confirmar" grava só a
// data da conferência; nenhum devido muda, porque cada ordem recebida tem a alíquota dela.
export default function AvisoAliquota({ aliquotas, onConfirmar }) {
  const [salvando, setSalvando] = useState(false);

  const vencidas = aliquotas.filter((a) => aliquotaVencida(a.atualizada_em));
  const aviso = avisoDeAliquota(vencidas, aliquotas);
  if (!aviso) return null;

  const confirmar = async () => {
    if (salvando) return;
    setSalvando(true);
    try {
      await onConfirmar(aviso.empresas);
      toast.success("Alíquota confirmada.");
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSalvando(false);
    }
  };

  return (
    <div
      role="status"
      className="mb-5 flex flex-col gap-3 rounded-lg border border-aviso-borda bg-aviso px-4 py-3 md:flex-row md:items-center md:justify-between md:gap-4">
      <p className="flex gap-2.5 text-sm text-aviso-foreground">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none" />
        {aviso.texto}
      </p>
      <div className="flex flex-none flex-wrap gap-2">
        <Button asChild variant="outline" size="sm" className="min-h-11 border-aviso-borda md:min-h-9">
          <Link to="/configuracoes/aliquotas">Alterar</Link>
        </Button>
        {/* Verde, e não dourado: o dourado da área é o "Registrar repasse", logo abaixo. */}
        <Button
          type="button"
          size="sm"
          disabled={salvando}
          onClick={confirmar}
          className="min-h-11 bg-brand-green text-white hover:bg-brand-green/90 md:min-h-9">
          {salvando ? "Confirmando..." : aviso.botao}
        </Button>
      </div>
    </div>
  );
}
