# Spec 05 — Repasses por ordem, antecipação e histórico por mês

Pré-requisito: Spec 03 aplicada (em produção desde outubro/2026).
Protótipo: `docs/design/prototipo/EntreEmpresasV2.dc.html`. Substitui a tela `EntreEmpresas.dc.html`.

## Problema

A tela "Entre empresas" é um extrato único em ordem crescente de data. Com dois meses de uso
ela já tem dezenas de linhas, o que importa hoje fica no fim da página, e não dá para conferir
de forma visual o que falta repassar nem o que cada repasse pagou.

A Spec 03 tratou o saldo como conta corrente, sem ligar repasse a ordem. A prática é outra:
**os repasses são feitos por ordem**, às vezes juntando uma ou duas recebidas no mesmo dia. A
exceção é a **antecipação**: um repasse feito antes de a ordem existir ou ser recebida, que deve
virar crédito e ser descontado depois. Hoje as antecipações não são registradas para não
confundir o saldo.

Também: o aviso de alíquota desatualizada só some editando o valor, mesmo quando a alíquota
continua a mesma no mês, e o texto do aviso tem erros de concordância.

## Escopo

| Lado | Afetado? | O quê |
| --- | --- | --- |
| Supabase | Sim | Coluna `ordens_pagamento.repasse_id`; tipo `repasse` passa a aceitar valor zero; função `registrar_repasse`; view de pendentes; carga inicial das ordens já repassadas |
| Web | Sim | Tela "Entre empresas" refeita (A repassar + Histórico por mês), registro de antecipação, confirmação de alíquota, contador no menu |
| Agente | Não | Está pausado e nunca leu essas tabelas. Ao voltar, nada muda para ele |

Fica de fora: repasse parcial de uma ordem (a ordem é quitada inteira ou fica pendente),
exportação do histórico, e qualquer mudança na regra de cálculo do devido da Spec 03.

## Modelo

- **Devido** de uma ordem: como na Spec 03, calculado pela view `devidos_entre_empresas`.
- **Ordem pendente**: tem devido e `repasse_id` vazio.
- **Repasse**: um movimento `tipo = 'repasse'` (já existe). Quando quita ordens, elas apontam
  para ele por `repasse_id`. Um repasse sem ordens é uma **antecipação**.
- **Crédito disponível** não é gravado. É calculado:
  `crédito = soma líquida das ordens pendentes − saldo da Spec 03`.
  Exemplo: duas ordens pendentes somando R$ 2.548 e uma antecipação de R$ 1.000 → saldo
  R$ 1.548 → crédito R$ 1.000. Ao registrar o repasse das duas, o valor sugerido é R$ 1.548.
- **Quitar só com crédito**: quando o crédito cobre as ordens escolhidas, o repasse é gravado
  com valor R$ 0,00 e as ordens apontam para ele. No histórico aparece "quitado com crédito".
- O saldo da Spec 03 continua igual e continua sendo a fonte da verdade do dinheiro.

## Mudanças no Supabase

Migration `agent/migrations/007_repasses_por_ordem.sql`, aditiva, rodada à mão no SQL Editor
dentro de uma transação, com reversão comentada no fim.

1. **`ordens_pagamento.repasse_id`**: bigint, opcional, FK para `movimentos_entre_empresas`
   com `on delete set null`, com índice. Excluir um repasse devolve as ordens dele para
   pendentes.
2. **Check de valor em `movimentos_entre_empresas`**: `valor > 0`, exceto `tipo = 'repasse'`,
   que aceita `valor >= 0`. Um repasse de valor zero só é criado pela função do item 3.
3. **Função `registrar_repasse(ordens bigint[], data date, valor numeric, observacao text)`**,
   `security invoker`, que numa única transação:
   - confere que cada ordem está `recebida`, não é de legado, tem devido e está pendente;
   - calcula a soma líquida das ordens e a direção (quem paga a quem);
   - recusa se `valor + crédito disponível < soma líquida` (não se quita mais do que foi pago);
   - recusa valor zero se o crédito não cobrir a soma;
   - cria o movimento (`de_empresa`/`para_empresa` pela direção) e grava `repasse_id` nas ordens;
   - devolve o id do repasse.
   Erros de regra usam o SQLSTATE `TRV01`, com mensagem pronta para a tela.
   A antecipação não passa pela função: é um insert comum de `repasse` sem ordens, valor > 0.
4. **Trava em `repasse_id`**: só a função grava esse campo (trigger que recusa mudança direta,
   exceto o `set null` do FK). Desfazer o recebimento de uma ordem já quitada é recusado com
   `TRV01`: primeiro exclui-se o repasse.
5. **View `repasses_pendentes`**, `security_invoker = true`: as ordens pendentes com devido,
   cliente, data do recebimento, direção, valor e como foi calculado.
6. **`aliquotas_repasse.atualizada_em`** passa a significar "última conferência". Confirmar a
   alíquota sem mudar o valor atualiza só esse campo. Nenhuma coluna nova.
7. **RLS**: nada novo além da view, que herda as policies por `security_invoker`. A função roda
   como o usuário logado.

**Carga inicial (backfill).** Os repasses de outubro e novembro já lançados não estão ligados a
ordens. Regra: toda ordem com devido recebida até a **última data em que o saldo zerou** é
marcada como quitada, apontando para o repasse que zerou o saldo naquela data. Pelas telas de
30/11, essa data é 27/11 (repasse de R$ 2.966,00); ficam pendentes só a #117 e a #120. O
Claude Code entrega uma consulta que mostra essa data e as ordens afetadas; a usuária confere
antes de rodar o update, que fica num bloco separado da migration.

**Impacto no agente:** nenhum.

## Mudanças na web

Conforme o protótipo `EntreEmpresasV2.dc.html` e o `docs/design.md`.

**Cabeçalho**: "Falta repassar" com a frase de direção e o valor líquido já descontado o
crédito, e uma linha explicando a conta ("R$ 2.548,00 em 2 ordens, menos R$ 1.000,00 de
crédito"). Sem pendências e sem crédito: "Nada a repassar".

**Aviso de alíquota**, reescrito: "A alíquota de repasse (9% nas duas empresas) não é conferida
desde dd/mm. Se continua a mesma, confirme; se mudou, atualize." Botões "Alterar" e
"Confirmar 9% para <mês>". O aviso segue a regra de 35 dias da Spec 03.

**A repassar** (sempre visível, no topo):
- Uma linha por ordem pendente, da mais antiga para a mais nova, com data do recebimento (e
  "há N dias" a partir de 3 dias), ordem e cliente com link, como foi calculado, quem deve a
  quem e valor.
- Caixas de seleção; todas marcadas por padrão.
- Etiqueta de crédito disponível, quando houver, com a data da antecipação.
- Rodapé: resumo da seleção e o botão "Registrar repasse de R$ X", com X = soma líquida menos
  o crédito (mínimo zero). O diálogo pede data e observação e permite mudar o valor (para mais,
  o excedente vira crédito; para menos, só até o limite que a função aceita).
- Botão secundário "Registrar antecipação": data, de, para, valor, observação.
- Sem pendências: a seção mostra "Nada a repassar" e, se houver, o crédito.

**Histórico** (abaixo):
- Agrupado por mês, do mais recente para o mais antigo. Cada mês mostra quantidade de ordens,
  total devido (pela data do recebimento), total repassado (pela data do repasse) e situação
  ("Tudo repassado" ou "Pendente R$ X").
- O mês atual vem aberto; os anteriores, recolhidos.
- Mês aberto: cada repasse com data, valor e as ordens que quitou (com link). Antecipação
  aparece como "Antecipação" com quanto ainda resta de crédito; repasse de valor zero como
  "Quitado com crédito". Ajustes aparecem no mês da data deles.
- Até 6 repasses por mês; "Mostrar mais" para o resto.
- Editar e excluir um repasse ficam no menu da linha. Excluir pede confirmação e avisa que
  as ordens voltam para "A repassar".
- "Lançar ajuste" passa para o cabeçalho do histórico, como link.

**Menu**: o item "Entre empresas" mostra o número de ordens pendentes.

**Detalhe da ordem**: quando quitada, mostra "Repassada em dd/mm" com link para o repasse.

## Critérios de aceite

1. Depois do backfill, "A repassar" mostra exatamente as ordens recebidas após a última data
   de saldo zero, e o saldo da Spec 03 não muda.
2. Registrar o repasse de duas ordens cria um movimento com o valor líquido e grava
   `repasse_id` nas duas; elas saem de "A repassar" e aparecem sob esse repasse no histórico.
3. Uma antecipação de R$ 1.000 com duas ordens pendentes de R$ 2.548 mostra crédito de
   R$ 1.000 e sugere repasse de R$ 1.548. Registrar zera saldo, pendências e crédito.
4. Com crédito maior que a seleção, o repasse é gravado com R$ 0,00 e o crédito restante
   aparece corretamente.
5. `registrar_repasse` recusa com `TRV01`: ordem não recebida, de legado, já quitada, ou valor
   mais crédito menor que a soma.
6. Update direto em `ordens_pagamento.repasse_id` é recusado; excluir o repasse devolve as
   ordens para pendentes.
7. Desfazer o recebimento de uma ordem quitada é recusado com `TRV01`.
8. Seleção com ordens nos dois sentidos registra o líquido, na direção certa.
9. Confirmar a alíquota sem mudar o valor some com o aviso e não altera nenhum devido.
10. O histórico de outubro mostra "Tudo repassado" e os totais batem com a soma da view de
    devidos e dos movimentos do mês.
11. Sem sessão, `GET` em `repasses_pendentes` devolve `[]`, e a chamada à função é recusada.
12. No celular, "A repassar" vira lista de cartões com seleção e o botão de registrar visível.

## Como testar e ordem de deploy

1. Backup das tabelas `ordens_pagamento` e `movimentos_entre_empresas` em CSV.
2. Rodar a 007 (sem o bloco de backfill). Ela é aditiva: a tela atual continua funcionando.
3. Rodar a consulta de conferência do backfill, conferir a data e as ordens, rodar o update.
4. Critérios 2 a 8 e 11 em SQL, dentro de `begin; … rollback;`.
5. Push na `stable` com a tela nova. Critérios 1, 9, 10 e 12 em produção.
6. A partir daí, registrar antecipações quando acontecerem.

## Riscos e reversão

| Risco | Consequência | Proteção |
| --- | --- | --- |
| Backfill com data errada | Ordens pagas aparecem pendentes, ou o contrário | Consulta de conferência antes do update; critério 1 |
| Quitar ordem sem pagar | Pendência some sem dinheiro | Função recusa valor + crédito < soma; critério 5 |
| Duas escritas soltas pela web | Repasse criado sem ordens ligadas, ou o contrário | Tudo dentro de `registrar_repasse`; critério 2 |
| Repasse de valor zero confundir o extrato | Linha sem sentido no histórico | Rótulo "Quitado com crédito" |
| Desfazer recebimento de ordem repassada | Repasse aponta para ordem sem devido | Trava; critério 7 |

**Reversão.** Web: revert do commit (a tela da Spec 03 volta e funciona, porque o saldo não
mudou). Banco: script comentado no fim da 007, que remove a função, a view, os triggers e
`repasse_id`, e restaura o check `valor > 0`. Antes, apagar ou converter os repasses de valor
zero, que violariam o check antigo.
