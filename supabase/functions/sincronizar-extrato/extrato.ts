// Regras puras da sincronização do extrato (spec 06). Nada aqui fala com a rede ou com o
// banco: é o que o extrato.test.ts confere com respostas fictícias do Inter.
//
// O formato da resposta foi levantado no passo 0 da spec (resultado no fim do
// docs/specs/06-conciliacao-bancaria.md): `GET /banking/v2/extrato/completo` traz
// `idTransacao` estável, `tipoOperacao` C/D, `valor` como texto sempre positivo e os dados de
// quem pagou ou recebeu em `detalhes`, com nomes de campo que mudam pelo tipo de transação.

// Maior intervalo aceito pelo Inter entre dataInicio e dataFim. Com 90 ele recusa ("Período
// máximo entre as datas é de 90 dias"); 89 foi aceito no passo 0.
export const MAX_DIAS_POR_CHAMADA = 89;

// Quantos dias para trás a sincronização relê, para pegar lançamento que o banco publica
// com atraso. Linha já gravada não duplica: o insert ignora `id_banco` repetido.
//
// São 7, e não 3, porque a data gravada é a de efetivação, e o Inter filtra o período pela
// data da transação. A efetivação vem até 3 dias depois da transação (conferido em
// 17/12/2026 no ano todo), então voltar 3 dias da última efetivação podia voltar 0 dias em
// data de transação. Com 7 sobram ao menos 4.
export const SOBREPOSICAO_DIAS = 7;

export type TransacaoInter = {
  idTransacao?: string;
  dataEfetivacao?: string;
  dataTransacao?: string;
  dataInclusao?: string;
  tipoTransacao?: string;
  tipoOperacao?: string;
  valor?: string | number;
  titulo?: string;
  descricao?: string;
  detalhes?: Record<string, unknown> | null;
};

export type Lancamento = {
  empresa: string;
  id_banco: string;
  data: string;
  valor: number;
  tipo_banco: string;
  descricao_banco: string | null;
  contraparte: string | null;
  documento_contraparte: string | null;
  nosso_numero: string | null;
};

// --- Datas (sempre "aaaa-mm-dd", sem hora) ---------------------------------------------

// Hoje no fuso de Brasília. O runtime roda em UTC: entre 21h e meia-noite, a data UTC já é
// o dia seguinte.
export function hojeEmBrasilia(agora = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(agora);
}

export function somarDias(iso: string, dias: number): string {
  const [a, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

const maior = (a: string, b: string) => (a > b ? a : b);
const menor = (a: string, b: string) => (a < b ? a : b);

// De onde a sincronização começa: a última data gravada menos a sobreposição, mas nunca
// antes do início do espelho. Tabela vazia = carga inicial, desde o início.
export function inicioDaLeitura(ultimaData: string | null, inicioEspelho: string): string {
  if (!ultimaData) return inicioEspelho;
  return maior(inicioEspelho, somarDias(ultimaData, -SOBREPOSICAO_DIAS));
}

// Quebra [de, ate] em janelas que o Inter aceita, sem buraco nem sobreposição.
export function janelas(de: string, ate: string): Array<[string, string]> {
  const lista: Array<[string, string]> = [];
  let inicio = de;
  while (inicio <= ate) {
    const fim = menor(somarDias(inicio, MAX_DIAS_POR_CHAMADA), ate);
    lista.push([inicio, fim]);
    inicio = somarDias(fim, 1);
  }
  return lista;
}

// --- Transação do Inter -> linha da tabela ---------------------------------------------

const texto = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t === "" ? null : t;
};

const primeiro = (detalhes: Record<string, unknown>, campos: string[]) => {
  for (const c of campos) {
    const v = texto(detalhes[c]);
    if (v) return v;
  }
  return null;
};

// Quem está do outro lado. Numa entrada é quem pagou; numa saída, quem recebeu. Os nomes
// de campo do passo 0:
//   PIX C ............ nomePagador / cpfCnpjPagador
//   PIX D ............ nomeRecebedor / cpfCnpjRecebedor (nomePagador é a própria Rohan)
//   PAGAMENTO D ...... nomeDestinatario / cpfCnpj
//   BOLETO_COBRANCA C  nome / cpfCnpj
//   OUTROS ........... sem detalhes (tarifas, por exemplo)
// A busca por lista de campos cobre também tipos que o passo 0 não viu (TED, por exemplo),
// desde que usem um desses nomes.
export function contraparteDe(t: TransacaoInter): { nome: string | null; documento: string | null } {
  const d = t.detalhes ?? {};
  if (t.tipoOperacao === "C") {
    return {
      nome: primeiro(d, ["nomePagador", "nome", "nomeEmpresaPagador"]),
      documento: primeiro(d, ["cpfCnpjPagador", "cpfCnpj"]),
    };
  }
  return {
    nome: primeiro(d, ["nomeRecebedor", "nomeDestinatario", "nome", "nomeEmpresaRecebedor"]),
    documento: primeiro(d, ["cpfCnpjRecebedor", "cpfCnpj"]),
  };
}

export class TransacaoInvalida extends Error {}

// Devolve null para lançamento de valor zero: a tabela não aceita, e ele não muda o saldo.
export function paraLancamento(t: TransacaoInter, empresa = "Rohan"): Lancamento | null {
  const id = texto(t.idTransacao);
  if (!id) throw new TransacaoInvalida("O Inter mandou um lançamento sem idTransacao.");

  // A data de efetivação, quando o dinheiro mexeu no saldo (decisão de 17/12/2026). É a que
  // faz o resumo de cada mês bater com a variação do saldo no Inter: em 2026, 72 de 1.066
  // linhas tinham a transação até 3 dias antes da efetivação, e 6 delas em outro mês.
  // Sem efetivação, cai para a data da transação e, por fim, para o dia da inclusão.
  const data = texto(t.dataEfetivacao)?.slice(0, 10) ?? texto(t.dataTransacao) ??
    texto(t.dataInclusao)?.slice(0, 10) ?? null;
  if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(data)) {
    throw new TransacaoInvalida(`O lançamento ${id} veio sem data válida.`);
  }

  const bruto = Number(String(t.valor ?? "").replace(",", "."));
  if (!Number.isFinite(bruto)) {
    throw new TransacaoInvalida(`O lançamento de ${data} veio com valor inválido.`);
  }
  const valor = Math.round(Math.abs(bruto) * 100) / 100;
  if (valor === 0) return null;

  let sinal: number;
  if (t.tipoOperacao === "C") sinal = 1;
  else if (t.tipoOperacao === "D") sinal = -1;
  else throw new TransacaoInvalida(`O lançamento de ${data} não diz se é entrada ou saída.`);

  const { nome, documento } = contraparteDe(t);

  return {
    empresa,
    id_banco: id,
    data,
    valor: sinal * valor,
    tipo_banco: texto(t.titulo) ?? texto(t.tipoTransacao) ?? "Lançamento",
    descricao_banco: texto(t.descricao),
    contraparte: nome,
    documento_contraparte: documento,
    nosso_numero: texto(t.detalhes?.nossoNumero),
  };
}

// Uma linha por `id_banco`: uma página repetida não pode mandar a mesma linha duas vezes
// no mesmo insert (o Postgres recusa o lote inteiro com "cannot affect row a second time").
export function semRepetidos(linhas: Lancamento[]): Lancamento[] {
  return [...new Map(linhas.map((l) => [l.id_banco, l])).values()];
}

// --- Saldo ------------------------------------------------------------------------------

// Disponível mais os bloqueados, sem o limite: é o dinheiro da conta, que a soma das linhas
// tem de explicar. O limite não é saldo.
export function saldoDaConta(s: Record<string, unknown>): number {
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const total = n(s.disponivel) + n(s.bloqueadoCheque) + n(s.bloqueadoJudicialmente) +
    n(s.bloqueadoAdministrativo);
  return Math.round(total * 100) / 100;
}

// --- Mensagens de erro para a tela ------------------------------------------------------

export class ErroInter extends Error {
  constructor(public etapa: "token" | "extrato" | "saldo", public status: number, detalhe: string) {
    super(detalhe);
  }
}

// O texto vai para `sincronizacoes_extrato.erro` e é mostrado na faixa da tela como está.
// Diz o que fazer, e nunca carrega segredo: o detalhe que vem do Inter é cortado e limpo
// antes de chegar aqui.
export function mensagemDeErro(e: unknown): string {
  if (e instanceof ErroInter) {
    if (e.status === 429) {
      return "O Inter limitou as consultas por agora. Tente sincronizar de novo daqui a alguns minutos.";
    }
    if (e.etapa === "token" && [400, 401, 403].includes(e.status)) {
      return `O Inter recusou o acesso (erro ${e.status}). Confira os segredos INTER_CLIENT_ID e INTER_CLIENT_SECRET e se o certificado ainda vale (vence em 17/12/2027).`;
    }
    if ([401, 403].includes(e.status)) {
      return `O Inter recusou a consulta ao ${e.etapa} (erro ${e.status}). Confira o segredo INTER_CONTA e as permissões da integração.`;
    }
    if (e.status >= 500) {
      return `O Inter está com problema agora (erro ${e.status}). A próxima sincronização tenta de novo.`;
    }
    return `O Inter respondeu com erro ${e.status} ao ${e.etapa}${e.message ? `: ${e.message}` : "."}`;
  }
  if (e instanceof TransacaoInvalida) {
    return `O extrato veio num formato inesperado: ${e.message} Nada foi gravado desta janela.`;
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (/certificate|handshake|tls|ssl/i.test(msg)) {
    return "O Inter recusou o certificado. Ele pode ter vencido (vence em 17/12/2027): gere um novo no Internet Banking e atualize INTER_CERT_B64 e INTER_KEY_B64.";
  }
  if (/timed out|timeout|aborted/i.test(msg)) {
    return "O Inter demorou demais para responder. A próxima sincronização tenta de novo.";
  }
  return `A sincronização falhou: ${msg}`;
}
