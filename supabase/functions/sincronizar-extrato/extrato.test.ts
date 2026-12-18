// Testes das regras puras da sincronização. Dados fictícios, no formato que o passo 0 da
// spec 06 levantou. Rodar a partir da raiz do repositório:
//   npx -y deno test supabase/functions/sincronizar-extrato/
import assert from "node:assert/strict";
import {
  contraparteDe,
  ErroInter,
  hojeEmBrasilia,
  inicioDaLeitura,
  janelas,
  MAX_DIAS_POR_CHAMADA,
  mensagemDeErro,
  paraLancamento,
  saldoDaConta,
  semRepetidos,
  somarDias,
  TransacaoInvalida,
} from "./extrato.ts";

const pixRecebido = {
  idTransacao: "AAA111",
  dataInclusao: "2026-12-17 18:15:39.000",
  dataTransacao: "2026-12-17",
  dataEfetivacao: "2026-12-17",
  tipoTransacao: "PIX",
  tipoOperacao: "C",
  valor: "1610.00",
  titulo: "Pix recebido",
  descricao: "Eventos Exemplo Ltda",
  detalhes: {
    nomePagador: "Eventos Exemplo Ltda",
    cpfCnpjPagador: "11222333000144",
    nomeEmpresaPagador: "BANCO FICTICIO",
    endToEndId: "E000",
    txId: "",
  },
};

const pixEnviado = {
  idTransacao: "BBB222",
  dataTransacao: "2026-12-16",
  tipoTransacao: "PIX",
  tipoOperacao: "D",
  valor: "300.00",
  titulo: "Pix enviado",
  descricao: "PIX ENVIADO - Posto Fictício",
  detalhes: {
    // No Pix enviado, o pagador é a própria Rohan: a contraparte é o recebedor.
    nomePagador: "ROHAN TRANSPORTES",
    cpfCnpjPagador: "99888777000166",
    nomeRecebedor: "Posto Fictício",
    cpfCnpjRecebedor: "55444333000122",
  },
};

const boletoPago = {
  idTransacao: "CCC333",
  dataTransacao: "2026-12-16",
  tipoTransacao: "PAGAMENTO",
  tipoOperacao: "D",
  valor: "479.90",
  titulo: "Pagamento efetuado",
  descricao: "SEGURADORA FICTICIA",
  detalhes: { nomeDestinatario: "Seguradora Fictícia", cpfCnpj: "12345678000199", nomeOrigem: "ROHAN" },
};

const boletoRecebido = {
  idTransacao: "DDD444",
  dataTransacao: "2026-12-14",
  tipoTransacao: "BOLETO_COBRANCA",
  tipoOperacao: "C",
  valor: "1310.50",
  titulo: "Boleto de cobrança recebido",
  descricao: "CLIENTE FICTICIO",
  detalhes: { nome: "Cliente Fictício", cpfCnpj: "12345678901", nossoNumero: "90800000001", seuNumero: "OS1" },
};

const tarifa = {
  idTransacao: "EEE555",
  dataTransacao: "2026-12-12",
  tipoTransacao: "OUTROS",
  tipoOperacao: "D",
  valor: "29.90",
  titulo: "Tarifa",
  descricao: "TARIFA PACOTE DE SERVIÇOS",
};

Deno.test("Pix recebido: entrada positiva, contraparte é quem pagou", () => {
  assert.deepEqual(paraLancamento(pixRecebido), {
    empresa: "Rohan",
    id_banco: "AAA111",
    data: "2026-12-17",
    valor: 1610,
    tipo_banco: "Pix recebido",
    descricao_banco: "Eventos Exemplo Ltda",
    contraparte: "Eventos Exemplo Ltda",
    documento_contraparte: "11222333000144",
    nosso_numero: null,
  });
});

Deno.test("Pix enviado: saída negativa, contraparte é quem recebeu, não a Rohan", () => {
  const l = paraLancamento(pixEnviado)!;
  assert.equal(l.valor, -300);
  assert.equal(l.contraparte, "Posto Fictício");
  assert.equal(l.documento_contraparte, "55444333000122");
});

Deno.test("Boleto pago: contraparte é o destinatário", () => {
  const l = paraLancamento(boletoPago)!;
  assert.equal(l.valor, -479.9);
  assert.equal(l.contraparte, "Seguradora Fictícia");
  assert.equal(l.documento_contraparte, "12345678000199");
});

Deno.test("Boleto recebido: contraparte é o pagador, com o nosso número", () => {
  const l = paraLancamento(boletoRecebido)!;
  assert.equal(l.valor, 1310.5);
  assert.equal(l.contraparte, "Cliente Fictício");
  assert.equal(l.nosso_numero, "90800000001");
});

Deno.test("Tarifa (OUTROS, sem detalhes): sem contraparte, com descrição", () => {
  const l = paraLancamento(tarifa)!;
  assert.equal(l.valor, -29.9);
  assert.equal(l.contraparte, null);
  assert.equal(l.documento_contraparte, null);
  assert.equal(l.descricao_banco, "TARIFA PACOTE DE SERVIÇOS");
});

Deno.test("Tipo que o passo 0 não viu usa os nomes de campo conhecidos", () => {
  const ted = { ...pixRecebido, tipoTransacao: "TED", detalhes: { nomePagador: "Fulano Fictício", cpfCnpj: "123" } };
  assert.deepEqual(contraparteDe(ted), { nome: "Fulano Fictício", documento: "123" });
});

Deno.test("A data gravada é a de efetivação, mesmo em outro mês que a transação", () => {
  const boleto = { ...pixRecebido, dataTransacao: "2026-02-27", dataEfetivacao: "2026-03-02" };
  assert.equal(paraLancamento(boleto)!.data, "2026-03-02");
});

Deno.test("Sem dataEfetivacao usa a dataTransacao; sem as duas, o dia da dataInclusao", () => {
  const { dataEfetivacao: _e, ...semEfetivacao } = pixRecebido;
  assert.equal(paraLancamento({ ...semEfetivacao, dataTransacao: "2026-12-16" })!.data, "2026-12-16");
  const { dataTransacao: _t, ...semData } = semEfetivacao;
  assert.equal(paraLancamento(semData)!.data, "2026-12-17");
});

Deno.test("Valor zero é ignorado (a tabela não aceita e não muda o saldo)", () => {
  assert.equal(paraLancamento({ ...pixRecebido, valor: "0.00" }), null);
});

Deno.test("Lançamento malformado é recusado com mensagem, não gravado torto", () => {
  assert.throws(() => paraLancamento({ ...pixRecebido, idTransacao: "" }), TransacaoInvalida);
  assert.throws(() => paraLancamento({ ...pixRecebido, valor: "abc" }), TransacaoInvalida);
  assert.throws(() => paraLancamento({ ...pixRecebido, tipoOperacao: "X" }), TransacaoInvalida);
  assert.throws(() => paraLancamento({ ...pixRecebido, dataEfetivacao: "17/12/2026" }), TransacaoInvalida);
});

Deno.test("Critério 2: a mesma transação lida duas vezes vira uma linha só", () => {
  const linhas = [pixRecebido, pixEnviado, pixRecebido].map((t) => paraLancamento(t)!);
  assert.deepEqual(semRepetidos(linhas).map((l) => l.id_banco), ["AAA111", "BBB222"]);
});

Deno.test("Janelas: o ano de 2026 cabe em 4 chamadas, sem buraco nem sobreposição", () => {
  const js = janelas("2026-01-01", "2026-12-17");
  assert.equal(js.length, 4);
  assert.equal(js[0][0], "2026-01-01");
  assert.equal(js.at(-1)![1], "2026-12-17");
  for (let i = 0; i < js.length; i++) {
    const [ini, fim] = js[i];
    const dias = (Date.parse(fim) - Date.parse(ini)) / 86_400_000;
    assert.ok(dias <= MAX_DIAS_POR_CHAMADA, `janela ${ini}–${fim} tem ${dias} dias`);
    if (i > 0) assert.equal(ini, somarDias(js[i - 1][1], 1));
  }
});

Deno.test("Janelas: um dia só vira uma janela de um dia", () => {
  assert.deepEqual(janelas("2026-12-17", "2026-12-17"), [["2026-12-17", "2026-12-17"]]);
});

Deno.test("Início da leitura: tabela vazia começa no início do espelho", () => {
  assert.equal(inicioDaLeitura(null, "2026-01-01"), "2026-01-01");
});

Deno.test("Início da leitura: volta 7 dias da última data, sem passar do início", () => {
  assert.equal(inicioDaLeitura("2026-12-17", "2026-01-01"), "2026-12-10");
  assert.equal(inicioDaLeitura("2026-01-02", "2026-01-01"), "2026-01-01");
});

Deno.test("Hoje em Brasília: às 23h de Brasília (2h UTC do dia seguinte) ainda é hoje", () => {
  assert.equal(hojeEmBrasilia(new Date("2026-12-18T02:00:00Z")), "2026-12-17");
  assert.equal(hojeEmBrasilia(new Date("2026-12-18T03:30:00Z")), "2026-12-18");
});

Deno.test("Saldo da conta: disponível + bloqueados, sem o limite", () => {
  assert.equal(
    saldoDaConta({ disponivel: 1000.1, bloqueadoCheque: 0, bloqueadoJudicialmente: 50, bloqueadoAdministrativo: 0.2, limite: 5000 }),
    1050.3,
  );
});

Deno.test("Critério 9: certificado recusado vira frase que diz o que fazer", () => {
  const m = mensagemDeErro(new TypeError("error sending request: invalid peer certificate"));
  assert.match(m, /certificado/);
  assert.match(m, /INTER_CERT_B64/);
});

Deno.test("Critério 9: credencial errada no token aponta os segredos", () => {
  const m = mensagemDeErro(new ErroInter("token", 401, "Unauthorized"));
  assert.match(m, /INTER_CLIENT_ID/);
  assert.match(m, /INTER_CLIENT_SECRET/);
});

Deno.test("Critério 9: limite de requisições pede para tentar depois", () => {
  assert.match(mensagemDeErro(new ErroInter("extrato", 429, "")), /alguns minutos/);
});
