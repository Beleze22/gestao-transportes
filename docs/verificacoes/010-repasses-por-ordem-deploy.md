# Repasses por ordem (spec 05-repasses-por-ordem): roteiro de deploy

A ordem é a da seção "Como testar e ordem de deploy" da spec. Os passos 1 a 4 são no banco,
**antes** do push; a web antiga continua funcionando durante todos eles.

Antes de começar: confira em `docs/verificacoes/010-repasses-por-ordem-testes.sql`, rodado
localmente num Postgres do Supabase, que os critérios 2 a 8 e 11 passam (40 de 40). O
backfill também foi ensaiado localmente, com dados parecidos com os de out–nov.

---

## 1. Backup

No Supabase, em **Table Editor**, exporte em CSV (botão **Export → Export to CSV**):

- `ordens_pagamento`
- `movimentos_entre_empresas`

Guarde fora do repositório; dado real não entra em commit.

## 2. Migration 010

SQL Editor → New query → cole `agent/migrations/010_repasses_por_ordem.sql` inteiro → Run.

O resultado é a conferência do fim: **sete linhas, todas com `ok = true`**. Se alguma vier
`false`, pare e me mande o resultado.

## 3. Backfill

Arquivo: `agent/migrations/010_repasses_por_ordem_backfill.sql`.

**3a.** Selecione só a **parte (a)** (do começo até a linha `PARTE (b) — O UPDATE`) e rode.
Confira:

- **linha "última data de saldo zero"**: a spec espera **2026-11-27**;
- **linha "continuam em A repassar"**: a spec espera **#117 e #120**;
- **seção "2 será quitada"**: cada ordem e o repasse ao qual vai ser ligada. Vale olhar se o
  repasse de cada ordem faz sentido com o que você lembra;
- **seção "4 repasse sem ordem"**: os repasses que vão aparecer no histórico como
  "Antecipação". Os de dentro de um ciclo já fechado aparecem com "crédito já usado"; o que
  vier depois do último zero é antecipação de verdade.

Anote o saldo (linha 4 do resumo).

**3b.** No topo da parte (b), preencha as duas constantes com os números marcados
`>> ANOTE`:

```sql
data_conferida date := date '2026-11-27';   -- o que a (a) mostrou
ordens_conferidas int := 0;   -- troque pelo número que a (a) mostrou
```

Selecione da linha `PARTE (b)` até o fim e rode. Se o banco tiver mudado entre a (a) e a
(b), ela aborta com a explicação e nada é gravado.

Resultado esperado: as ordens que continuam pendentes (#117 e #120), o saldo **igual** ao da
linha 4 da parte (a) e a quantidade de ordens quitadas.

## 4. Critérios 2 a 8 e 11 em SQL

SQL Editor → cole `docs/verificacoes/010-repasses-por-ordem-testes.sql` inteiro → Run.

O SQL Editor mostra o detalhe (40 linhas, as que falharam no topo). **Todas com
`passou = true`.** O script termina em `rollback`: nada do teste fica no banco.

Critério 11 também pela API, com a chave do bundle e sem sessão:

```bash
set -a; source .env.local; set +a
URL="$VITE_SUPABASE_URL"; ANON="$VITE_SUPABASE_KEY"

curl -s "$URL/rest/v1/repasses_pendentes?select=*" \
  -H "apikey: $ANON" -H "Authorization: Bearer $ANON"; echo

curl -s -X POST "$URL/rest/v1/rpc/registrar_repasse" \
  -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H "Content-Type: application/json" \
  -d '{"ordens":[117],"data":"2026-12-01","valor":1274}'; echo
```

Esperado: `[]` no primeiro; no segundo, um erro com `"code":"42501"` (permission denied).

## 5. Push e critérios em produção

Merge da branch `spec-05-repasses-por-ordem` na `stable` e push. Depois que o Netlify
publicar:

**Critério 1.** Abra Entre empresas. "A repassar" mostra só a #117 e a #120, e o cabeçalho
"Falta repassar" mostra o mesmo valor do saldo anotado no passo 3. O item do menu mostra
**2**.

**Critério 9.** Se o aviso de alíquota aparecer, rode antes, para anotar os devidos:

```sql
begin;
select count(*) as ordens, sum(valor) as soma_devidos from devidos_entre_empresas;
select empresa, aliquota, atualizada_em from aliquotas_repasse;
rollback;
```

Clique em **Confirmar 9% para dezembro**. O aviso some. Rode de novo a consulta: a soma dos
devidos é a mesma, a alíquota é a mesma e só `atualizada_em` mudou.

(Se o aviso não aparecer porque a alíquota foi conferida há menos de 35 dias, este critério
fica para a primeira vez que ele aparecer.)

**Critério 10.** No histórico, abra Outubro: tem de estar **"Tudo repassado"**. Os totais da
tela devem bater com:

```sql
begin;
select
  (select count(*) from devidos_entre_empresas
    where recebida_em >= '2026-10-01' and recebida_em < '2026-11-01') as ordens,
  (select sum(valor) from devidos_entre_empresas
    where recebida_em >= '2026-10-01' and recebida_em < '2026-11-01') as devido,
  (select coalesce(sum(valor), 0) from movimentos_entre_empresas
    where tipo = 'repasse' and data >= '2026-10-01' and data < '2026-11-01') as repassado,
  (select coalesce(sum(d.valor), 0) from devidos_entre_empresas d
     join ordens_pagamento o on o.id = d.ordem_id
    where o.repasse_id is null
      and d.recebida_em >= '2026-10-01' and d.recebida_em < '2026-11-01') as pendente;
rollback;
```

`pendente` = 0 é o "Tudo repassado". "Devido" soma as ordens dos dois sentidos, sem sinal;
num mês com ordens nos dois sentidos ele fica maior que "Repassado", porque o repasse sai
pelo líquido.

**Critério 12.** No celular (ou no DevTools, a 375 px): "A repassar" aparece como cartões,
cada um com a caixa de seleção, e o botão "Registrar repasse de R$ …" fica visível no rodapé
da seção, em largura total. O botão redondo "Nova viagem" fica por cima do conteúdo no canto
inferior direito; role a tela se ele cobrir o botão.

**Ciclo completo, quando a #117 e a #120 forem repassadas de verdade.** Marque as duas,
**Registrar repasse**, confira o valor sugerido, registre. Elas saem de "A repassar",
aparecem sob o repasse no histórico de novembro (ou dezembro, pela data), e o detalhe de cada
ordem mostra "Repassada em dd/mm" com o link. "Desfazer recebimento" some do detalhe delas.

## 6. Depois

Antecipações passam a ser registradas quando acontecem, pelo botão "Registrar antecipação".
Me diga a data em que a 010 e o backfill foram aplicados, para eu atualizar a tabela do
README.
