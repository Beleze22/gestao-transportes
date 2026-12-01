-- Migration: repasses ligados às ordens que quitam, antecipação e crédito
-- (docs/specs/05-repasses-por-ordem.md)
--
-- Rode este script inteiro no Supabase Dashboard -> SQL Editor -> New query -> Run.
-- Ele é ADITIVO: a tela da spec 03 continua funcionando depois dele, sem deploy da web.
--
-- ATENÇÃO AO NÚMERO: a spec pede "007_repasses_por_ordem.sql", mas a 007 (repasses da
-- spec 03), a 008 (pg_cron) e a 009 (estacionamento) já existem e estão aplicadas. Esta é a
-- 010. A carga inicial das ordens já repassadas NÃO está aqui: fica em
-- 010_repasses_por_ordem_backfill.sql, para ser conferida antes de rodar.
--
-- O QUE FAZ
--   1. `ordens_pagamento.repasse_id` — o repasse que quitou a ordem. Vazio = pendente.
--      `on delete set null`: excluir o repasse devolve as ordens para "A repassar".
--   2. O tipo `repasse` passa a aceitar valor zero ("quitado com crédito"). Ajuste continua
--      exigindo valor > 0.
--   3. `registrar_repasse(ordens, data, valor, observacao)` — a ÚNICA forma de ligar ordens
--      a um repasse. Confere as ordens, calcula o líquido e a direção, usa o crédito, cria o
--      movimento e grava `repasse_id`, tudo numa transação só.
--   4. Travas: `repasse_id` só muda pela função (ou pelo `set null` da FK); ordem quitada
--      não volta de `recebida`; repasse que quitou ordens só muda data e observação.
--   5. `repasses_pendentes` — as ordens recebidas com devido e sem repasse.
--
-- O CRÉDITO NÃO É GRAVADO
-- É derivado, como na spec:  crédito = soma líquida das pendentes − saldo da spec 03.
-- No sentido TB -> Rohan da view de saldo, positivo é crédito da TransBeleze e negativo é
-- crédito da Rohan. Um ajuste também entra aí: "TB passa a dever R$ 300" aparece como
-- crédito de R$ 300 da Rohan, o que está certo — a Rohan desconta esse valor do próximo
-- repasse que fizer. A função só usa o crédito de QUEM PAGA, e nunca negativo: uma dívida
-- de ajuste não impede quitar uma ordem, só continua no saldo.
--
-- O SALDO DA SPEC 03 NÃO MUDA
-- `saldo_entre_empresas` não lê `repasse_id`. Nada aqui altera o dinheiro: só liga
-- repasses que já existem (ou que vão existir) às ordens que eles pagaram.
--
-- A MARCA "trv.registrar_repasse"
-- A função liga um parâmetro de sessão local à transação (`set_config(..., true)`) e as
-- triggers só aceitam escrita em `repasse_id`, ou repasse de valor zero, com ele ligado.
-- Pela API não há como ligá-lo: o PostgREST só expõe o schema `public`, e `set_config`
-- mora no `pg_catalog`. Só o SQL Editor consegue — e é por ele que o backfill liga a marca,
-- de propósito.
--
-- ONDE MORAM AS TRAVAS DA ORDEM, DEPOIS DESTA MIGRATION
-- Em DUAS triggers de `ordens_pagamento`: `trv_ordem_transicao` (versão corrente na 007,
-- intocada aqui) e `trv_ordem_repasse` (nova, deste arquivo). A trava nova é uma trigger à
-- parte justamente para não criar uma quarta versão de `trv_ordem_transicao`.
-- `trv_movimento_entre_empresas` tem a versão corrente NESTE arquivo (a da 007 ficou velha).
--
-- IMPACTO NA WEB
-- A web antiga (spec 03) continua funcionando: nenhuma coluna existente muda de sentido. Duas
-- coisas que ela faz passam a ser recusadas com TRV01 e mensagem legível: desfazer o
-- recebimento de ordem já quitada e mudar valor ou direção de repasse que quitou ordens.
-- Antes do backfill nenhuma ordem está quitada, então nada disso acontece.
-- A web nova (spec 05) chama `registrar_repasse` por RPC e lê `repasses_pendentes`.
--
-- IMPACTO NO AGENTE
-- Nenhum. Ele está pausado e nunca leu nem gravou `ordens_pagamento`,
-- `movimentos_entre_empresas` ou as views de repasse.
--
-- PRÉ-CONDIÇÕES: migrations 005 a 009 aplicadas.

begin;

-- 1. A ligação da ordem com o repasse -----------------------------------------------------
alter table ordens_pagamento
  add column if not exists repasse_id bigint
    references movimentos_entre_empresas(id) on delete set null;

create index if not exists ordens_pagamento_repasse_idx
  on ordens_pagamento (repasse_id);

comment on column ordens_pagamento.repasse_id is
  'Repasse que quitou o devido desta ordem. Vazio com devido = pendente. Gravado só por registrar_repasse(). Spec 05.';

-- 2. Valor zero no repasse ----------------------------------------------------------------
-- A constraint é a rede de segurança; quem diz QUANDO o zero vale é a trigger do item 4.
alter table movimentos_entre_empresas drop constraint if exists movimento_valor_positivo;
alter table movimentos_entre_empresas drop constraint if exists movimento_valor_valido;
alter table movimentos_entre_empresas add constraint movimento_valor_valido
  check (valor > 0 or (tipo = 'repasse' and valor = 0));

-- 3. Moeda nas mensagens ------------------------------------------------------------------
-- "R$ 1.548,00". No `to_char`, vírgula e ponto são separadores fixos (G e D é que dependem do
-- locale do servidor); o `translate` troca um pelo outro para o formato brasileiro.
create or replace function trv_brl(v numeric) returns text
language sql immutable as $$
  select 'R$ ' || translate(to_char(v, 'FM999,999,999,990.00'), ',.', '.,')
$$;

-- 4. Trava dos movimentos — versão corrente -----------------------------------------------
-- Igual à da 007, mais: o repasse de valor zero (só pela função) e a trava do repasse que
-- já quitou ordens.
create or replace function trv_movimento_entre_empresas() returns trigger
language plpgsql as $$
declare
  pela_funcao boolean := coalesce(current_setting('trv.registrar_repasse', true), '') = 'on';
  ordens_ligadas int;
begin
  if new.de_empresa = new.para_empresa then
    raise exception using errcode = 'TRV01', message =
      'Um movimento vai de uma empresa para a outra. Escolha empresas diferentes.';
  end if;

  if new.valor is null or new.valor < 0 then
    raise exception using errcode = 'TRV01', message =
      'Informe um valor maior que zero.';
  end if;

  -- [spec 05] Zero só existe como "quitado com crédito", e quem o cria é a função. Editar
  -- data ou observação de um que já existe não conta como criar: o valor não mudou.
  if new.valor = 0
     and (tg_op = 'INSERT' or old.valor is distinct from 0 or new.tipo is distinct from old.tipo)
     and not (new.tipo = 'repasse' and pela_funcao) then
    raise exception using errcode = 'TRV01', message =
      'Informe um valor maior que zero. Repasse de R$ 0,00 só existe quando o crédito quita ordens, e é criado pelo botão Registrar repasse.';
  end if;

  -- O ajuste é dívida sem ordem por trás: sem a explicação, ninguém entende meses depois
  -- de onde o valor veio. O repasse dispensa, porque a própria transferência explica.
  if new.tipo = 'ajuste' and coalesce(btrim(new.observacao), '') = '' then
    raise exception using errcode = 'TRV01', message =
      'Um ajuste precisa de observação dizendo de onde vem essa dívida.';
  end if;

  -- [spec 05] Repasse que quitou ordens: mudar valor ou direção poderia deixar ordem quitada
  -- sem pagamento, ou paga na direção errada. Data e observação continuam livres.
  if tg_op = 'UPDATE' and old.tipo = 'repasse' then
    select count(*) into ordens_ligadas from ordens_pagamento where repasse_id = old.id;
    if ordens_ligadas > 0 and (
         new.valor is distinct from old.valor
         or new.de_empresa is distinct from old.de_empresa
         or new.para_empresa is distinct from old.para_empresa
         or new.tipo is distinct from old.tipo) then
      raise exception using errcode = 'TRV01', message = format(
        'Este repasse quitou %s ordem(ns), então só a data e a observação podem mudar. Para mudar o valor ou a direção, exclua o repasse (as ordens voltam para A repassar) e registre de novo.',
        ordens_ligadas);
    end if;
  end if;

  return new;
end $$;

-- A trigger continua a mesma da 007, apontando para a função substituída.
drop trigger if exists trv_movimento_entre_empresas on movimentos_entre_empresas;
create trigger trv_movimento_entre_empresas
  before insert or update on movimentos_entre_empresas
  for each row execute function trv_movimento_entre_empresas();

-- 5. Trava da ordem quitada ---------------------------------------------------------------
create or replace function trv_ordem_repasse() returns trigger
language plpgsql as $$
declare
  pela_funcao boolean := coalesce(current_setting('trv.registrar_repasse', true), '') = 'on';
  data_repasse date;
begin
  if tg_op = 'INSERT' then
    if new.repasse_id is not null and not pela_funcao then
      raise exception using errcode = 'TRV01', message =
        'Uma ordem nasce sem repasse. Ela é ligada a um repasse pelo botão Registrar repasse, em Entre empresas.';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.repasse_id is distinct from old.repasse_id and not pela_funcao then
    -- A única mudança aceita fora da função é o `set null` da FK, quando o repasse é
    -- excluído. Ele é reconhecido porque o movimento antigo já não existe — o mesmo
    -- raciocínio de `trv_viagem_em_ordem` para a ordem excluída.
    if not (new.repasse_id is null
            and not exists (select 1 from movimentos_entre_empresas where id = old.repasse_id)) then
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s não pode ser ligada nem desligada de um repasse diretamente. Para quitá-la, use Registrar repasse em Entre empresas; para devolvê-la a A repassar, exclua o repasse.',
        old.id);
    end if;
  end if;

  -- Ordem quitada continua recebida: desfazer o recebimento deixaria o repasse apontando
  -- para uma ordem sem devido (critério 7).
  if new.repasse_id is not null and new.status is distinct from 'recebida' then
    select data into data_repasse from movimentos_entre_empresas where id = new.repasse_id;
    raise exception using errcode = 'TRV01', message = format(
      'A ordem #%s já foi repassada em %s. Exclua esse repasse em Entre empresas antes de desfazer o recebimento.',
      old.id, coalesce(to_char(data_repasse, 'DD/MM/YYYY'), 'data desconhecida'));
  end if;

  return new;
end $$;

drop trigger if exists trv_ordem_repasse on ordens_pagamento;
create trigger trv_ordem_repasse
  before insert or update on ordens_pagamento
  for each row execute function trv_ordem_repasse();

-- 6. Ordens pendentes ---------------------------------------------------------------------
-- As mesmas colunas de `devidos_entre_empresas`, só das ordens sem repasse.
-- `security_invoker = true` para herdar o RLS: sem sessão, a lista sai vazia (critério 11).
create or replace view repasses_pendentes with (security_invoker = true) as
select d.*
  from devidos_entre_empresas d
  join ordens_pagamento o on o.id = d.ordem_id
 where o.repasse_id is null;

grant select on repasses_pendentes to authenticated;

-- 7. Registrar repasse --------------------------------------------------------------------
-- `security invoker`: roda como o gerente logado, sob o RLS dele. Os nomes dos parâmetros
-- são os da spec (é o que a web manda no JSON do RPC) e colidem com colunas; por isso o
-- `use_column` e as referências qualificadas com `registrar_repasse.`.
create or replace function registrar_repasse(
  ordens bigint[],
  data date,
  valor numeric,
  observacao text default null
) returns bigint
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  ids bigint[];
  o record;
  soma numeric := 0;            -- líquido das ordens, no sentido TB -> Rohan
  devedora_mais_antiga text;
  pagadora text;
  recebedora text;
  pendentes numeric;
  saldo numeric;
  credito numeric;              -- de quem paga; nunca negativo
  minimo numeric;
  data_quitacao date;
  novo_id bigint;
begin
  if registrar_repasse.data is null then
    raise exception using errcode = 'TRV01', message = 'Informe a data do repasse.';
  end if;
  if registrar_repasse.valor is null or registrar_repasse.valor < 0 then
    raise exception using errcode = 'TRV01', message = 'Informe um valor de zero ou mais.';
  end if;

  select array_agg(distinct x) into ids
    from unnest(registrar_repasse.ordens) as u(x)
   where x is not null;
  if ids is null then
    raise exception using errcode = 'TRV01', message =
      'Escolha pelo menos uma ordem para registrar o repasse.';
  end if;

  -- Dois registros ao mesmo tempo usariam o mesmo crédito. O lock é da transação e sai
  -- sozinho no fim dela.
  perform pg_advisory_xact_lock(hashtext('registrar_repasse'));
  perform 1 from ordens_pagamento where id = any(ids) for update;

  for o in
    select u.id as pedida, op.id, op.status, op.legado, op.repasse_id,
           d.valor as devido, d.devedora, d.recebida_em
      from unnest(ids) as u(id)
      left join ordens_pagamento op on op.id = u.id
      left join devidos_entre_empresas d on d.ordem_id = u.id
     order by d.recebida_em nulls last, u.id
  loop
    if o.id is null then
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s não existe. Recarregue a página.', o.pedida);
    end if;
    if o.legado then
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s é quitação de legado e não gera repasse.', o.id);
    end if;
    if o.status <> 'recebida' then
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s está %s. Só ordem recebida entra num repasse.', o.id, o.status);
    end if;
    if o.devido is null then
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s não tem nada a repassar: as viagens dela são da empresa que recebeu.', o.id);
    end if;
    if o.repasse_id is not null then
      select m.data into data_quitacao from movimentos_entre_empresas m where m.id = o.repasse_id;
      raise exception using errcode = 'TRV01', message = format(
        'A ordem #%s já foi repassada em %s e não entra em outro repasse.',
        o.id, to_char(data_quitacao, 'DD/MM/YYYY'));
    end if;

    devedora_mais_antiga := coalesce(devedora_mais_antiga, o.devedora);
    soma := soma + case when o.devedora = 'TransBeleze' then o.devido else -o.devido end;
  end loop;

  -- Quem paga é a devedora do líquido. Líquido exatamente zero (ordens nos dois sentidos que
  -- se anulam) não tem devedora: fica a da ordem mais antiga, só para o movimento ter direção.
  pagadora := case
                when soma > 0 then 'TransBeleze'
                when soma < 0 then 'Rohan'
                else devedora_mais_antiga
              end;
  recebedora := case when pagadora = 'Rohan' then 'TransBeleze' else 'Rohan' end;

  -- Crédito antes de ligar as ordens. Positivo, da TransBeleze; negativo, da Rohan.
  select coalesce(sum(case when p.devedora = 'TransBeleze' then p.valor else -p.valor end), 0)
    into pendentes from repasses_pendentes p;
  select s.saldo_tb_para_rohan into saldo from saldo_entre_empresas s;
  credito := greatest(0, case when pagadora = 'TransBeleze'
                              then pendentes - saldo
                              else saldo - pendentes end);

  minimo := greatest(0, abs(soma) - credito);

  if registrar_repasse.valor < minimo then
    if registrar_repasse.valor = 0 then
      raise exception using errcode = 'TRV01', message = format(
        'O crédito da %s (%s) não cobre estas ordens (%s). Registre um repasse de pelo menos %s.',
        pagadora, trv_brl(credito), trv_brl(abs(soma)), trv_brl(minimo));
    end if;
    raise exception using errcode = 'TRV01', message = format(
      'O repasse de %s mais o crédito da %s (%s) não cobre as ordens escolhidas (%s). O mínimo é %s; para quitar menos, desmarque ordens.',
      trv_brl(registrar_repasse.valor), pagadora, trv_brl(credito), trv_brl(abs(soma)),
      trv_brl(minimo));
  end if;

  perform set_config('trv.registrar_repasse', 'on', true);

  insert into movimentos_entre_empresas (data, tipo, de_empresa, para_empresa, valor, observacao)
  values (registrar_repasse.data, 'repasse', pagadora, recebedora, registrar_repasse.valor,
          nullif(btrim(registrar_repasse.observacao), ''))
  returning id into novo_id;

  update ordens_pagamento set repasse_id = novo_id where id = any(ids);

  perform set_config('trv.registrar_repasse', 'off', true);

  return novo_id;
end $$;

-- Sem sessão, a chamada é recusada pelo próprio Postgres (critério 11). O Supabase dá
-- EXECUTE a `anon` por padrão em função nova do `public`; aqui ele é retirado.
revoke execute on function registrar_repasse(bigint[], date, numeric, text) from public, anon;
grant execute on function registrar_repasse(bigint[], date, numeric, text)
  to authenticated, service_role;

-- 8. Alíquota: data da última conferência -------------------------------------------------
comment on column aliquotas_repasse.atualizada_em is
  'Última conferência da alíquota: muda ao alterar o valor e também ao confirmar que ele continua o mesmo. A web avisa quando passa de 35 dias. Spec 05.';

commit;

-- Conferência automática. É consulta, e não `raise notice`: o SQL Editor do Supabase
-- descarta notices e mostra só o resultado da última consulta.
-- Esperado: sete linhas, todas com ok = true.
select item, esperado, obtido, obtido = esperado as ok
from (
  values
    ('coluna repasse_id em ordens_pagamento',
     '1',
     (select count(*)::text from information_schema.columns
       where table_schema = 'public' and table_name = 'ordens_pagamento'
         and column_name = 'repasse_id')),

    ('nenhuma ordem quitada ainda (o backfill é separado)',
     '0',
     (select count(*)::text from ordens_pagamento where repasse_id is not null)),

    ('check de valor aceita zero só em repasse',
     '1',
     (select count(*)::text from pg_constraint
       where conname = 'movimento_valor_valido')),

    ('repasses_pendentes com security_invoker',
     'true',
     (select case when 'security_invoker=true' = any(coalesce(reloptions, '{}'))
                  then 'true' else 'false' end
        from pg_class where oid = 'public.repasses_pendentes'::regclass)),

    ('repasses_pendentes = devidos (antes do backfill tudo está pendente)',
     (select count(*)::text from devidos_entre_empresas),
     (select count(*)::text from repasses_pendentes)),

    ('registrar_repasse fechada para anon',
     'false',
     (select has_function_privilege('anon',
        'registrar_repasse(bigint[], date, numeric, text)', 'execute')::text)),

    ('trigger trv_ordem_repasse criada',
     '1',
     (select count(*)::text from pg_trigger
       where tgname = 'trv_ordem_repasse' and not tgisinternal))
) as t(item, esperado, obtido);

-- Os critérios 2 a 8 e 11 têm script próprio em
-- docs/verificacoes/010-repasses-por-ordem-testes.sql, todo dentro de begin/rollback.

-- Reversão. A web da spec 05 precisa ser revertida ANTES (ela chama a função e lê a view).
-- A tela da spec 03 volta a funcionar, porque o saldo não mudou.
--
-- Os repasses de valor zero violariam o check antigo e precisam sair primeiro. Excluí-los
-- não mexe no saldo (valem zero). Antes de rodar, exporte
--   select * from movimentos_entre_empresas where tipo = 'repasse' and valor = 0;
--   select id, repasse_id from ordens_pagamento where repasse_id is not null;
--
--   begin;
--   delete from movimentos_entre_empresas where tipo = 'repasse' and valor = 0;
--   drop view if exists repasses_pendentes;
--   drop function if exists registrar_repasse(bigint[], date, numeric, text);
--   drop trigger if exists trv_ordem_repasse on ordens_pagamento;
--   drop function if exists trv_ordem_repasse();
--   alter table ordens_pagamento drop column if exists repasse_id;
--   alter table movimentos_entre_empresas drop constraint if exists movimento_valor_valido;
--   alter table movimentos_entre_empresas add constraint movimento_valor_positivo
--     check (valor > 0);
--   -- e então rode a seção "4. Trava dos movimentos" da 007_repasses.sql, que devolve
--   -- trv_movimento_entre_empresas à versão sem valor zero
--   drop function if exists trv_brl(numeric);
--   comment on column aliquotas_repasse.atualizada_em is null;
--   commit;
