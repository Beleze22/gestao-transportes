import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../supabaseClient";
import { intervaloDoMes } from "@/lib/conciliacao";

const EMPRESA = "Rohan";

// Dados da tela Conciliação (spec 06). Ficam aqui, e não no useTransporteData, porque são
// cerca de 1.100 linhas por ano e só esta tela as usa: carregar o extrato na abertura do
// app pesaria em todas as outras. A tela lê um mês por vez.
//
// Do useTransporteData vem só o contador do menu (`onMudou` o atualiza depois de cada
// gravação daqui).
//
// Os erros de gravação sobem com a mensagem do banco: as travas da migration 011 (TRV01)
// já escrevem o texto para a tela.
export default function useConciliacao(mes, onMudou) {
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState(null);
  const [categorias, setCategorias] = useState([]);
  const [lancamentos, setLancamentos] = useState([]);
  const [resumo, setResumo] = useState([]);
  const [conferencia, setConferencia] = useState(null);
  const [ultimaSincronizacao, setUltimaSincronizacao] = useState(null);
  const [valoresPendentes, setValoresPendentes] = useState([]);
  const [sincronizando, setSincronizando] = useState(false);
  // Uma resposta que chega depois de o mês ter mudado de novo não pode sobrescrever a tela.
  const cargaAtual = useRef(0);

  const carregar = useCallback(async () => {
    const esta = ++cargaAtual.current;
    const [de, ate] = intervaloDoMes(mes);
    const resultados = await Promise.all([
      supabase.from("categorias_financeiras").select("*"),
      supabase
        .from("extrato_lancamentos")
        .select("*")
        .eq("empresa", EMPRESA)
        .gte("data", de)
        .lte("data", ate)
        .order("data", { ascending: false })
        .order("id", { ascending: false }),
      supabase.from("extrato_resumo_mensal").select("*").eq("empresa", EMPRESA).eq("mes", de),
      supabase.from("extrato_conferencia").select("*").maybeSingle(),
      supabase
        .from("sincronizacoes_extrato")
        .select("*")
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from("extrato_lancamentos")
        .select("valor")
        .eq("empresa", EMPRESA)
        .is("categoria_id", null),
    ]);
    if (esta !== cargaAtual.current) return;

    const falha = resultados.find((r) => r.error);
    if (falha) {
      setErroCarga(falha.error.message);
      setCarregando(false);
      return;
    }
    const [cat, lanc, res, conf, sinc, pend] = resultados;
    setCategorias(cat.data);
    setLancamentos(lanc.data);
    setResumo(res.data);
    setConferencia(conf.data);
    setUltimaSincronizacao(sinc.data);
    setValoresPendentes(pend.data.map((l) => l.valor));
    setErroCarga(null);
    setCarregando(false);
  }, [mes]);

  useEffect(() => {
    setCarregando(true);
    carregar();
  }, [carregar]);

  // Depois de gravar, o resumo do mês e as pendências mudam: relê tudo, sem spinner. A
  // linha editada já foi trocada na lista antes, para a tela responder na hora.
  const depoisDeGravar = useCallback(async () => {
    await carregar();
    onMudou?.();
  }, [carregar, onMudou]);

  const salvar = useCallback(async (id, campos) => {
    const { data, error } = await supabase
      .from("extrato_lancamentos")
      .update(campos)
      .eq("id", id)
      .select()
      .maybeSingle();
    if (error) throw new Error(error.message);
    // Update barrado por RLS volta 200 sem linha: sem esta checagem a tela diria "salvo".
    if (!data) throw new Error("Não foi possível salvar: o lançamento não foi encontrado. Recarregue a página.");
    setLancamentos((prev) => prev.map((l) => (l.id === id ? data : l)));
    await depoisDeGravar();
    return data;
  }, [depoisDeGravar]);

  // As outras linhas sem explicação da mesma contraparte e do mesmo sentido (saída com
  // saída, entrada com entrada), em qualquer mês, da mais recente para a mais antiga. É a
  // prévia do "Usar nos outros": o diálogo filtra por faixa de valor e deixa desmarcar, e o
  // N do botão é o número de linhas marcadas (critério 7). O sentido conta porque a mesma
  // pessoa costuma ter categorias diferentes na ida e na volta.
  const outrasSemExplicacao = useCallback(async (lancamento) => {
    if (!lancamento.contraparte) return [];
    const consulta = supabase
      .from("extrato_lancamentos")
      .select("id, valor, data")
      .eq("empresa", lancamento.empresa)
      .eq("contraparte", lancamento.contraparte)
      .is("categoria_id", null)
      .neq("id", lancamento.id)
      .order("data", { ascending: false })
      .order("id", { ascending: false });
    const { data, error } = await (Number(lancamento.valor) > 0
      ? consulta.gt("valor", 0)
      : consulta.lt("valor", 0));
    if (error) throw new Error(error.message);
    return data;
  }, []);

  // Grava a categoria só nas linhas marcadas que AINDA estão sem categoria: se alguém
  // explicou uma delas no meio-tempo, ela não é sobrescrita. Devolve quantas mudaram.
  const usarNosOutros = useCallback(async (ids, categoriaId) => {
    const { data, error } = await supabase
      .from("extrato_lancamentos")
      .update({ categoria_id: categoriaId })
      .in("id", ids)
      .is("categoria_id", null)
      .select("id");
    if (error) throw new Error(error.message);
    await depoisDeGravar();
    return data.length;
  }, [depoisDeGravar]);

  // O botão "Sincronizar agora". A função responde com { novas } ou { erro }, e o erro já
  // vem escrito para a tela. Em qualquer caso a tela relê: a função grava a sincronização
  // (com o erro, se houver) antes de responder.
  const sincronizar = useCallback(async () => {
    setSincronizando(true);
    try {
      const { data, error } = await supabase.functions.invoke("sincronizar-extrato", { body: {} });
      if (error) {
        let mensagem = error.message;
        try {
          const corpo = await error.context?.json();
          if (corpo?.erro) mensagem = corpo.erro;
        } catch {
          // Sem corpo JSON (falha de rede, por exemplo): fica a mensagem da biblioteca.
        }
        throw new Error(mensagem);
      }
      return data;
    } finally {
      await depoisDeGravar();
      setSincronizando(false);
    }
  }, [depoisDeGravar]);

  return {
    carregando,
    erroCarga,
    categorias,
    lancamentos,
    resumo,
    conferencia,
    ultimaSincronizacao,
    valoresPendentes,
    sincronizando,
    salvar,
    outrasSemExplicacao,
    usarNosOutros,
    sincronizar,
    recarregar: carregar,
  };
}
