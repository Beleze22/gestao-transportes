-- Spec 05 (repasses por ordem) — critérios 2 a 8 e 11, verificados no banco
--
-- Rode este script inteiro no SQL Editor DEPOIS da migration 010 (e, de preferência,
-- depois do backfill). Ele cria os próprios dados — cliente, ordens, viagens, repasses —,
-- exercita cada critério e termina em `rollback`: nada fica no banco.
--
-- OS DADOS REAIS NÃO ATRAPALHAM
-- O crédito é global (pendentes − saldo), então as ordens e os repasses de verdade entram
-- na conta. Para cada critério partir de crédito zero, o script lança no começo um ajuste
-- de teste que neutraliza o crédito real, se houver. O ajuste some no rollback, como o
-- resto. As comparações de saldo são sempre "antes × depois", nunca contra um número fixo.
--
-- O resultado vem como tabela porque o SQL Editor não mostra NOTICE, e o DETALHE é a última
-- consulta porque ele mostra só o resultado final. O resumo (quantos passaram) vem antes.
--
-- As ordens de teste usam a composição do protótipo: R$ 1.000 de viagem da Rohan e R$ 1.400
-- da TransBeleze, nota da Rohan a 9%, dinheiro na conta da Rohan -> a Rohan deve
-- 1.400 × 0,91 = R$ 1.274,00 à TransBeleze. E a do caso 3 da spec 03: Rohan 1.000 e TB 500,
-- nota da Rohan, dinheiro na TB -> a TransBeleze deve 1.000 + 0,09 × 500 = R$ 1.045,00.
--
-- Os critérios 1, 9, 10 e 12 são verificados em produção — o roteiro está na entrega da
-- spec. O 11 tem aqui a parte do banco (papel anon); o curl fica no roteiro.

begin;

create temp table resultado_teste (
  criterio text,
  o_que text,
  esperado text,
  obtido text,
  passou boolean
) on commit drop;

-- Monta uma ordem recebida: uma viagem da Rohan, uma da TransBeleze, nota (ou não) e conta.
create function pg_temp.ordem_recebida(
  cli bigint, mot bigint, cam bigint, dia date,
  frete_rohan numeric, frete_tb numeric, nota text, conta text
) returns bigint language plpgsql as $$
declare
  ord bigint; v1 bigint; v2 bigint;
begin
  insert into ordens_pagamento (cliente_id) values (cli) returning id into ord;
  insert into viagens (data, empresa, cliente_id, motorista_id, caminhao_id,
                       valor_frete, valor_motorista, status)
  values (dia, 'Rohan', cli, mot, cam, frete_rohan, 100, 'concluida') returning id into v1;
  insert into viagens (data, empresa, cliente_id, motorista_id, caminhao_id,
                       valor_frete, valor_motorista, status)
  values (dia, 'TransBeleze', cli, mot, cam, frete_tb, 100, 'concluida') returning id into v2;
  update viagens set ordem_id = ord where id in (v1, v2);
  update ordens_pagamento
     set status = 'fechada', com_nota = nota is not null, empresa_nota = nota
   where id = ord;
  update ordens_pagamento
     set status = 'recebida', recebida_em = dia, empresa_recebedora = conta
   where id = ord;
  return ord;
end $$;

-- Crédito no sentido da view de saldo: positivo é da TransBeleze, negativo é da Rohan.
create function pg_temp.credito() returns numeric language sql as $$
  select (select coalesce(sum(case when devedora = 'TransBeleze' then valor else -valor end), 0)
            from repasses_pendentes)
       - (select saldo_tb_para_rohan from saldo_entre_empresas)
$$;

do $$
declare
  cli bigint; mot bigint; cam bigint;
  inicio date;
  dia date;
  hoje date := current_date;
  c0 numeric;
  a bigint; b bigint; c bigint; d bigint; e bigint; f bigint; g bigint;
  h bigint; i bigint; j bigint; k bigint; o_fechada bigint; o_legado bigint; o_sem_devido bigint;
  rep bigint; rep_ab bigint; ant bigint;
  m record;
  n int;
  saldo_antes numeric; saldo_depois numeric;
  cred numeric; sugestao numeric;
  got text;
begin
  select inicio_controle into inicio from configuracao_financeira where id = 1;
  dia := greatest(inicio + 1, hoje - 5);

  -- A alíquota da Rohan em 9%, para os valores baterem com o protótipo. Volta no rollback.
  update aliquotas_repasse set aliquota = 0.09 where empresa = 'Rohan';

  insert into clientes (nome) values ('ZZ TESTE SPEC05') returning id into cli;
  insert into motoristas (nome) values ('ZZ TESTE SPEC05') returning id into mot;
  insert into caminhoes (placa, modelo) values ('ZZZ0005', 'Teste') returning id into cam;

  -- Neutraliza o crédito que já existir nos dados reais.
  c0 := pg_temp.credito();
  if c0 > 0.005 then
    insert into movimentos_entre_empresas (data, tipo, de_empresa, para_empresa, valor, observacao)
    values (hoje, 'ajuste', 'TransBeleze', 'Rohan', c0, 'teste spec 05: neutraliza crédito real');
  elsif c0 < -0.005 then
    insert into movimentos_entre_empresas (data, tipo, de_empresa, para_empresa, valor, observacao)
    values (hoje, 'ajuste', 'Rohan', 'TransBeleze', -c0, 'teste spec 05: neutraliza crédito real');
  end if;
  insert into resultado_teste values ('0', 'preparo: crédito zerado antes dos testes',
    '0', pg_temp.credito()::text, abs(pg_temp.credito()) < 0.005);

  -- ======================== critério 2: repasse de duas ordens ========================
  a := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');
  b := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');

  select string_agg(devedora || ' deve ' || valor, ', ') into got
    from devidos_entre_empresas where ordem_id in (a, b);
  insert into resultado_teste values ('0', 'preparo: devido das ordens de teste',
    'Rohan deve 1274.00, Rohan deve 1274.00', got,
    got = 'Rohan deve 1274.00, Rohan deve 1274.00');

  rep_ab := registrar_repasse(array[a, b], hoje, 2548, 'teste critério 2');

  select * into m from movimentos_entre_empresas where id = rep_ab;
  insert into resultado_teste values ('2', 'um movimento com o valor líquido',
    'repasse de 2548 da Rohan para a TransBeleze',
    format('%s de %s da %s para a %s', m.tipo, m.valor, m.de_empresa, m.para_empresa),
    m.tipo = 'repasse' and m.valor = 2548 and m.de_empresa = 'Rohan' and m.para_empresa = 'TransBeleze');

  select count(*) into n from ordens_pagamento where id in (a, b) and repasse_id = rep_ab;
  insert into resultado_teste values ('2', 'repasse_id gravado nas duas ordens',
    '2', n::text, n = 2);

  select count(*) into n from repasses_pendentes where ordem_id in (a, b);
  insert into resultado_teste values ('2', 'as duas saem de A repassar',
    '0 pendentes', n || ' pendentes', n = 0);

  insert into resultado_teste values ('2', 'crédito continua zero (pagou exato)',
    '0', pg_temp.credito()::text, abs(pg_temp.credito()) < 0.005);

  -- ===================== critério 8: ordens nos dois sentidos =========================
  -- Rohan deve 1.274 e TransBeleze deve 1.045 -> líquido: Rohan deve 229.
  h := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 500, 'Rohan', 'TransBeleze');
  i := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');
  rep := registrar_repasse(array[h, i], hoje, 229, 'teste critério 8');

  select * into m from movimentos_entre_empresas where id = rep;
  insert into resultado_teste values ('8', 'Rohan deve 1274, TB deve 1045: líquido na direção certa',
    'da Rohan para a TransBeleze, 229',
    format('da %s para a %s, %s', m.de_empresa, m.para_empresa, m.valor),
    m.de_empresa = 'Rohan' and m.para_empresa = 'TransBeleze' and m.valor = 229);

  select count(*) into n from ordens_pagamento where id in (h, i) and repasse_id = rep;
  insert into resultado_teste values ('8', 'as duas ordens ficam ligadas ao repasse',
    '2', n::text, n = 2);

  -- O sentido contrário: TB deve 1.045 e Rohan deve 455 -> líquido: TB deve 590.
  h := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 500, 'Rohan', 'TransBeleze');
  j := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 500, 'Rohan', 'Rohan');
  rep := registrar_repasse(array[h, j], hoje, 590, 'teste critério 8, sentido contrário');

  select * into m from movimentos_entre_empresas where id = rep;
  insert into resultado_teste values ('8', 'TB deve 1045, Rohan deve 455: líquido na direção certa',
    'da TransBeleze para a Rohan, 590',
    format('da %s para a %s, %s', m.de_empresa, m.para_empresa, m.valor),
    m.de_empresa = 'TransBeleze' and m.para_empresa = 'Rohan' and m.valor = 590);

  insert into resultado_teste values ('8', 'crédito continua zero',
    '0', pg_temp.credito()::text, abs(pg_temp.credito()) < 0.005);

  -- ====================== critério 3: antecipação e sugestão ==========================
  select saldo_tb_para_rohan into saldo_antes from saldo_entre_empresas;

  insert into movimentos_entre_empresas (data, tipo, de_empresa, para_empresa, valor, observacao)
  values (hoje - 1, 'repasse', 'Rohan', 'TransBeleze', 1000, 'teste critério 3: antecipação')
  returning id into ant;
  c := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');
  d := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');

  cred := pg_temp.credito();
  insert into resultado_teste values ('3', 'antecipação de 1000 vira crédito da Rohan',
    'crédito da Rohan 1000', format('crédito %s (negativo = da Rohan)', cred), cred = -1000);

  -- A sugestão da tela: soma líquida das selecionadas menos o crédito de quem paga.
  select greatest(0, sum(valor) - (-cred)) into sugestao
    from repasses_pendentes where ordem_id in (c, d);
  insert into resultado_teste values ('3', 'sugere repasse de 1548',
    '1548', sugestao::text, sugestao = 1548);

  rep := registrar_repasse(array[c, d], hoje, 1548, 'teste critério 3');

  select saldo_tb_para_rohan into saldo_depois from saldo_entre_empresas;
  insert into resultado_teste values ('3', 'depois de registrar, o saldo volta ao de antes',
    saldo_antes::text, saldo_depois::text, saldo_depois = saldo_antes);
  select count(*) into n from repasses_pendentes where ordem_id in (c, d);
  insert into resultado_teste values ('3', 'as duas saem de A repassar',
    '0 pendentes', n || ' pendentes', n = 0);
  insert into resultado_teste values ('3', 'crédito zera',
    '0', pg_temp.credito()::text, abs(pg_temp.credito()) < 0.005);

  -- ================= critério 4: crédito maior que a seleção, repasse zero ============
  insert into movimentos_entre_empresas (data, tipo, de_empresa, para_empresa, valor, observacao)
  values (hoje - 1, 'repasse', 'Rohan', 'TransBeleze', 3000, 'teste critério 4: antecipação');
  e := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');
  f := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');

  rep := registrar_repasse(array[e, f], hoje, 0, 'teste critério 4');

  select * into m from movimentos_entre_empresas where id = rep;
  insert into resultado_teste values ('4', 'repasse gravado com R$ 0,00',
    'repasse de 0', format('%s de %s', m.tipo, m.valor), m.tipo = 'repasse' and m.valor = 0);
  select count(*) into n from ordens_pagamento where id in (e, f) and repasse_id = rep;
  insert into resultado_teste values ('4', 'as duas ordens ficam quitadas pelo repasse zero',
    '2', n::text, n = 2);
  cred := pg_temp.credito();
  insert into resultado_teste values ('4', 'crédito restante da Rohan: 3000 − 2548 = 452',
    'crédito da Rohan 452', format('crédito %s (negativo = da Rohan)', cred), cred = -452);

  -- ========================== critério 5: recusas da função ===========================
  -- Ainda há R$ 452 de crédito da Rohan aqui, de propósito: o último caso usa.

  -- Ordem fechada, não recebida.
  insert into ordens_pagamento (cliente_id) values (cli) returning id into o_fechada;
  insert into viagens (data, empresa, cliente_id, motorista_id, caminhao_id,
                       valor_frete, valor_motorista, status, ordem_id)
  values (dia, 'TransBeleze', cli, mot, cam, 500, 100, 'concluida', null) returning id into k;
  update viagens set ordem_id = o_fechada where id = k;
  update ordens_pagamento set status = 'fechada' where id = o_fechada;
  begin
    perform registrar_repasse(array[o_fechada], hoje, 1000, null);
    insert into resultado_teste values ('5', 'ordem não recebida', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('5', 'ordem não recebida', 'recusa TRV01', sqlerrm, true);
  end;

  -- Quitação de legado.
  insert into ordens_pagamento (cliente_id, legado, status)
  values (cli, true, 'recebida') returning id into o_legado;
  begin
    perform registrar_repasse(array[o_legado], hoje, 1000, null);
    insert into resultado_teste values ('5', 'ordem de legado', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('5', 'ordem de legado', 'recusa TRV01', sqlerrm, true);
  end;

  -- Já quitada (a, do critério 2).
  begin
    perform registrar_repasse(array[a], hoje, 1274, null);
    insert into resultado_teste values ('5', 'ordem já quitada', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('5', 'ordem já quitada', 'recusa TRV01', sqlerrm, true);
  end;

  -- Ordem recebida sem nada a repassar (só viagem de quem recebeu, sem nota).
  o_sem_devido := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 0, null, 'Rohan');
  begin
    perform registrar_repasse(array[o_sem_devido], hoje, 0, null);
    insert into resultado_teste values ('5', 'ordem sem devido', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('5', 'ordem sem devido', 'recusa TRV01', sqlerrm, true);
  end;

  -- Valor + crédito menor que a soma: 800 + 452 < 1.274.
  g := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');
  begin
    perform registrar_repasse(array[g], hoje, 800, null);
    insert into resultado_teste values ('5', 'valor + crédito < soma (800 + 452 < 1274)', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('5', 'valor + crédito < soma (800 + 452 < 1274)', 'recusa TRV01', sqlerrm, true);
  end;

  -- Valor zero sem crédito suficiente: 0 + 452 < 1.274.
  begin
    perform registrar_repasse(array[g], hoje, 0, null);
    insert into resultado_teste values ('5', 'valor zero com crédito insuficiente', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('5', 'valor zero com crédito insuficiente', 'recusa TRV01', sqlerrm, true);
  end;

  -- O mínimo exato é aceito: 822 + 452 = 1.274. E consome o crédito que sobrava.
  begin
    perform registrar_repasse(array[g], hoje, 822, null);
    insert into resultado_teste values ('5', 'valor + crédito = soma é aceito', 'aceita', 'aceitou', true);
  exception when others then
    insert into resultado_teste values ('5', 'valor + crédito = soma é aceito', 'aceita', sqlerrm, false);
  end;
  insert into resultado_teste values ('5', 'crédito consumido por inteiro',
    '0', pg_temp.credito()::text, abs(pg_temp.credito()) < 0.005);

  -- ============ critério 6: repasse_id travado; excluir devolve as ordens =============
  begin
    update ordens_pagamento set repasse_id = null where id = a;
    insert into resultado_teste values ('6', 'update direto: tirar repasse_id', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('6', 'update direto: tirar repasse_id', 'recusa TRV01', sqlerrm, true);
  end;

  k := pg_temp.ordem_recebida(cli, mot, cam, dia, 1000, 1400, 'Rohan', 'Rohan');
  begin
    update ordens_pagamento set repasse_id = rep_ab where id = k;
    insert into resultado_teste values ('6', 'update direto: pôr repasse_id', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('6', 'update direto: pôr repasse_id', 'recusa TRV01', sqlerrm, true);
  end;

  begin
    insert into ordens_pagamento (cliente_id, repasse_id) values (cli, rep_ab);
    insert into resultado_teste values ('6', 'ordem nova já com repasse_id', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('6', 'ordem nova já com repasse_id', 'recusa TRV01', sqlerrm, true);
  end;

  -- Repasse que quitou ordens: valor travado; data e observação livres.
  begin
    update movimentos_entre_empresas set valor = 2000 where id = rep_ab;
    insert into resultado_teste values ('6', 'mudar valor de repasse com ordens', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('6', 'mudar valor de repasse com ordens', 'recusa TRV01', sqlerrm, true);
  end;
  begin
    update movimentos_entre_empresas
       set de_empresa = 'TransBeleze', para_empresa = 'Rohan' where id = rep_ab;
    insert into resultado_teste values ('6', 'inverter direção de repasse com ordens', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('6', 'inverter direção de repasse com ordens', 'recusa TRV01', sqlerrm, true);
  end;
  begin
    update movimentos_entre_empresas
       set data = hoje - 2, observacao = 'teste: só data e observação' where id = rep_ab;
    insert into resultado_teste values ('6', 'mudar data e observação de repasse com ordens', 'aceita', 'aceitou', true);
  exception when others then
    insert into resultado_teste values ('6', 'mudar data e observação de repasse com ordens', 'aceita', sqlerrm, false);
  end;

  -- Repasse de valor zero não nasce por insert direto (item 2 da spec).
  begin
    insert into movimentos_entre_empresas (tipo, de_empresa, para_empresa, valor)
    values ('repasse', 'Rohan', 'TransBeleze', 0);
    insert into resultado_teste values ('6', 'repasse de valor zero por insert direto', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('6', 'repasse de valor zero por insert direto', 'recusa TRV01', sqlerrm, true);
  end;

  -- Excluir o repasse: as ordens voltam para pendentes, e o saldo volta a cobrar delas.
  select saldo_tb_para_rohan into saldo_antes from saldo_entre_empresas;
  delete from movimentos_entre_empresas where id = rep_ab;

  select count(*) into n from ordens_pagamento where id in (a, b) and repasse_id is null;
  insert into resultado_teste values ('6', 'excluir o repasse limpa repasse_id das ordens',
    '2', n::text, n = 2);
  select count(*) into n from repasses_pendentes where ordem_id in (a, b);
  insert into resultado_teste values ('6', 'as ordens voltam para A repassar',
    '2 pendentes', n || ' pendentes', n = 2);
  select saldo_tb_para_rohan into saldo_depois from saldo_entre_empresas;
  insert into resultado_teste values ('6', 'o saldo volta a mostrar a dívida (Rohan deve 2548 a mais)',
    (saldo_antes - 2548)::text, saldo_depois::text, saldo_depois = saldo_antes - 2548);

  -- =============== critério 7: desfazer o recebimento de ordem quitada ================
  begin
    update ordens_pagamento set status = 'fechada' where id = c;
    insert into resultado_teste values ('7', 'desfazer recebimento de ordem quitada', 'recusa TRV01', 'aceitou', false);
  exception when sqlstate 'TRV01' then
    insert into resultado_teste values ('7', 'desfazer recebimento de ordem quitada', 'recusa TRV01', sqlerrm, true);
  end;

  -- A ordem pendente continua podendo desfazer: a trava é só para a quitada.
  begin
    update ordens_pagamento set status = 'fechada' where id = k;
    insert into resultado_teste values ('7', 'desfazer recebimento de ordem pendente', 'aceita', 'aceitou', true);
  exception when others then
    insert into resultado_teste values ('7', 'desfazer recebimento de ordem pendente', 'aceita', sqlerrm, false);
  end;

  -- ======================= critério 11: sem sessão (papel anon) =======================
  -- O SQL Editor roda como `postgres`; aqui ele vira `anon`, que é quem a chave
  -- publishable representa sem login. A tabela de resultado é do postgres, então o
  -- resultado é guardado em variável e gravado depois do `reset role`.
  set local role anon;
  begin
    select count(*) into n from repasses_pendentes;
    got := n || ' linhas';
  exception when others then
    got := 'erro ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  insert into resultado_teste values ('11', 'anon lê repasses_pendentes',
    '0 linhas (equivale ao [] do GET)', got, got = '0 linhas');

  set local role anon;
  begin
    perform registrar_repasse(array[a], hoje, 2548, null);
    got := 'aceitou';
  exception when others then
    got := sqlstate;
  end;
  reset role;
  insert into resultado_teste values ('11', 'anon chama registrar_repasse',
    'recusa 42501 (sem permissão)', got, got = '42501');
end $$;

-- Resumo primeiro: o SQL Editor mostra só o resultado da última consulta.
select count(*) filter (where passou) as passaram,
       count(*) filter (where not passou) as falharam,
       count(*) as total
  from resultado_teste;

-- O detalhe, com as que falharam no topo. A coluna `obtido` traz a mensagem do banco: é o
-- texto que vai aparecer no toast da web, então vale ler como se fosse usuário.
select passou, criterio, o_que, esperado, obtido
  from resultado_teste
 order by passou, criterio::int, o_que;

rollback;
