// sincronizar-extrato — lê o extrato e o saldo da conta da Rohan no Inter e grava no banco
// (docs/specs/06-conciliacao-bancaria.md).
//
// QUEM CHAMA
//   - o botão "Sincronizar agora" da tela Conciliação, com a sessão do gerente
//     (supabase.functions.invoke manda o token no Authorization);
//   - o pg_cron, uma vez por dia (migration 012), com o cabeçalho `x-agendamento`.
// A verificação de JWT do Supabase fica DESLIGADA nesta função, porque o agendamento não
// tem sessão. A conferência é feita aqui: sessão válida no Auth do projeto, ou o segredo de
// agendamento. Sem nenhum dos dois, 401 (critério 10).
//
// O QUE FAZ
//   1. Abre uma linha em `sincronizacoes_extrato`.
//   2. Lê de (última data gravada − 7 dias) até hoje — com a tabela vazia, desde
//      `configuracao_financeira.extrato_inicio` —, em janelas de até 89 dias.
//   3. Grava cada janela com insert que ignora `id_banco` repetido: sincronizar duas vezes
//      não duplica nada (critério 2). Cada janela é gravada assim que chega, então uma falha
//      no meio não perde o que já veio, e a próxima sincronização continua dali.
//   4. Lê o saldo e fecha a linha com o número de linhas novas e o saldo — ou com o erro,
//      numa frase que a tela mostra como está (critério 9).
//
// O CERTIFICADO
// Vai por `Deno.createHttpClient({ cert, key })`. É o único caminho que funcionou no runtime
// hospedado do Supabase: com `node:https` o Inter recusa o token (passo 0 da spec).
//
// SEGREDOS (Edge Functions -> Secrets)
//   INTER_CLIENT_ID, INTER_CLIENT_SECRET, INTER_CONTA
//   INTER_CERT_B64, INTER_KEY_B64 — certificado e chave em base64, numa linha
//   EXTRATO_SEGREDO_AGENDAMENTO — o mesmo valor guardado no Vault para o pg_cron
// SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY o próprio Supabase fornece.
//
// IMPACTO NO BANCO: insere em `extrato_lancamentos` e `sincronizacoes_extrato` com a chave
// de serviço (ignora o RLS; as travas da migration 011 valem igual). Nunca altera nem apaga
// lançamento, e nunca toca categoria, justificativa ou vínculo.

// Import com prefixo `npm:` e versão fixa, sem deno.json: é o formato que o editor do painel
// do Supabase publica. A versão é a mesma da web.
// deno-lint-ignore no-import-prefix
import { createClient } from "npm:@supabase/supabase-js@2.93.3";
import {
  ErroInter,
  hojeEmBrasilia,
  inicioDaLeitura,
  janelas,
  type Lancamento,
  mensagemDeErro,
  paraLancamento,
  saldoDaConta,
  semRepetidos,
  type TransacaoInter,
} from "./extrato.ts";

const INTER = "https://cdpj.partners.bancointer.com.br";
const EMPRESA = "Rohan";
// Pausa entre as chamadas ao Inter. O limite de requisições não é documentado; no passo 0,
// 7 s entre chamadas nunca deu 429. A carga de 2026 inteira são umas 6 chamadas (~40 s),
// dentro dos 150 s que a Edge Function tem.
const PAUSA_MS = 7_000;
const TAMANHO_PAGINA = 1000;
const LOTE_INSERT = 500;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-agendamento",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const responder = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Comparação em tempo constante: uma comparação comum para no primeiro caractere diferente,
// e o tempo de resposta vaza quanto do segredo foi acertado.
function iguais(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let dif = 0;
  for (let i = 0; i < x.length; i++) dif |= x[i] ^ y[i];
  return dif === 0;
}

async function quemChama(req: Request): Promise<"manual" | "agendado" | null> {
  const segredo = Deno.env.get("EXTRATO_SEGREDO_AGENDAMENTO") ?? "";
  const cabecalho = req.headers.get("x-agendamento");
  if (cabecalho !== null) {
    return segredo.length >= 32 && iguais(cabecalho, segredo) ? "agendado" : null;
  }

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  // Confere no próprio Auth do projeto: vale com JWT simétrico ou assimétrico, e com chave
  // de API antiga ou nova. Foi o que funcionou na função de teste do passo 0.
  const apikey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: { Authorization: auth, apikey },
  });
  await r.body?.cancel();
  return r.ok ? "manual" : null;
}

const SEGREDOS_INTER = [
  "INTER_CLIENT_ID",
  "INTER_CLIENT_SECRET",
  "INTER_CONTA",
  "INTER_CERT_B64",
  "INTER_KEY_B64",
];

// Conversa com o Inter. Cada erro vira ErroInter com um detalhe curto e sem segredo.
function clienteInter() {
  const clientId = Deno.env.get("INTER_CLIENT_ID")!;
  const clientSecret = Deno.env.get("INTER_CLIENT_SECRET")!;
  const conta = Deno.env.get("INTER_CONTA")!;
  // deno-lint-ignore no-explicit-any
  const http = (Deno as any).createHttpClient({
    cert: atob(Deno.env.get("INTER_CERT_B64")!),
    key: atob(Deno.env.get("INTER_KEY_B64")!),
  });
  const segredos = [clientId, clientSecret, conta];
  let token = "";
  let chamadas = 0;

  const limpar = (s: string) =>
    [...segredos, token].filter(Boolean).reduce((t, v) => t.split(v).join("[omitido]"), s);

  async function detalhe(r: Response): Promise<string> {
    const corpo = await r.text().catch(() => "");
    try {
      const j = JSON.parse(corpo);
      const razoes = (j.violacoes ?? []).map((v: { razao?: string }) => v.razao).filter(Boolean);
      return limpar([j.title, j.detail, ...razoes].filter(Boolean).join(" ")).slice(0, 300);
    } catch {
      return limpar(corpo).slice(0, 300);
    }
  }

  async function pedir(etapa: "token" | "extrato" | "saldo", caminho: string, init: RequestInit = {}) {
    if (chamadas++ > 0) await esperar(PAUSA_MS);
    const r = await fetch(`${INTER}${caminho}`, {
      ...init,
      client: http,
      signal: AbortSignal.timeout(30_000),
    } as RequestInit);
    if (!r.ok) throw new ErroInter(etapa, r.status, await detalhe(r));
    return r.json();
  }

  return {
    async entrar() {
      const j = await pedir("token", "/oauth/v2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "client_credentials",
          scope: "extrato.read",
        }).toString(),
      });
      token = j.access_token;
    },

    async extrato(de: string, ate: string): Promise<TransacaoInter[]> {
      const todas: TransacaoInter[] = [];
      for (let pagina = 0; ; pagina++) {
        const q = new URLSearchParams({
          dataInicio: de,
          dataFim: ate,
          pagina: String(pagina),
          tamanhoPagina: String(TAMANHO_PAGINA),
        });
        const j = await pedir("extrato", `/banking/v2/extrato/completo?${q}`, {
          headers: { Authorization: `Bearer ${token}`, "x-conta-corrente": conta },
        });
        todas.push(...(j.transacoes ?? []));
        if (j.ultimaPagina !== false || pagina + 1 >= (j.totalPaginas ?? 1)) return todas;
      }
    },

    async saldo(): Promise<Record<string, unknown>> {
      return await pedir("saldo", "/banking/v2/saldo", {
        headers: { Authorization: `Bearer ${token}`, "x-conta-corrente": conta },
      });
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return responder(405, { erro: "Use POST." });

  const disparo = await quemChama(req);
  if (!disparo) return responder(401, { erro: "Sessão ausente ou inválida. Entre de novo no sistema." });

  const chaveServico = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!chaveServico) {
    return responder(500, { erro: "A função não recebeu a chave de serviço do Supabase (SUPABASE_SERVICE_ROLE_KEY)." });
  }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, chaveServico, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: sync, error: erroSync } = await db
    .from("sincronizacoes_extrato")
    .insert({ disparo })
    .select("id")
    .single();
  if (erroSync) {
    return responder(500, { erro: `Não foi possível registrar a sincronização: ${erroSync.message}` });
  }

  let de: string | null = null;
  const ate = hojeEmBrasilia();
  let novas = 0;

  try {
    const faltando = SEGREDOS_INTER.filter((n) => !Deno.env.get(n));
    if (faltando.length) {
      throw new Error(`faltam os segredos ${faltando.join(", ")} em Edge Functions > Secrets.`);
    }

    const { data: cfg, error: erroCfg } = await db
      .from("configuracao_financeira")
      .select("extrato_inicio")
      .eq("id", 1)
      .single();
    if (erroCfg || !cfg?.extrato_inicio) {
      throw new Error("configuracao_financeira.extrato_inicio está vazio. A migration 011 foi aplicada?");
    }

    const { data: ultima, error: erroUltima } = await db
      .from("extrato_lancamentos")
      .select("data")
      .eq("empresa", EMPRESA)
      .order("data", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (erroUltima) throw new Error(erroUltima.message);

    de = inicioDaLeitura(ultima?.data ?? null, cfg.extrato_inicio);

    const inter = clienteInter();
    await inter.entrar();

    for (const [inicio, fim] of janelas(de, ate)) {
      const transacoes = await inter.extrato(inicio, fim);
      const linhas = semRepetidos(
        transacoes.map((t) => paraLancamento(t, EMPRESA)).filter((l): l is Lancamento => l !== null),
      );
      for (let i = 0; i < linhas.length; i += LOTE_INSERT) {
        const { data: inseridas, error } = await db
          .from("extrato_lancamentos")
          .upsert(linhas.slice(i, i + LOTE_INSERT), {
            onConflict: "empresa,id_banco",
            ignoreDuplicates: true,
          })
          .select("id");
        if (error) throw new Error(`o banco recusou os lançamentos: ${error.message}`);
        // Com ignoreDuplicates, só as linhas realmente inseridas voltam.
        novas += inseridas?.length ?? 0;
      }
    }

    const saldo = saldoDaConta(await inter.saldo());

    await db
      .from("sincronizacoes_extrato")
      .update({ terminada_em: new Date().toISOString(), de, ate, novas, saldo_banco: saldo })
      .eq("id", sync.id);

    return responder(200, { novas, de, ate, saldo_banco: saldo });
  } catch (e) {
    const erro = mensagemDeErro(e);
    await db
      .from("sincronizacoes_extrato")
      .update({ terminada_em: new Date().toISOString(), de, ate, novas, erro })
      .eq("id", sync.id);
    return responder(502, { erro, novas });
  }
});
