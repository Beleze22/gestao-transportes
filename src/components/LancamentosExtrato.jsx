import { useState } from "react";
import { Link } from "react-router";
import { Maximize2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { brl, dataCurta } from "@/lib/formato";
import { categoriasPorGrupo, nomeDaLinha } from "@/lib/conciliacao";

// A lista do mês da tela Conciliação (spec 06). No computador, tabela com data,
// contraparte, valor, categoria, justificativa e vínculo; no celular, um cartão por
// lançamento com os mesmos campos editáveis (critério 12). Nada sai no celular: todos os
// campos são os que a pessoa precisa para explicar a linha.
//
// Esta lista só desenha e avisa. Gravar, perguntar "usar nos outros" e abrir diálogos é da
// página, que recebe as ações por props.

const SEM_CATEGORIA = "nenhuma";

function CampoCategoria({ lancamento, categorias, onCategoria, desabilitado, className = "" }) {
  const grupos = categoriasPorGrupo(categorias, lancamento.categoria_id);
  return (
    <Select
      value={lancamento.categoria_id ? String(lancamento.categoria_id) : ""}
      onValueChange={(v) => onCategoria(lancamento, v === SEM_CATEGORIA ? null : Number(v))}
      disabled={desabilitado}>
      <SelectTrigger
        className={`min-h-10 ${lancamento.categoria_id ? "" : "text-muted-foreground"} ${className}`}
        aria-label={`Categoria do lançamento de ${dataCurta(lancamento.data)}, ${nomeDaLinha(lancamento)}`}>
        <SelectValue placeholder="Escolher categoria" />
      </SelectTrigger>
      <SelectContent>
        {lancamento.categoria_id && (
          <SelectItem value={SEM_CATEGORIA}>Sem categoria</SelectItem>
        )}
        {grupos.map((g) => (
          <SelectGroup key={g.grupo}>
            <SelectLabel>{g.grupo}</SelectLabel>
            {g.itens.map((c) => (
              <SelectItem key={c.id} value={String(c.id)}>
                {c.nome}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

// Justificativa curta direto na linha; grava ao sair do campo ou com Enter. Esc desfaz.
// O botão ao lado abre o diálogo com Textarea, para texto longo.
function CampoJustificativa({ lancamento, onJustificativa, onAbrir, desabilitado }) {
  const salva = lancamento.justificativa ?? "";
  const [texto, setTexto] = useState(salva);
  // Quando a linha é regravada (pelo diálogo, por exemplo), o campo acompanha.
  const [ultimaSalva, setUltimaSalva] = useState(salva);
  if (salva !== ultimaSalva) {
    setUltimaSalva(salva);
    setTexto(salva);
  }

  const gravar = () => {
    if (texto.trim() !== salva) onJustificativa(lancamento, texto.trim() || null);
  };

  return (
    <div className="flex items-center gap-1">
      <Input
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onBlur={gravar}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setTexto(salva);
        }}
        disabled={desabilitado}
        placeholder="Justificativa"
        aria-label={`Justificativa do lançamento de ${dataCurta(lancamento.data)}, ${nomeDaLinha(lancamento)}`}
        className="min-h-10"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-10 flex-none"
        disabled={desabilitado}
        onClick={() => onAbrir(lancamento)}
        aria-label="Escrever justificativa longa">
        <Maximize2 aria-hidden="true" />
      </Button>
    </div>
  );
}

function CampoVinculo({ lancamento, vinculo, onVincular, desabilitado }) {
  if (!vinculo) {
    return (
      <Button
        type="button"
        variant="outline"
        className="min-h-10"
        disabled={desabilitado}
        onClick={() => onVincular(lancamento)}>
        Ligar a…
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {vinculo.rota ? (
        <Link to={vinculo.rota} className="font-medium underline-offset-4 hover:underline">
          {vinculo.texto}
        </Link>
      ) : (
        <span className="font-medium">{vinculo.texto}</span>
      )}
      <Button
        type="button"
        variant="link"
        className="h-10 px-1 text-muted-foreground"
        disabled={desabilitado}
        onClick={() => onVincular(lancamento)}
        aria-label={`Trocar o vínculo do lançamento de ${dataCurta(lancamento.data)}`}>
        Trocar
      </Button>
    </div>
  );
}

const Valor = ({ valor }) => (
  <span className={`tabular-nums ${Number(valor) < 0 ? "text-despesa" : ""}`}>{brl(Number(valor))}</span>
);

export default function LancamentosExtrato({
  lancamentos, categorias, vinculoDe, salvandoId, vazio,
  onCategoria, onJustificativa, onAbrirJustificativa, onVincular,
}) {
  if (!lancamentos.length) {
    return <Card className="p-8 text-center text-muted-foreground">{vazio}</Card>;
  }

  const props = (l) => ({ lancamento: l, desabilitado: salvandoId === l.id });

  return (
    <Card className="overflow-hidden">
      <div className="hidden md:block">
        <Table>
          <TableHeader className="bg-secondary">
            <TableRow>
              <TableHead className="text-xs">Data</TableHead>
              <TableHead className="text-xs">Contraparte</TableHead>
              <TableHead className="text-right text-xs">Valor</TableHead>
              <TableHead className="text-xs">Categoria</TableHead>
              <TableHead className="text-xs">Justificativa</TableHead>
              <TableHead className="text-xs">Vínculo</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lancamentos.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="tabular-nums">{dataCurta(l.data)}</TableCell>
                <TableCell className="max-w-56">
                  <p className="truncate font-medium" title={nomeDaLinha(l)}>{nomeDaLinha(l)}</p>
                  <p className="text-[13px] text-muted-foreground">{l.tipo_banco}</p>
                </TableCell>
                <TableCell className="text-right">
                  <Valor valor={l.valor} />
                </TableCell>
                <TableCell className="w-60">
                  <CampoCategoria {...props(l)} categorias={categorias} onCategoria={onCategoria} className="w-60" />
                </TableCell>
                <TableCell className="min-w-56">
                  <CampoJustificativa {...props(l)} onJustificativa={onJustificativa} onAbrir={onAbrirJustificativa} />
                </TableCell>
                <TableCell>
                  <CampoVinculo {...props(l)} vinculo={vinculoDe(l)} onVincular={onVincular} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Celular: um cartão por lançamento, com tudo editável. */}
      <ul className="md:hidden">
        {lancamentos.map((l) => (
          <li key={l.id} className="flex flex-col gap-2.5 border-b px-4 py-3.5 last:border-b-0">
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">{nomeDaLinha(l)}</p>
                <p className="text-[13px] text-muted-foreground">
                  <span className="tabular-nums">{dataCurta(l.data)}</span> · {l.tipo_banco}
                </p>
              </div>
              <span className="flex-none font-semibold">
                <Valor valor={l.valor} />
              </span>
            </div>
            <CampoCategoria {...props(l)} categorias={categorias} onCategoria={onCategoria} className="w-full min-h-11" />
            <CampoJustificativa {...props(l)} onJustificativa={onJustificativa} onAbrir={onAbrirJustificativa} />
            <CampoVinculo {...props(l)} vinculo={vinculoDe(l)} onVincular={onVincular} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
