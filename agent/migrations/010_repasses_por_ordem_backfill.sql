-- Carga inicial da spec 05: liga as ordens já repassadas aos repasses de out–nov/2026
--
-- Roda UMA vez, depois da 010_repasses_por_ordem.sql e ANTES do deploy da web nova.
-- São duas partes, em ordem, e cada uma é rodada SOZINHA no SQL Editor (selecione o trecho
-- e clique em Run — "Run selected"):
--
--   PARTE (a) — só leitura. Mostra a última data em que o saldo zerou, as ordens que serão
--               marcadas como quitadas (com o repasse de cada uma), as que continuam em
--               "A repassar" e os repasses que vão ficar sem ordem.
--   PARTE (b) — o update. Só depois de conferir a (a). Você copia dois números da (a) para
--               o topo da (b); se o banco tiver mudado entre uma e outra, ela aborta sem
--               gravar nada.
--
-- Se o arquivo inteiro for rodado de uma vez por engano, a (b) aborta: as constantes nascem
-- vazias e ela recusa.
--
-- A REGRA (decidida na revisão do plano, mais fina que a da spec)
-- A spec liga todas as ordens até a ÚLTIMA data de saldo zero ao repasse daquele dia. Aqui
-- a mesma ideia é aplicada a CADA dia em que o saldo fechou em zero:
--
--   1. Soma, por dia, os devidos (pela data do recebimento) e os movimentos (pela data
--      deles), com os sinais da view `saldo_entre_empresas`, e acumula.
--   2. "Dia zero" é o dia em que o acumulado fecha em R$ 0,00 E houve algum repasse.
--   3. Cada ordem com devido e sem repasse aponta para o PRIMEIRO dia zero igual ou
--      posterior ao recebimento dela — e, naquele dia, para o repasse de maior id (o último
--      lançado).
--   4. Ordem recebida depois do último dia zero continua pendente.
--
-- O CONJUNTO de ordens quitadas é exatamente o da regra da spec (todas até o último dia
-- zero). Muda só o repasse para onde cada uma aponta: em vez de todas no de 27/11, cada uma
-- no repasse que fechou o ciclo dela — o que deixa o histórico por mês parecido com o do
-- protótipo. Um repasse de dentro de um ciclo que NÃO zerou o saldo fica sem ordem e aparece
-- no histórico como "Antecipação" com o crédito já usado. A seção 4 da (a) lista esses.
--
-- O SALDO NÃO MUDA: `saldo_entre_empresas` não lê `repasse_id`. A (b) confere isso.
--
-- IMPACTO: nenhum no agente. Na web antiga, as ordens quitadas passam a recusar "Desfazer
-- recebimento" (com mensagem dizendo para excluir o repasse antes).


-- ================================== PARTE (a) — SÓ LEITURA ================================
-- Resultado em uma tabela só, porque o SQL Editor mostra apenas a última consulta. A coluna
-- `secao` separa as quatro partes:
--   1 resumo            — data de corte, saldo, quantidades (anote os dois números marcados)
--   2 será quitada      — cada ordem e o repasse ao qual vai ser ligada
--   3 continua pendente — o que fica em "A repassar" (esperado em 30/11: #117 e #120)
--   4 repasse sem ordem — repasses que vão continuar sem nenhuma ordem ligada

with
eventos as (
  select d.recebida_em as dia,
         case when d.devedora = 'TransBeleze' then d.valor else -d.valor end as com_sinal,
         0 as repasses
    from devidos_entre_empresas d
  union all
  select m.data,
         case
           when m.tipo = 'repasse' then
             case when m.de_empresa = 'TransBeleze' then -m.valor else m.valor end
           else
             case when m.de_empresa = 'TransBeleze' then m.valor else -m.valor end
         end,
         case when m.tipo = 'repasse' then 1 else 0 end
    from movimentos_entre_empresas m
),
por_dia as (
  select dia, sum(com_sinal) as do_dia, sum(repasses) as repasses_no_dia
    from eventos
   group by dia
),
acumulado as (
  select dia, repasses_no_dia, sum(do_dia) over (order by dia) as saldo_fim_do_dia
    from por_dia
),
dias_zero as (
  select a.dia,
         (select max(m.id) from movimentos_entre_empresas m
           where m.tipo = 'repasse' and m.data = a.dia) as repasse_id
    from acumulado a
   where abs(a.saldo_fim_do_dia) < 0.005 and a.repasses_no_dia > 0
),
candidatas as (
  select d.ordem_id, d.cliente, d.recebida_em, d.valor, d.devedora, d.credora,
         z.dia as dia_zero, z.repasse_id
    from devidos_entre_empresas d
    join ordens_pagamento o on o.id = d.ordem_id and o.repasse_id is null
    left join lateral (
      select dz.dia, dz.repasse_id from dias_zero dz
       where dz.dia >= d.recebida_em
       order by dz.dia
       limit 1
    ) z on true
),
saldo_atual as (
  select saldo_tb_para_rohan as s from saldo_entre_empresas
)
select secao, ordem, cliente, recebida_em, devido, quem_deve, repasse, repasse_em,
       repasse_valor, nota
from (
  select '1 resumo' as secao, null::bigint as ordem, null::text as cliente,
         null::date as recebida_em, null::numeric as devido, null::text as quem_deve,
         null::bigint as repasse, null::date as repasse_em, null::numeric as repasse_valor,
         t.nota, t.ordem_nota as linha_resumo
    from (values
      (1, '>> ANOTE: última data de saldo zero = ' ||
          coalesce((select to_char(max(dia), 'YYYY-MM-DD') from dias_zero), 'nenhuma')),
      (2, '>> ANOTE: ordens que serão quitadas = ' ||
          (select count(*) from candidatas where repasse_id is not null)),
      (3, 'ordens que continuam em A repassar = ' ||
          (select count(*) from candidatas where repasse_id is null) || ' (' ||
          coalesce((select string_agg('#' || ordem_id, ', ' order by ordem_id)
                      from candidatas where repasse_id is null), 'nenhuma') || ')'),
      (4, 'saldo hoje (não muda com o backfill): ' ||
          (select case
                    when abs(s) < 0.005 then 'zerado'
                    when s > 0 then 'TransBeleze deve ' || trv_brl(s) || ' à Rohan'
                    else 'Rohan deve ' || trv_brl(-s) || ' à TransBeleze'
                  end from saldo_atual)),
      (5, 'dias de saldo zero com repasse: ' ||
          coalesce((select string_agg(to_char(dia, 'DD/MM') || ' (#' || repasse_id || ')',
                                      ', ' order by dia) from dias_zero), 'nenhum')),
      (6, 'repasses que ficam sem ordem = ' ||
          (select count(*) from movimentos_entre_empresas m
            where m.tipo = 'repasse'
              and m.id not in (select repasse_id from candidatas where repasse_id is not null)))
    ) as t(ordem_nota, nota)

  union all

  select '2 será quitada', c.ordem_id, c.cliente, c.recebida_em, c.valor,
         c.devedora || ' → ' || c.credora, c.repasse_id, m.data, m.valor,
         'ciclo fechado em ' || to_char(c.dia_zero, 'DD/MM/YYYY'), 0
    from candidatas c
    join movimentos_entre_empresas m on m.id = c.repasse_id

  union all

  select '3 continua pendente', c.ordem_id, c.cliente, c.recebida_em, c.valor,
         c.devedora || ' → ' || c.credora, null, null, null,
         'recebida depois do último dia de saldo zero', 0
    from candidatas c
   where c.repasse_id is null

  union all

  select '4 repasse sem ordem', null, null, null, null,
         m.de_empresa || ' → ' || m.para_empresa, m.id, m.data, m.valor,
         case
           when m.data <= (select max(dia) from dias_zero)
             then 'dentro de um ciclo já fechado: vai aparecer como Antecipação, crédito já usado'
           else 'depois do último dia zero: é antecipação de verdade, vira crédito'
         end || coalesce(' — obs.: ' || m.observacao, ''), 0
    from movimentos_entre_empresas m
   where m.tipo = 'repasse'
     and m.id not in (select repasse_id from candidatas where repasse_id is not null)
) r
order by secao, linha_resumo, recebida_em, repasse_em, ordem;


-- ================================== PARTE (b) — O UPDATE ==================================
-- Preencha as DUAS constantes logo abaixo com os números marcados ">> ANOTE" na parte (a),
-- selecione daqui até o fim do arquivo e rode.
--
-- O bloco recalcula tudo com a MESMA consulta da (a) — copiada, não reaproveitada, porque a
-- (a) não pode criar nada. Se a data de corte ou a quantidade divergirem do que você anotou,
-- ele aborta e o `commit` do fim vira rollback: nada é gravado.

begin;

do $$
declare
  -- >>> PREENCHA com o que a parte (a) mostrou <<<
  data_conferida date := null;     -- ex.: date '2026-11-27'
  ordens_conferidas int := null;   -- ex.: 31

  data_calculada date;
  ordens_calculadas int;
  saldo_antes numeric;
  saldo_depois numeric;
  gravadas int;
begin
  if data_conferida is null or ordens_conferidas is null then
    raise exception 'Preencha data_conferida e ordens_conferidas no topo da parte (b) com os números da parte (a). Nada foi gravado.';
  end if;

  select saldo_tb_para_rohan into saldo_antes from saldo_entre_empresas;

  create temp table backfill_ligacoes on commit drop as
  with
  eventos as (
    select d.recebida_em as dia,
           case when d.devedora = 'TransBeleze' then d.valor else -d.valor end as com_sinal,
           0 as repasses
      from devidos_entre_empresas d
    union all
    select m.data,
           case
             when m.tipo = 'repasse' then
               case when m.de_empresa = 'TransBeleze' then -m.valor else m.valor end
             else
               case when m.de_empresa = 'TransBeleze' then m.valor else -m.valor end
           end,
           case when m.tipo = 'repasse' then 1 else 0 end
      from movimentos_entre_empresas m
  ),
  por_dia as (
    select dia, sum(com_sinal) as do_dia, sum(repasses) as repasses_no_dia
      from eventos
     group by dia
  ),
  acumulado as (
    select dia, repasses_no_dia, sum(do_dia) over (order by dia) as saldo_fim_do_dia
      from por_dia
  ),
  dias_zero as (
    select a.dia,
           (select max(m.id) from movimentos_entre_empresas m
             where m.tipo = 'repasse' and m.data = a.dia) as repasse_id
      from acumulado a
     where abs(a.saldo_fim_do_dia) < 0.005 and a.repasses_no_dia > 0
  )
  select d.ordem_id, z.dia as dia_zero, z.repasse_id,
         (select max(dia) from dias_zero) as ultima_data_zero
    from devidos_entre_empresas d
    join ordens_pagamento o on o.id = d.ordem_id and o.repasse_id is null
    join lateral (
      select dz.dia, dz.repasse_id from dias_zero dz
       where dz.dia >= d.recebida_em
       order by dz.dia
       limit 1
    ) z on true;

  select max(ultima_data_zero), count(*) into data_calculada, ordens_calculadas
    from backfill_ligacoes;

  if data_calculada is distinct from data_conferida
     or ordens_calculadas <> ordens_conferidas then
    raise exception 'O banco mudou desde a parte (a): agora a data de corte é % e são % ordens (você anotou % e %). Rode a parte (a) de novo. Nada foi gravado.',
      data_calculada, ordens_calculadas, data_conferida, ordens_conferidas;
  end if;

  -- A marca que a trigger `trv_ordem_repasse` exige para aceitar escrita em `repasse_id`.
  -- Vale só nesta transação.
  perform set_config('trv.registrar_repasse', 'on', true);

  update ordens_pagamento o
     set repasse_id = l.repasse_id
    from backfill_ligacoes l
   where o.id = l.ordem_id;
  get diagnostics gravadas = row_count;

  perform set_config('trv.registrar_repasse', 'off', true);

  if gravadas <> ordens_conferidas then
    raise exception 'Eram % ordens e o update gravou %. Nada foi gravado.',
      ordens_conferidas, gravadas;
  end if;

  select saldo_tb_para_rohan into saldo_depois from saldo_entre_empresas;
  if saldo_depois is distinct from saldo_antes then
    raise exception 'O saldo mudou (% -> %), o que não deveria acontecer. Nada foi gravado.',
      saldo_antes, saldo_depois;
  end if;
end $$;

commit;

-- Conferência depois do commit (critério 1, parte do banco): o que ficou em A repassar e
-- o saldo, que deve ser o mesmo da linha 4 do resumo da parte (a).
select 'continua pendente' as o_que, p.ordem_id as ordem, p.cliente, p.recebida_em,
       p.devedora || ' → ' || p.credora as quem_deve, p.valor
  from repasses_pendentes p
union all
select 'saldo (igual ao da parte a)', null, null, null,
       case when s.saldo_tb_para_rohan >= 0 then 'TransBeleze → Rohan' else 'Rohan → TransBeleze' end,
       abs(s.saldo_tb_para_rohan)
  from saldo_entre_empresas s
union all
select 'ordens quitadas', count(*), null, null, null, null
  from ordens_pagamento where repasse_id is not null
order by 1, 4;

-- Desfazer o backfill (as ordens voltam todas a pendentes; o saldo não muda):
--   begin;
--   select set_config('trv.registrar_repasse', 'on', true);
--   update ordens_pagamento set repasse_id = null
--    where repasse_id is not null
--      and repasse_id in (select id from movimentos_entre_empresas where valor > 0);
--   commit;
-- Atenção: isso desfaz também repasses registrados pela web depois do backfill. Rode só
-- antes de começar a usar a tela nova.
