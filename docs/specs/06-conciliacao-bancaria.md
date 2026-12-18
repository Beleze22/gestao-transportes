# Spec 06 — Conciliação bancária da Rohan (espelho do extrato do Inter)

Rascunho para revisão (06/12/2026). Pré-requisito: Spec 05 aplicada.
Protótipo: ainda não existe. Se a tela for aprovada pelo texto, o protótipo pode ser dispensado.

## Problema

O sistema sabe quanto a Rohan faturou, gastou e deve à TransBeleze, mas não sabe o que de fato
passou pela conta. A conta da Rohan no Inter mistura frete da Rohan, frete da TransBeleze que
caiu na conta errada e é repassado, adiantamentos à TransBeleze que voltam em boleto com juros,
despesas pessoais pagas pela empresa e abastecimentos pagos por Pix a motoristas. Sem ligar
cada linha do extrato a uma explicação, não dá para responder perguntas simples, como "a
empresa aguenta uma retirada fixa de R$ 6 mil por mês?".

A análise manual do extrato de 2026 (feita em planilha, fora do sistema) levou horas e ainda
dependeu de suposições, porque o PDF não traz o pagador dos boletos nem diz o que é repasse,
adiantamento ou retirada.

## Escopo

| Lado | Afetado? | O quê |
| --- | --- | --- |
| Supabase | Sim | Tabelas `extrato_lancamentos`, `categorias_financeiras` e `sincronizacoes_extrato`; travas; view `extrato_resumo_mensal` |
| Sincronização | Sim (novo) | Edge Function do Supabase que lê o extrato e o saldo da API do Inter e grava no banco (decidido no passo 0) |
| Web | Sim | Tela "Conciliação" no grupo Financeiro, com o resumo do mês |
| Agente | Não | Está pausado e não lê essas tabelas |

Só a conta da Rohan. A TransBeleze não tem conta no Inter; a coluna `empresa` existe para
seguir a convenção das outras tabelas, não para uso agora.

Fica de fora: sugestão automática de categoria ou de vínculo (por regra ou por IA), relatório
de saúde financeira e importação de PDF pela tela.
Esses itens estão em "Depois desta spec".

## Passo 0 — Viabilidade (antes de qualquer código de tela)

A API de extrato do Inter exige certificado de cliente (mTLS) e OAuth2 por client credentials,
com escopo de leitura `extrato.read` (`GET /banking/v2/extrato` e `GET /banking/v2/saldo`). O
certificado e o secret **não podem ir para `src/`** nem para variável `VITE_`.

Há duas casas possíveis para a função, e uma prova curta decide:

1. **Supabase Edge Function** (preferida, segue o CLAUDE.md). O Deno aceita certificado de
   cliente por `Deno.createHttpClient({ cert, key })`, mas há relato antigo de a função não
   existir no runtime hospedado do Supabase. A prova: uma função mínima que pega o token e lê
   o saldo, publicada no projeto real.
2. **Netlify Function** (plano B). Node aceita certificado de cliente sem nada especial, o
   Netlify já publica a web e as variáveis sem `VITE_` ficam no servidor. Tem agendamento
   próprio.

O passo 0 também responde três perguntas sobre a API, que a migration depende:
- o extrato traz um **identificador estável por lançamento**? Se não, a chave de unicidade é
  um hash de (data, valor, descrição, posição no dia), com o risco descrito em Riscos;
- qual o **maior período por chamada** (define o tamanho das janelas da carga inicial);
- o extrato traz **nome e documento** da contraparte e o **nosso número** do boleto?

Pelo CLAUDE.md, criar a Edge Function precisa de aprovação. O resultado do passo 0 vai para o
fim desta spec antes de seguir.

**Na integração do Inter**, só leitura de extrato e saldo. Nenhuma permissão de pagamento ou
de envio de Pix. O pagador dos boletos já vem no extrato, então a leitura de cobranças não é
necessária.

## Modelo

- **Lançamento**: uma linha do extrato do Inter, com sinal (entrada positiva, saída negativa).
  Os campos que vêm do banco são imutáveis depois de gravados.
- **Explicação** de um lançamento: uma **categoria** (obrigatória para contar como explicado),
  uma **justificativa** em texto livre (obrigatória em "Outros") e, opcionalmente, um
  **vínculo** com o registro que já existe no sistema: a ordem recebida, a despesa ou o
  movimento entre empresas.
- **Sem explicação**: lançamento sem categoria. Não se grava status; ele é derivado.
- **Conferência de saldo**: saldo antes da primeira linha + soma das linhas = saldo informado
  pelo Inter na última sincronização. Se não bater, falta ou sobra linha no espelho.

## Mudanças no Supabase

Migration `agent/migrations/011_conciliacao_bancaria.sql`, aditiva, numa transação, com
reversão comentada no fim.

1. **`categorias_financeiras`**: `id`, `nome` (único), `grupo` (check), `ordem`, `ativa`.
   Grupos: `Receita da operação`, `Custos da operação`, `Entre empresas`, `Retiradas`,
   `Financiamentos e investimentos`, `Outros`. Carga inicial (conferida em 17/12/2026):

   | Grupo | Categorias |
   | --- | --- |
   | Receita da operação | Frete recebido; Outras receitas |
   | Custos da operação | Combustível; Motoristas e ajudantes; Manutenção e peças; Pedágio, estacionamento e rastreio; Seguros; Impostos e encargos; Contabilidade, banco e serviços; Cartão de crédito |
   | Entre empresas | Repasse à TransBeleze; Repasse da TransBeleze; Empréstimo à TransBeleze; Retorno de empréstimo da TransBeleze; Reembolso de despesas da TransBeleze; Pagamento de cartão gastos da TransBeleze; Entrada para pagamento de cartão TransBeleze |
   | Retiradas | Retirada da sócia; Contas pessoais pagas pela empresa |
   | Financiamentos e investimentos | Consórcio; Empréstimos e financiamentos |
   | Outros | Outros |

2. **`extrato_lancamentos`**:
   - do banco: `id`, `empresa` (default `Rohan`), `id_banco`, `data` (a de efetivação no
     Inter, quando o dinheiro mexeu no saldo), `valor` (≠ 0),
     `tipo_banco`, `descricao_banco`, `contraparte`, `documento_contraparte`, `nosso_numero`,
     `importado_em`. Toda linha vem da API (passo 0), então não há coluna de origem;
   - da conciliação: `categoria_id` (FK), `justificativa`, `ordem_id`, `despesa_id`,
     `movimento_id` (FKs com `on delete set null`), `conciliado_em`;
   - único em (`empresa`, `id_banco`).
3. **Trava `trv_extrato_lancamento`** (erros `TRV01`):
   - campos do banco não mudam depois do insert;
   - no máximo um vínculo por linha;
   - `ordem_id` só em entrada, e a ordem precisa estar `recebida`;
   - `despesa_id` só em saída;
   - `movimento_id`: saída exige `de_empresa = 'Rohan'`; entrada exige `para_empresa = 'Rohan'`;
   - categoria do grupo `Outros` exige justificativa;
   - `conciliado_em` é preenchido pela trigger quando a categoria é gravada, e limpo quando ela sai.
4. **`sincronizacoes_extrato`**: `id`, `iniciada_em`, `terminada_em`, `de`, `ate`,
   `novas` (quantas linhas entraram), `saldo_banco`, `erro`, `disparo` (`manual` ou `agendado`).
   É o que a tela usa para "Última sincronização" e para mostrar falha. Lição do FIX #18:
   tarefa que para de rodar não pode falhar em silêncio.
5. **View `extrato_resumo_mensal`**, `security_invoker = true`: por mês, grupo e categoria,
   a soma e a quantidade, com `Sem explicação` como uma categoria à parte. A soma de um mês é a
   variação do saldo nesse mês.
6. **Acesso**: RLS ativo nas três tabelas, policy para `authenticated`. Para `extrato_lancamentos`,
   `authenticated` recebe `select` e `update`; insert e delete, só a função de sincronização.
   Não há grant por coluna (decisão de 17/12/2026): com ele, o Postgres recusaria a web com
   `42501` antes da trava, e o critério 4 pede `TRV01` com mensagem legível. Quem protege os
   campos do banco é a trava do item 3, que vale também para a chave secreta.
   `categorias_financeiras`: select, insert e update (desativar em vez de apagar).
   `sincronizacoes_extrato`: só select.
7. **Saldo de partida** (decisão de 17/12/2026): `configuracao_financeira` ganha
   `extrato_inicio` (01/01/2026) e `extrato_saldo_inicial` (R$ 8.692,04, o saldo de
   31/12/2025). A view **`extrato_conferencia`**, `security_invoker = true`, devolve o saldo de
   partida, a soma das linhas, o saldo do Inter na última sincronização bem-sucedida e a
   diferença. É ela que a tela usa para o alerta de conferência.
8. **Ordem ligada não deixa de ser recebida** (decisão de 17/12/2026): trigger nova
   `trv_ordem_extrato` em `ordens_pagamento`, ao lado das duas que existem e sem mexer nelas.
   Recusa com `TRV01` desfazer o recebimento de ordem ligada a um lançamento do extrato.

Migration `agent/migrations/012_agendar_sincronizacao_extrato.sql`, à parte porque depende da
função publicada e de um segredo no Vault: ativa o `pg_net` e agenda a chamada diária da
função pelo `pg_cron`.

**Impacto na web:** só a tela nova. **Impacto no agente:** nenhum.

## Sincronização

- Uma Edge Function do Supabase (decidido no passo 0), com cinco segredos: client id, client
  secret, certificado e chave (PEM em base64) e conta corrente. O certificado vai por
  `Deno.createHttpClient`.
- Pega o token (escopo `extrato.read`), lê o extrato de **(última data importada − 7 dias)
  até hoje** e grava com `on conflict do nothing`. A sobreposição pega lançamento que o banco
  publica com atraso, sem duplicar. São 7 dias porque a data gravada é a de efetivação e o Inter
  filtra pela data da transação, que vem até 3 dias antes (decisão de 17/12/2026, abaixo).
- Lê o saldo e grava em `sincronizacoes_extrato`, com o número de linhas novas ou o erro.
- Disparo: botão "Sincronizar agora" na tela (exige sessão) e uma vez por dia pelo `pg_cron`.
  A verificação de JWT do Supabase fica desligada, porque o agendamento não tem sessão. A
  própria função aceita uma sessão de gerente, conferida no Auth, ou o segredo de agendamento
  (`EXTRATO_SEGREDO_AGENDAMENTO`, também guardado no Vault para o `pg_cron`). Sem nenhum dos
  dois, devolve 401.
- **Carga inicial**: de 01/01/2026 até hoje, pela própria API, em janelas de até 89 dias
  (4 chamadas para 2026). O passo 0 confirmou que a API alcança o começo do ano.

## Mudanças na web

**Menu**: item "Conciliação" no grupo Financeiro, depois de "Entre empresas", com o número de
lançamentos sem explicação. O comentário de `src/lib/navegacao.js` que diz que o menu está
completo deixa de valer.

**Cabeçalho**: título "Conciliação" e a frase "Extrato da conta da Rohan no Inter, com a
explicação de cada entrada e saída". À direita: saldo no Inter, "Sem explicação: N (R$ X)" e
"Sincronizado em dd/mm hh:mm", com o botão "Sincronizar agora". Se a última sincronização deu
erro, faixa de alerta com o erro. Se a conferência de saldo não bate, faixa de alerta com a
diferença.

**Lista do mês** (seletor de mês; "Sem explicação" por padrão, ou "Todas"):
- Colunas: data, contraparte (com o tipo do banco embaixo), valor (saída na cor `--despesa`),
  categoria, justificativa, vínculo.
- Categoria em Select agrupado por grupo. Justificativa curta na linha; abre Textarea para texto
  longo.
- "Ligar a…" abre um diálogo com candidatos por regra simples, sem IA: para entrada, ordens
  recebidas pela Rohan com o mesmo valor e `recebida_em` a até 5 dias; para saída, despesas com
  o mesmo valor e data a até 5 dias, e movimentos entre empresas do mesmo valor e data. Também
  é possível buscar a ordem pelo número.
- Ao categorizar, se houver outros lançamentos sem explicação da mesma contraparte **e no mesmo
  sentido** (saída com saída, entrada com entrada), oferecer "Usar <categoria> em outras
  saídas (ou entradas) de <contraparte>", com o total antes de confirmar. O sentido foi decidido
  em 17/12/2026: a mesma contraparte costuma ter categorias diferentes na ida e na volta (um
  repasse que sai e um reembolso que entra).
- O diálogo tem uma **faixa de valor** editável, que começa da metade ao dobro do valor da linha
  categorizada, e lista só as linhas dentro dela, com data, valor e uma caixa de seleção, todas
  marcadas no início. Só as marcadas recebem a categoria. Decidido em 18/12/2026: o mesmo
  motorista recebe combustível (R$ 300 a R$ 500) e pagamento (mais de R$ 1.000), e sem a faixa
  uma categoria iria para as duas coisas.
  É o que torna viável categorizar 1.000 linhas por ano.

**Resumo do mês** (cartão acima da lista): Receita da operação, Custos da operação, Resultado da
operação, Entre empresas, Retiradas, Financiamentos e investimentos, Outros, Sem explicação e
Variação do saldo, todos tirados de `extrato_resumo_mensal`. Com o mês todo explicado, esse
cartão responde a pergunta da retirada.

**Celular**: a lista vira cartões, com categoria e justificativa editáveis no cartão.

## Critérios de aceite

1. Passo 0 registrado no fim desta spec: onde a função roda e as respostas sobre identificador,
   período e contraparte.
2. Sincronizar duas vezes seguidas não cria nenhuma linha nova na segunda vez.
3. Depois da carga de 2026, saldo em 31/12/2025 (R$ 8.692,04) + soma das linhas = saldo do Inter
   na última sincronização, e a tela não mostra alerta de conferência.
4. Update de qualquer campo do banco é recusado com `TRV01`, pela web e pela chave secreta.
5. Vínculo inválido é recusado com `TRV01`: dois vínculos, ordem em saída, ordem não recebida,
   despesa em entrada, movimento na direção errada. "Outros" sem justificativa também.
6. Excluir a despesa, a ordem ou o movimento vinculado deixa a linha sem vínculo e mantém a
   categoria e a justificativa.
7. "Usar em N" muda só linhas sem categoria da mesma contraparte, do mesmo sentido e marcadas
   no diálogo (dentro da faixa de valor), e o N mostrado antes de confirmar é o número de linhas
   alteradas.
8. Em cada mês, a soma do resumo é a variação do saldo do mês, e "Sem explicação" é igual à soma
   das linhas sem categoria.
9. Falha na sincronização (certificado vencido, por exemplo) aparece na tela com a mensagem, e
   o registro fica em `sincronizacoes_extrato`.
10. Sem sessão: `GET` nas três tabelas e na view devolve `[]`; o botão de sincronizar sem sessão
    é recusado com 401.
11. Nenhum segredo do Inter em `src/`, em variável `VITE_` ou no `dist/` (busca no build).
12. No celular, a lista vira cartões editáveis.

## Como testar e ordem de deploy

1. Passo 0 e aprovação de onde a função mora.
2. Rodar a 011. Ela é aditiva: nenhuma tela atual muda.
3. Critérios 4 a 8 em SQL, dentro de `begin; … rollback;`
   (`docs/verificacoes/011-conciliacao-testes.sql`).
4. Publicar a função com os segredos e rodar a carga inicial. Critérios 2 e 3.
5. Rodar a 012, que agenda a sincronização diária.
6. Push na `stable` com a tela. Critérios 9 a 12 em produção.

O passo a passo, com o SQL e os comandos prontos, está em
`docs/verificacoes/011-conciliacao-deploy.md`.

## Riscos e reversão

| Risco | Consequência | Proteção |
| --- | --- | --- |
| Certificado vence (o do Inter tem validade) | Sincronização para | Erro visível na tela (critério 9) |
| Segredo no bundle | Qualquer um lê o extrato da empresa | Só leitura de extrato na integração; critério 11 |
| Lançamento publicado com atraso pelo banco | Linha faltando | Sobreposição de 7 dias; conferência de saldo |
| Categoria errada aplicada em massa | Resumo do mês errado | Total mostrado antes de confirmar; categoria pode ser trocada |

**Reversão.** Web: revert do commit. Banco: script comentado no fim da 011, que remove a view,
as triggers e as três tabelas. Função: despublicar e revogar a integração no Inter.

## Depois desta spec

- **07 — Sugestões.** Primeiro por regra, sem IA: a mesma contraparte ganha a última categoria
  usada, e boletos que casam com o valor de uma ordem recebem o vínculo sugerido. Depois, sob
  demanda, um botão "Pedir sugestões ao Claude": uma função servidora envia ao Claude os
  lançamentos sem explicação, as justificativas já escritas e os candidatos de vínculo. As
  sugestões vão para uma tabela própria, cada uma com o motivo, e só valem quando a usuária
  aceita. A função não grava categoria nem vínculo direto.
- **08 — Leitura do mês.** Números calculados em SQL sobre `extrato_resumo_mensal`: resultado da
  operação, retiradas, saldo entre empresas, quanto da TransBeleze está emprestado, reserva
  comparada ao custo mensal e quanto sobra para retirada. Um texto curto do Claude explicando o
  mês é opcional e gerado sob demanda. Os números nunca vêm do modelo.

## Resultado do passo 0

Prova local feita em 17/12/2026 (etapa A), só de leitura: um script Node fora do repositório
chamou a API do Inter com o certificado da integração. Foram 14 chamadas em duas rodadas, sem
erro 429 com 7 s entre elas.

**Integração.** Ela tem só o escopo de leitura de extrato e saldo, sem leitura de cobranças e
sem permissão de pagamento ou Pix. O token pedido com `scope=extrato.read` voltou com esse
escopo e dura 3600 s. As chamadas de banking exigem o cabeçalho `x-conta-corrente`. O
certificado vale de 17/12/2026 a **17/12/2027**: é a data do risco "Certificado vence".

**Onde a função mora** (pergunta 1): **Supabase Edge Function.** A etapa B publicou no projeto
real uma função mínima (`supabase/functions/inter-prova/index.ts`, no commit 2a57a58; saiu do
repositório quando a `sincronizar-extrato` ficou pronta), com os segredos do Inter em
Edge Functions > Secrets, e testou dois jeitos de mandar o certificado de cliente:
- `Deno.createHttpClient({ cert, key })` com `fetch`: token 200 e saldo 200. **Funciona.**
- `node:https` com `cert`/`key`: o Inter recusou o token com 400, provavelmente porque o
  runtime hospedado não envia o certificado por esse caminho. No Deno 2.9 local, o mesmo código
  funciona. A função definitiva usa só `Deno.createHttpClient`.

Ambiente: `supabase-edge-runtime-1.79.1`, compatível com o Deno 2.1.4. A verificação de JWT do
Supabase ficou ligada e aceita o token de sessão da web: sem sessão a chamada volta 401, com
sessão 200. Os segredos são `INTER_CLIENT_ID`, `INTER_CLIENT_SECRET`, `INTER_CONTA`,
`INTER_CERT_B64` e `INTER_KEY_B64`, os dois últimos em base64 numa linha. O plano grátis cabe
com folga: 500 mil chamadas por mês, 150 s e 2 s de CPU por chamada.

Ao publicar pelo editor do painel, o nome dado **na criação** vira a URL. Renomear depois muda
só o nome exibido. A função de teste foi criada como `super-responder` e renomeada para
`inter-prova`, e a URL continuou `/functions/v1/super-responder`.

**Identificador** (pergunta 2): `GET /banking/v2/extrato/completo` traz `idTransacao` em todas
as linhas, e ele é estável. Nas 101 linhas de um mês não houve repetição, e o mesmo lançamento
voltou com o mesmo id em leituras repetidas e em janelas diferentes (uma janela de 4 dias dentro
de uma de 31). O id é um texto em base64 de 56 caracteres. Decodificado, contém a conta e a data
do lançamento, então trate-o como opaco. Ele vira `id_banco`; o hash e a "posição no dia" não
são necessários. No mesmo mês, 2 linhas eram iguais em data, valor e descrição, e um hash
teria juntado as duas.

O `/banking/v2/extrato` simples não traz id nem detalhes. A sincronização usa só o
`/extrato/completo`.

**Período** (pergunta 3): o limite é de 89 dias entre `dataInicio` e `dataFim`. Com 90 dias a
API recusa com "Período máximo entre as datas é de 90 dias". `tamanhoPagina=1000` é aceito, e
89 dias deram 265 linhas, ou seja, uma página. A API alcança o começo do ano: a janela de 29/12/2025 a
05/01/2026 voltou com linhas desde 29/12/2025. A carga inicial cabe em 4 chamadas, uma
por trimestre, sem o PDF.

**Contraparte e nosso número** (pergunta 4): vêm em `detalhes`, com campos que mudam pelo tipo
de transação.

| `tipoTransacao` / `tipoOperacao` | Contraparte | Documento | Outros campos úteis |
| --- | --- | --- | --- |
| `PIX` / `C` | `nomePagador` | `cpfCnpjPagador` | `endToEndId` |
| `PIX` / `D` | `nomeRecebedor` | `cpfCnpjRecebedor` | `endToEndId`; `nomePagador` é a própria Rohan |
| `PAGAMENTO` / `D` (boleto pago) | `nomeDestinatario` | `cpfCnpj` | `juros`, `multa`, `valorOriginal` |
| `BOLETO_COBRANCA` / `C` (boleto recebido) | `nome` (o pagador) | `cpfCnpj` | `nossoNumero`, `seuNumero` |
| `OUTROS` / `D` | não vem | não vem | sem `detalhes`; só `titulo` e `descricao` |

Na linha: `idTransacao`, `dataInclusao` (com hora), `dataTransacao`, `dataEfetivacao`,
`tipoTransacao`, `tipoOperacao` (`C`/`D`), `valor`, `titulo`, `descricao`, `numeroDocumento`.
O `valor` vem como texto e sempre positivo: o sinal sai de `tipoOperacao`.

**Qual data gravar** (decidido em 17/12/2026): a `dataEfetivacao`. Em 2026, 72 das 1.066
linhas tinham `dataTransacao` diferente, sempre antes da efetivação e no máximo 3 dias; em 6
delas o mês muda (boleto pago no fim de um mês e compensado no começo do outro). Só a
efetivação faz o resumo de cada mês bater com a variação do saldo (critério 8). O filtro de
período da API é pela `dataTransacao`, por isso a sobreposição da sincronização é de 7 dias.
Nenhuma linha de 29 a 31/12/2025 tem efetivação em 2026, então o saldo de partida de
31/12/2025 continua valendo.

**O que isso mudou no resto da spec** (aplicado em 17/12/2026):
- O risco "API sem identificador por lançamento" deixa de existir.
- O pagador dos boletos já vem no extrato. O item "pagador dos boletos pela API de cobrança"
  de "Depois desta spec" não é mais necessário, e a integração não precisa de leitura de
  cobranças.
- O plano B da carga inicial (PDF) não é mais necessário.
- `seuNumero` dos boletos recebidos é um código digitado na emissão e não tem relação com a
  ordem (confirmado em 17/12/2026). Não é gravado.
