-- Migration: conciliação bancária da Rohan — espelho do extrato do Inter
-- (docs/specs/06-conciliacao-bancaria.md)
--
-- Rode este script inteiro no Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Ele é ADITIVO: nenhuma tela atual muda, e a web antiga continua funcionando sem deploy.
--
-- O QUE FAZ
--   1. `categorias_financeiras` — as categorias que explicam um lançamento, em seis grupos,
--      com a carga conferida em 17/12/2026.
--   2. `extrato_lancamentos` — uma linha por lançamento do extrato do Inter. Os campos do
--      banco chegam pela Edge Function `sincronizar-extrato` e não mudam mais; os da
--      conciliação (categoria, justificativa, vínculo) são da tela.
--   3. Trava `trv_extrato_lancamento` — as regras da spec, com erro TRV01.
--   4. `sincronizacoes_extrato` — uma linha por sincronização, com o saldo do Inter ou o
--      erro. É o que a tela mostra em "Sincronizado em" e na faixa de falha (FIX #18:
--      tarefa que para não pode parar em silêncio).
--   5. Saldo de partida em `configuracao_financeira`: 01/01/2026 e R$ 8.692,04.
--   6. Trava `trv_ordem_extrato` — ordem ligada a um lançamento não deixa de ser recebida.
--   7. Views `extrato_resumo_mensal` e `extrato_conferencia`.
--   8. Acesso: RLS nas três tabelas. A web lê tudo, explica lançamentos e cadastra
--      categorias; só a função insere lançamentos e sincronizações.
--
-- POR QUE NÃO HÁ GRANT POR COLUNA (decisão de 17/12/2026)
-- A spec pedia `update` só nas colunas da conciliação. Com isso, mudar um campo do banco
-- pela web seria recusado pelo Postgres com 42501 ("permission denied"), antes da trava —
-- e o critério 4 pede TRV01 com mensagem legível. Quem protege os campos do banco é a
-- trava do item 3, que vale para a web e para a chave secreta (o agente, a função).
--
-- ONDE MORAM AS TRAVAS DA ORDEM, DEPOIS DESTA MIGRATION
-- Em TRÊS triggers de `ordens_pagamento`: `trv_ordem_transicao` (versão corrente na 007),
-- `trv_ordem_repasse` (010) e `trv_ordem_extrato` (nova, deste arquivo). Nenhuma das duas
-- antigas é tocada aqui.
--
-- IMPACTO NA WEB
-- Até o deploy da tela Conciliação, nenhum. Uma coisa que a web já faz passa a ser recusada
-- com TRV01 e mensagem legível: desfazer o recebimento de ordem ligada a um lançamento do
-- extrato. Antes da primeira sincronização nenhuma ordem está ligada, então nada muda.
-- `configuracao_financeira` ganha duas colunas; a web lê só `inicio_controle` dela.
--
-- IMPACTO NO AGENTE
-- Nenhum. Ele está pausado e não lê nem grava nenhuma destas tabelas, nem
-- `configuracao_financeira`. Se um dia gravar com a chave secreta, as travas valem igual.
--
-- IMPACTO NA EDGE FUNCTION `sincronizar-extrato`
-- Ela grava com a chave de serviço (ignora RLS) em `extrato_lancamentos` e
-- `sincronizacoes_extrato`, e lê `configuracao_financeira`. Precisa desta migration aplicada.
--
-- PRÉ-CONDIÇÕES: migrations 005 a 010 aplicadas.

begin;

-- 1. Categorias ---------------------------------------------------------------------------
create table if not exists categorias_financeiras (
  id bigint generated always as identity primary key,
  nome text not null unique check (btrim(nome) <> ''),
  grupo text not null check (grupo in (
    'Receita da operação',
    'Custos da operação',
    'Entre empresas',
    'Retiradas',
    'Financiamentos e investimentos',
    'Outros'
  )),
  -- Posição dentro do grupo, no Select da tela.
  ordem int not null default 0,
  -- Categoria não é apagada: um lançamento antigo pode usá-la. Desativada, some do Select.
  ativa boolean not null default true
);

comment on table categorias_financeiras is
  'Categorias que explicam um lançamento do extrato. Spec 06, migration 011.';

insert into categorias_financeiras (grupo, ordem, nome) values
  ('Receita da operação', 1, 'Frete recebido'),
  ('Receita da operação', 2, 'Outras receitas'),
  ('Custos da operação', 1, 'Combustível'),
  ('Custos da operação', 2, 'Motoristas e ajudantes'),
  ('Custos da operação', 3, 'Manutenção e peças'),
  ('Custos da operação', 4, 'Pedágio, estacionamento e rastreio'),
  ('Custos da operação', 5, 'Seguros'),
  ('Custos da operação', 6, 'Impostos e encargos'),
  ('Custos da operação', 7, 'Contabilidade, banco e serviços'),
  ('Custos da operação', 8, 'Cartão de crédito'),
  ('Entre empresas', 1, 'Repasse à TransBeleze'),
  ('Entre empresas', 2, 'Repasse da TransBeleze'),
  ('Entre empresas', 3, 'Empréstimo à TransBeleze'),
  ('Entre empresas', 4, 'Retorno de empréstimo da TransBeleze'),
  ('Entre empresas', 5, 'Reembolso de despesas da TransBeleze'),
  ('Entre empresas', 6, 'Pagamento de cartão gastos da TransBeleze'),
  ('Entre empresas', 7, 'Entrada para pagamento de cartão TransBeleze'),
  ('Retiradas', 1, 'Retirada da sócia'),
  ('Retiradas', 2, 'Contas pessoais pagas pela empresa'),
  ('Financiamentos e investimentos', 1, 'Consórcio'),
  ('Financiamentos e investimentos', 2, 'Empréstimos e financiamentos'),
  ('Outros', 1, 'Outros')
on conflict (nome) do nothing;

-- 2. Lançamentos --------------------------------------------------------------------------
create table if not exists extrato_lancamentos (
  id bigint generated always as identity primary key,

  -- Do banco. Gravados pela função e imutáveis depois (trava do item 3).
  empresa text not null default 'Rohan' check (empresa in ('Rohan', 'TransBeleze')),
  -- `idTransacao` do /banking/v2/extrato/completo: estável entre leituras e janelas
  -- (passo 0 da spec). Texto opaco: em base64, contém a conta e a data.
  id_banco text not null check (btrim(id_banco) <> ''),
  data date not null,
  -- Com sinal: entrada positiva, saída negativa. O Inter manda sempre positivo; o sinal
  -- vem de `tipoOperacao` (C/D), na função.
  valor numeric(14, 2) not null check (valor <> 0),
  -- O `titulo` do Inter ("Pix enviado", "Pagamento efetuado"), que a tela mostra embaixo da
  -- contraparte.
  tipo_banco text not null,
  descricao_banco text,
  -- Quem pagou ou recebeu. Vem vazio nos lançamentos do tipo OUTROS (tarifas, por exemplo).
  contraparte text,
  documento_contraparte text,
  nosso_numero text,
  importado_em timestamptz not null default now(),

  -- Da conciliação. Editados pela tela.
  categoria_id bigint references categorias_financeiras(id),
  justificativa text,
  ordem_id bigint references ordens_pagamento(id) on delete set null,
  despesa_id bigint references despesas(id) on delete set null,
  movimento_id bigint references movimentos_entre_empresas(id) on delete set null,
  -- Preenchido pela trava quando a categoria é gravada; limpo quando ela sai.
  conciliado_em timestamptz,

  constraint extrato_lancamento_unico unique (empresa, id_banco),
  -- A trava dá a mensagem boa; a constraint é o que não se desabilita.
  constraint extrato_um_vinculo check (num_nonnulls(ordem_id, despesa_id, movimento_id) <= 1)
);

comment on table extrato_lancamentos is
  'Espelho do extrato da conta da Rohan no Inter, uma linha por lançamento, com a explicação de cada um. Gravado pela Edge Function sincronizar-extrato. Spec 06, migration 011.';

create index if not exists extrato_lancamentos_data_idx on extrato_lancamentos (empresa, data);
create index if not exists extrato_lancamentos_contraparte_idx
  on extrato_lancamentos (contraparte) where categoria_id is null;
-- Os três abaixo servem ao `on delete set null` e à trava da ordem, que procuram por vínculo.
create index if not exists extrato_lancamentos_ordem_idx on extrato_lancamentos (ordem_id);
create index if not exists extrato_lancamentos_despesa_idx on extrato_lancamentos (despesa_id);
create index if not exists extrato_lancamentos_movimento_idx on extrato_lancamentos (movimento_id);

-- 3. Trava do lançamento ------------------------------------------------------------------
create or replace function trv_extrato_lancamento() returns trigger
language plpgsql as $$
declare
  ordem record;
  movimento record;
  grupo_categoria text;
begin
  -- Os campos do banco não mudam depois do insert (critério 4). A lista é explícita: uma
  -- coluna nova do banco que não entrar aqui fica editável, e isso tem de ser decisão.
  if tg_op = 'UPDATE' and (
       new.empresa is distinct from old.empresa
       or new.id_banco is distinct from old.id_banco
       or new.data is distinct from old.data
       or new.valor is distinct from old.valor
       or new.tipo_banco is distinct from old.tipo_banco
       or new.descricao_banco is distinct from old.descricao_banco
       or new.contraparte is distinct from old.contraparte
       or new.documento_contraparte is distinct from old.documento_contraparte
       or new.nosso_numero is distinct from old.nosso_numero
       or new.importado_em is distinct from old.importado_em) then
    raise exception using errcode = 'TRV01', message =
      'Data, valor, descrição e contraparte vêm do extrato do Inter e não podem ser alterados. Para explicar o lançamento, use a categoria, a justificativa e o vínculo.';
  end if;

  -- Justificativa só de espaços conta como vazia.
  new.justificativa := nullif(btrim(new.justificativa), '');

  if num_nonnulls(new.ordem_id, new.despesa_id, new.movimento_id) > 1 then
    raise exception using errcode = 'TRV01', message =
      'Um lançamento pode ser ligado a uma coisa só: uma ordem, uma despesa ou um movimento entre empresas. Tire o vínculo atual antes de ligar outro.';
  end if;

  -- As regras de vínculo só são conferidas quando o vínculo muda. O `set null` da FK (o
  -- registro ligado foi excluído) passa direto: o vínculo novo é vazio.
  if new.ordem_id is not null
     and (tg_op = 'INSERT' or new.ordem_id is distinct from old.ordem_id) then
    if new.valor < 0 then
      raise exception using errcode = 'TRV01', message =
        'Só entrada de dinheiro pode ser ligada a uma ordem. Este lançamento é uma saída.';
    end if;
    select id, status into ordem from ordens_pagamento where id = new.ordem_id;
    if ordem.id is not null and ordem.status <> 'recebida' then
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s está %s. Só ordem recebida pode ser ligada a um lançamento do extrato: registre o recebimento dela primeiro.',
        ordem.id, ordem.status);
    end if;
  end if;

  if new.despesa_id is not null
     and (tg_op = 'INSERT' or new.despesa_id is distinct from old.despesa_id)
     and new.valor > 0 then
    raise exception using errcode = 'TRV01', message =
      'Só saída de dinheiro pode ser ligada a uma despesa. Este lançamento é uma entrada.';
  end if;

  if new.movimento_id is not null
     and (tg_op = 'INSERT' or new.movimento_id is distinct from old.movimento_id) then
    select id, de_empresa, para_empresa into movimento
      from movimentos_entre_empresas where id = new.movimento_id;
    if movimento.id is not null then
      if new.valor < 0 and movimento.de_empresa <> new.empresa then
        raise exception using errcode = 'TRV01', message = format(
          'Esta saída é da conta da %s, mas o movimento vai da %s para a %s. Ligue a um movimento que sai da %s.',
          new.empresa, movimento.de_empresa, movimento.para_empresa, new.empresa);
      end if;
      if new.valor > 0 and movimento.para_empresa <> new.empresa then
        raise exception using errcode = 'TRV01', message = format(
          'Esta entrada é da conta da %s, mas o movimento vai da %s para a %s. Ligue a um movimento que chega à %s.',
          new.empresa, movimento.de_empresa, movimento.para_empresa, new.empresa);
      end if;
    end if;
  end if;

  if new.categoria_id is not null then
    select grupo into grupo_categoria from categorias_financeiras where id = new.categoria_id;
    if grupo_categoria = 'Outros' and new.justificativa is null then
      raise exception using errcode = 'TRV01', message =
        'Na categoria Outros, escreva uma justificativa dizendo o que é este lançamento.';
    end if;
  end if;

  -- Explicado = tem categoria. A data é a da primeira vez que a categoria foi gravada;
  -- trocar uma categoria por outra não muda a data.
  if new.categoria_id is null then
    new.conciliado_em := null;
  elsif tg_op = 'INSERT' or old.categoria_id is null then
    new.conciliado_em := now();
  else
    new.conciliado_em := old.conciliado_em;
  end if;

  return new;
end $$;

drop trigger if exists trv_extrato_lancamento on extrato_lancamentos;
create trigger trv_extrato_lancamento
  before insert or update on extrato_lancamentos
  for each row execute function trv_extrato_lancamento();

-- 4. Sincronizações -----------------------------------------------------------------------
create table if not exists sincronizacoes_extrato (
  id bigint generated always as identity primary key,
  iniciada_em timestamptz not null default now(),
  terminada_em timestamptz,
  -- Período pedido ao Inter.
  de date,
  ate date,
  -- Quantas linhas entraram. Zero numa sincronização repetida (critério 2).
  novas int,
  -- Disponível + bloqueados, sem o limite: é o que a soma das linhas tem de explicar.
  saldo_banco numeric(14, 2),
  -- Mensagem para a tela, escrita pela função. Vazio = deu certo.
  erro text,
  disparo text not null check (disparo in ('manual', 'agendado'))
);

comment on table sincronizacoes_extrato is
  'Uma linha por sincronização do extrato do Inter, com o saldo ou o erro. Spec 06, migration 011.';

create index if not exists sincronizacoes_extrato_iniciada_idx
  on sincronizacoes_extrato (iniciada_em desc);

-- 5. Saldo de partida ---------------------------------------------------------------------
alter table configuracao_financeira
  add column if not exists extrato_inicio date,
  add column if not exists extrato_saldo_inicial numeric(14, 2);

comment on column configuracao_financeira.extrato_inicio is
  'Primeiro dia do espelho do extrato do Inter. A carga inicial começa aqui. Spec 06.';
comment on column configuracao_financeira.extrato_saldo_inicial is
  'Saldo da conta da Rohan no Inter no fim do dia anterior a extrato_inicio. Base da conferência de saldo. Spec 06.';

update configuracao_financeira
   set extrato_inicio = coalesce(extrato_inicio, date '2026-01-01'),
       extrato_saldo_inicial = coalesce(extrato_saldo_inicial, 8692.04)
 where id = 1;

-- 6. Trava da ordem ligada ----------------------------------------------------------------
-- Trigger à parte, como a `trv_ordem_repasse` da 010, para não criar uma versão nova de
-- `trv_ordem_transicao`.
create or replace function trv_ordem_extrato() returns trigger
language plpgsql as $$
declare
  data_lancamento date;
begin
  if old.status = 'recebida' and new.status is distinct from 'recebida' then
    select data into data_lancamento
      from extrato_lancamentos where ordem_id = old.id
     order by data limit 1;
    if data_lancamento is not null then
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s está ligada ao lançamento de %s na Conciliação. Tire o vínculo lá antes de desfazer o recebimento.',
        old.id, to_char(data_lancamento, 'DD/MM/YYYY'));
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trv_ordem_extrato on ordens_pagamento;
create trigger trv_ordem_extrato
  before update on ordens_pagamento
  for each row execute function trv_ordem_extrato();

-- 7. Views --------------------------------------------------------------------------------
-- `security_invoker = true`: rodam com o RLS de quem consulta. Sem sessão, saem vazias.

-- Por mês, grupo e categoria. Linha sem categoria entra como "Sem explicação". A soma de
-- todas as linhas de um mês é a variação do saldo nesse mês (critério 8).
create or replace view extrato_resumo_mensal with (security_invoker = true) as
select
  l.empresa,
  date_trunc('month', l.data)::date as mes,
  coalesce(c.grupo, 'Sem explicação') as grupo,
  coalesce(c.nome, 'Sem explicação') as categoria,
  c.id as categoria_id,
  sum(l.valor) as total,
  count(*) as quantidade
from extrato_lancamentos l
left join categorias_financeiras c on c.id = l.categoria_id
group by l.empresa, date_trunc('month', l.data), c.grupo, c.nome, c.id;

-- Saldo de partida + soma das linhas = saldo do Inter na última sincronização que deu
-- certo (critério 3). Diferença diferente de zero: falta ou sobra linha no espelho.
create or replace view extrato_conferencia with (security_invoker = true) as
with ultima as (
  select s.saldo_banco, s.terminada_em
    from sincronizacoes_extrato s
   where s.erro is null and s.saldo_banco is not null and s.terminada_em is not null
   order by s.terminada_em desc
   limit 1
),
soma as (
  select coalesce(sum(l.valor), 0) as total, count(*) as linhas
    from extrato_lancamentos l, configuracao_financeira cfg
   where cfg.id = 1 and l.empresa = 'Rohan' and l.data >= cfg.extrato_inicio
)
select
  cfg.extrato_inicio,
  cfg.extrato_saldo_inicial,
  soma.total as soma_lancamentos,
  soma.linhas as lancamentos,
  u.saldo_banco,
  u.terminada_em as sincronizado_em,
  cfg.extrato_saldo_inicial + soma.total - u.saldo_banco as diferenca
from configuracao_financeira cfg
cross join soma
left join ultima u on true
where cfg.id = 1;

-- 8. Acesso -------------------------------------------------------------------------------
alter table categorias_financeiras enable row level security;
alter table extrato_lancamentos enable row level security;
alter table sincronizacoes_extrato enable row level security;

drop policy if exists "gerentes autenticados" on categorias_financeiras;
create policy "gerentes autenticados" on categorias_financeiras
  for all to authenticated using (true) with check (true);

drop policy if exists "gerentes leem" on extrato_lancamentos;
create policy "gerentes leem" on extrato_lancamentos
  for select to authenticated using (true);
drop policy if exists "gerentes explicam" on extrato_lancamentos;
create policy "gerentes explicam" on extrato_lancamentos
  for update to authenticated using (true) with check (true);

drop policy if exists "gerentes leem" on sincronizacoes_extrato;
create policy "gerentes leem" on sincronizacoes_extrato
  for select to authenticated using (true);

-- O Supabase dá todos os privilégios a anon e authenticated em tabela nova do `public`. Aqui
-- eles são tirados e devolvidos só no que cada papel usa. A chave de serviço da função
-- (service_role) fica com os privilégios padrão e ignora o RLS.
revoke all on categorias_financeiras, extrato_lancamentos, sincronizacoes_extrato
  from anon, authenticated;
revoke all on extrato_resumo_mensal, extrato_conferencia from anon, authenticated;

-- `anon` (o site sem login) fica com `select` e nenhuma policy: o GET sem sessão volta 200
-- com lista vazia, como nas outras tabelas desde a 004 (critério 10). Sem o grant, voltaria
-- erro 42501 — também fechado, mas diferente do resto do sistema e do que a spec pede.
grant select on categorias_financeiras, extrato_lancamentos, sincronizacoes_extrato,
  extrato_resumo_mensal, extrato_conferencia to anon;

grant select, insert, update on categorias_financeiras to authenticated;
grant select, update on extrato_lancamentos to authenticated;
grant select on sincronizacoes_extrato to authenticated;
grant select on extrato_resumo_mensal, extrato_conferencia to authenticated;

commit;

-- Conferência automática. É consulta, e não `raise notice`: o SQL Editor do Supabase
-- descarta notices e mostra só o resultado da última consulta.
-- Esperado: dez linhas, todas com ok = true.
select item, esperado, obtido, obtido = esperado as ok
from (
  values
    ('22 categorias carregadas',
     '22',
     (select count(*)::text from categorias_financeiras)),

    ('extrato ainda vazio (a carga é pela função)',
     '0',
     (select count(*)::text from extrato_lancamentos)),

    ('saldo de partida gravado',
     '2026-01-01 8692.04',
     (select extrato_inicio || ' ' || extrato_saldo_inicial from configuracao_financeira where id = 1)),

    ('RLS ativo nas três tabelas',
     '3',
     (select count(*)::text from pg_class
       where relname in ('categorias_financeiras', 'extrato_lancamentos', 'sincronizacoes_extrato')
         and relrowsecurity)),

    ('views com security_invoker',
     '2',
     (select count(*)::text from pg_class
       where relname in ('extrato_resumo_mensal', 'extrato_conferencia')
         and 'security_invoker=true' = any(coalesce(reloptions, '{}')))),

    ('anon não altera lançamentos',
     'false',
     has_table_privilege('anon', 'extrato_lancamentos', 'update')::text),

    ('gerente não insere lançamentos',
     'false',
     has_table_privilege('authenticated', 'extrato_lancamentos', 'insert')::text),

    ('gerente não apaga lançamentos',
     'false',
     has_table_privilege('authenticated', 'extrato_lancamentos', 'delete')::text),

    ('triggers criadas',
     '2',
     (select count(*)::text from pg_trigger
       where tgname in ('trv_extrato_lancamento', 'trv_ordem_extrato') and not tgisinternal)),

    ('conferência sem sincronização ainda',
     'sem saldo do Inter',
     (select case when saldo_banco is null then 'sem saldo do Inter' else 'com saldo' end
        from extrato_conferencia))
) as t(item, esperado, obtido);

-- Os critérios 4 a 8 e a parte de banco do 10 têm script próprio em
-- docs/verificacoes/011-conciliacao-testes.sql, todo dentro de begin/rollback.

-- Reversão. A tela Conciliação precisa ser revertida ANTES (ela lê as tabelas e as views), e
-- a 012 também (o agendamento chama a função, que grava aqui). Antes de rodar, exporte as
-- explicações, que são trabalho manual e não voltam do Inter:
--   select id_banco, data, valor, contraparte, categoria_id, justificativa,
--          ordem_id, despesa_id, movimento_id
--     from extrato_lancamentos where categoria_id is not null or justificativa is not null;
--
--   begin;
--   drop view if exists extrato_conferencia;
--   drop view if exists extrato_resumo_mensal;
--   drop trigger if exists trv_ordem_extrato on ordens_pagamento;
--   drop function if exists trv_ordem_extrato();
--   drop table if exists extrato_lancamentos;
--   drop function if exists trv_extrato_lancamento();
--   drop table if exists sincronizacoes_extrato;
--   drop table if exists categorias_financeiras;
--   alter table configuracao_financeira
--     drop column if exists extrato_inicio,
--     drop column if exists extrato_saldo_inicial;
--   commit;
