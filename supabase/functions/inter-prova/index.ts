// inter-prova — Edge Function TEMPORÁRIA do passo 0 da spec 06 (etapa B).
//
// O que faz: com sessão de gerente, pega o token do Inter (mTLS + client credentials) e lê o
// saldo, por dois caminhos de certificado de cliente, e diz qual funcionou no runtime hospedado
// do Supabase:
//   A) Deno.createHttpClient({ cert, key }) + fetch
//   B) node:https com cert/key
// Devolve só status e mensagens de erro; nunca o token, o saldo nem os segredos.
//
// Como publicar: pelo painel (Edge Functions > Deploy a new function > Via Editor), com o nome
// `inter-prova`. Segredos em Edge Functions > Secrets: INTER_CLIENT_ID, INTER_CLIENT_SECRET,
// INTER_CONTA, INTER_CERT_B64 e INTER_KEY_B64 (certificado e chave em base64, numa linha só).
//
// Impacto: nenhum no banco, na web ou no agente. Não lê nem grava tabela.
// Remoção: apagar a função no painel e este arquivo quando a função de sincronização de verdade
// for escrita. Os segredos ficam, porque a função definitiva usa os mesmos.

import https from "node:https";

const INTER = "cdpj.partners.bancointer.com.br";
const NOMES = ["INTER_CLIENT_ID", "INTER_CLIENT_SECRET", "INTER_CONTA", "INTER_CERT_B64", "INTER_KEY_B64"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
};
const responder = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo, null, 2), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });

// Confere a sessão no próprio Auth do projeto: vale com chave legada ou nova, com JWT
// simétrico ou assimétrico. Sem sessão válida, 401 (é o mesmo portão que o botão
// "Sincronizar agora" vai usar).
async function sessaoValida(req: Request): Promise<boolean> {
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const apikey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: { Authorization: auth, apikey },
  });
  return r.ok;
}

type Resultado = { token?: number | string; saldo?: number | string; erro?: string; detalhe?: unknown };

async function viaDeno(segredos: Record<string, string>, limpa: (s: string) => string): Promise<Resultado> {
  const res: Resultado = {};
  // deno-lint-ignore no-explicit-any
  const D = Deno as any;
  if (typeof D.createHttpClient !== "function") return { erro: "Deno.createHttpClient não existe neste runtime" };
  let client;
  try {
    client = D.createHttpClient({ cert: segredos.cert, key: segredos.key });
  } catch (e) {
    try {
      client = D.createHttpClient({ certChain: segredos.cert, privateKey: segredos.key });
      res.detalhe = `{cert,key} falhou (${limpa(String(e))}); {certChain,privateKey} aceito`;
    } catch (e2) {
      return { erro: `createHttpClient recusou o certificado: ${limpa(String(e2))}` };
    }
  }
  try {
    const t = await fetch(`https://${INTER}/oauth/v2/token`, {
      method: "POST",
      client,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: corpoToken(segredos),
      signal: AbortSignal.timeout(15000),
    } as RequestInit);
    res.token = t.status;
    const tj = await t.json().catch(() => null);
    if (!t.ok) return { ...res, erro: limpa(JSON.stringify(tj)).slice(0, 400) };
    const s = await fetch(`https://${INTER}/banking/v2/saldo`, {
      client,
      headers: { Authorization: `Bearer ${tj.access_token}`, "x-conta-corrente": segredos.conta },
      signal: AbortSignal.timeout(15000),
    } as RequestInit);
    res.saldo = s.status;
    await s.body?.cancel();
  } catch (e) {
    res.erro = limpa(String(e)).slice(0, 400);
  }
  return res;
}

function pedidoNode(
  segredos: Record<string, string>,
  metodo: string,
  caminho: string,
  headers: Record<string, string>,
  corpo?: string,
): Promise<{ status: number; texto: string }> {
  return new Promise((resolve, reject) => {
    const r = https.request(
      { host: INTER, path: caminho, method: metodo, headers, cert: segredos.cert, key: segredos.key, timeout: 15000 },
      (res) => {
        let texto = "";
        res.on("data", (c) => (texto += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, texto }));
      },
    );
    r.on("timeout", () => r.destroy(new Error("tempo esgotado")));
    r.on("error", reject);
    if (corpo) r.write(corpo);
    r.end();
  });
}

async function viaNode(segredos: Record<string, string>, limpa: (s: string) => string): Promise<Resultado> {
  const res: Resultado = {};
  try {
    const t = await pedidoNode(segredos, "POST", "/oauth/v2/token", {
      "Content-Type": "application/x-www-form-urlencoded",
    }, corpoToken(segredos));
    res.token = t.status;
    if (t.status !== 200) return { ...res, erro: limpa(t.texto).slice(0, 400) };
    const tok = JSON.parse(t.texto).access_token;
    const s = await pedidoNode(segredos, "GET", "/banking/v2/saldo", {
      Authorization: `Bearer ${tok}`,
      "x-conta-corrente": segredos.conta,
    });
    res.saldo = s.status;
  } catch (e) {
    res.erro = limpa(String(e)).slice(0, 400);
  }
  return res;
}

const corpoToken = (s: Record<string, string>) =>
  new URLSearchParams({
    client_id: s.clientId,
    client_secret: s.clientSecret,
    grant_type: "client_credentials",
    scope: "extrato.read",
  }).toString();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (!(await sessaoValida(req))) return responder(401, { erro: "Sessão ausente ou inválida." });

  const faltando = NOMES.filter((n) => !Deno.env.get(n));
  if (faltando.length) return responder(500, { erro: "Segredos ausentes", faltando });

  const segredos = {
    clientId: Deno.env.get("INTER_CLIENT_ID")!,
    clientSecret: Deno.env.get("INTER_CLIENT_SECRET")!,
    conta: Deno.env.get("INTER_CONTA")!,
    cert: atob(Deno.env.get("INTER_CERT_B64")!),
    key: atob(Deno.env.get("INTER_KEY_B64")!),
  };
  const valores = [segredos.clientId, segredos.clientSecret, segredos.conta];
  const limpa = (s: string) => valores.reduce((t, v) => t.split(v).join("[omitido]"), s);

  const pemOk = {
    cert: segredos.cert.includes("BEGIN CERTIFICATE"),
    key: /BEGIN (RSA |EC )?PRIVATE KEY/.test(segredos.key),
  };

  return responder(200, {
    deno: Deno.version,
    pem_decodificado: pemOk,
    A_deno_createHttpClient: await viaDeno(segredos, limpa),
    B_node_https: await viaNode(segredos, limpa),
    leitura: "token 200 e saldo 200 = caminho funciona no runtime hospedado",
  });
});
