-- Spec 06 (conciliação bancária) — critérios 4 a 8 e a parte de banco do 10
--
-- Rode este script inteiro no SQL Editor DEPOIS da migration 011. Ele cria os próprios
-- dados — cliente, ordens, despesa, movimentos e lançamentos de teste —, exercita cada
-- critério e termina em `rollback`: nada fica no banco.
--
-- OS DOIS LADOS DO CRITÉRIO 4
-- O SQL Editor roda como `postgres`, que ignora o RLS como a chave secreta (a função, o
-- agente). Para o lado da web, o script troca para o papel `authenticated` com
-- `set local role`. A trava tem de recusar nos dois.
--
-- OS DADOS REAIS NÃO ATRAPALHAM
-- Os lançamentos de teste têm `id_banco` começando com "teste-011" e contraparte "ZZ TESTE".
-- O critério 8 é conferido sobre TODOS os meses, inclusive os reais: depois da carga de
-- 2026, ele confere o extrato de verdade.
--
-- O resultado vem como tabela porque o SQL Editor não mostra NOTICE, e o DETALHE é a última
-- consulta porque ele mostra só o resultado final. O resumo (quantos passaram) vem antes.
--
-- Os critérios 1 a 3, 9, 11 e 12 são verificados em produção, pelo roteiro
-- docs/verificacoes/011-conciliacao-deploy.md. O 10 tem aqui a parte do banco (papel anon);
-- o 401 da função fica no roteiro.

begin;

create temp table resultado_teste (
  criterio text,
  o_que text,
  esperado text,
  obtido text,
  passou boolean
) on commit drop;

-- A tabela de resultado é do postgres; com o papel trocado, o resultado vai para variável
-- e é gravado depois do `reset role`. Esta função roda um comando e devolve o desfecho:
-- 'aceitou', ou o SQLSTATE seguido da mensagem.
create function pg_temp.tentar(comando text) returns text language plpgsql as $$
begin
  execute comando;
  return 'aceitou';
exception when others then
  return sqlstate || ': ' || sqlerrm;
end $$;

-- Ordem com uma viagem, fechada e (se pedido) recebida na conta da Rohan.
create function pg_temp.ordem(
  cli bigint, mot bigint, cam bigint, dia date, frete numeric, recebida boolean
) returns bigint language plpgsql as $$
declare
  ord bigint; v bigint;
begin
  insert into ordens_pagamento (cliente_id) values (cli) returning id into ord;
  insert into viagens (data, empresa, cliente_id, motorista_id, caminhao_id,
                       valor_frete, valor_motorista, status)
  values (dia, 'Rohan', cli, mot, cam, frete, 100, 'concluida') returning id into v;
  update viagens set ordem_id = ord where id = v;
  update ordens_pagamento set status = 'fechada' where id = ord;
  if recebida then
    update ordens_pagamento
       set status = 'recebida', recebida_em = dia, empresa_recebedora = 'Rohan'
     where id = ord;
  end if;
  return ord;
end $$;

-- Lançamento como a função grava: só os campos do banco.
create function pg_temp.lancamento(
  sufixo text, dia date, valor numeric, contraparte text, empresa text default 'Rohan'
) returns bigint language sql as $$
  insert into extrato_lancamentos (empresa, id_banco, data, valor, tipo_banco,
                                   descricao_banco, contraparte, documento_contraparte)
  values (empresa, 'teste-011-' || sufixo, dia, valor,
          case when valor > 0 then 'Pix recebido' else 'Pix enviado' end,
          'lançamento de teste', contraparte, '00000000000')
  returning id
$$;

do $$
declare
  cli bigint; mot bigint; cam bigint; catd bigint;
  inicio date; dia date; hoje date := current_date;
  ord_rec bigint; ord_fec bigint; ord_apagar bigint;
  desp bigint; mov_tb_rohan bigint; mov_rohan_tb bigint;
  ent bigint; sai bigint; ent2 bigint; sai2 bigint; sai3 bigint;
  a bigint; b bigint; c bigint; d bigint; e bigint;
  cat_frete bigint; cat_comb bigint; cat_outros bigint; cat_repasse bigint;
  campo text;
  got text;
  n int;
  conc timestamptz;
  l record;
begin
  select inicio_controle into inicio from configuracao_financeira where id = 1;
  dia := greatest(inicio + 1, hoje - 5);

  insert into clientes (nome) values ('ZZ TESTE SPEC06') returning id into cli;
  insert into motoristas (nome) values ('ZZ TESTE SPEC06') returning id into mot;
  insert into caminhoes (placa, modelo) values ('ZZZ0006', 'Teste') returning id into cam;
  insert into categoriasdespesas (categoria) values ('ZZ TESTE SPEC06') returning id into catd;

  select id into cat_frete from categorias_financeiras where nome = 'Frete recebido';
  select id into cat_comb from categorias_financeiras where nome = 'Combustível';
  select id into cat_outros from categorias_financeiras where nome = 'Outros';
  select id into cat_repasse from categorias_financeiras where nome = 'Repasse à TransBeleze';

  ord_rec := pg_temp.ordem(cli, mot, cam, dia, 2400, true);
  ord_fec := pg_temp.ordem(cli, mot, cam, dia, 2400, false);
  insert into despesas (data, empresa, categoria, descricao, valor)
  values (dia, 'Rohan', catd, 'teste spec 06', 500) returning id into desp;
  insert into movimentos_entre_empresas (data, tipo, de_empresa, para_empresa, valor, observacao)
  values (dia, 'repasse', 'TransBeleze', 'Rohan', 800, 'teste spec 06')
  returning id into mov_tb_rohan;
  insert into movimentos_entre_empresas (data, tipo, de_empresa, para_empresa, valor, observacao)
  values (dia, 'repasse', 'Rohan', 'TransBeleze', 300, 'teste spec 06')
  returning id into mov_rohan_tb;

  ent  := pg_temp.lancamento('ent',  dia,  2400, 'ZZ TESTE CLIENTE');
  ent2 := pg_temp.lancamento('ent2', dia,   800, 'ZZ TESTE TRANSBELEZE');
  sai  := pg_temp.lancamento('sai',  dia,  -500, 'ZZ TESTE POSTO');
  sai2 := pg_temp.lancamento('sai2', dia,  -300, 'ZZ TESTE TRANSBELEZE');
  sai3 := pg_temp.lancamento('sai3', dia,  -120, 'ZZ TESTE AVULSO');

  -- ============== critério 4: campos do banco não mudam (chave secreta e web) ===========
  foreach campo in array array[
    'empresa = ''TransBeleze''', 'id_banco = ''outro''', 'data = data + 1',
    'valor = valor + 1', 'tipo_banco = ''outro''', 'descricao_banco = ''outra''',
    'contraparte = ''outra''', 'documento_contraparte = ''1''', 'nosso_numero = ''1''',
    'importado_em = now() - interval ''1 day'''
  ] loop
    got := pg_temp.tentar(format('update extrato_lancamentos set %s where id = %s', campo, ent));
    insert into resultado_teste values ('4', 'chave secreta: ' || split_part(campo, ' ', 1),
      'TRV01', got, got like 'TRV01%');

    set local role authenticated;
    got := pg_temp.tentar(format('update extrato_lancamentos set %s where id = %s', campo, ent));
    reset role;
    insert into resultado_teste values ('4', 'web: ' || split_part(campo, ' ', 1),
      'TRV01', got, got like 'TRV01%');
  end loop;

  -- Controle: a web explica o lançamento, mas não cria nem apaga.
  set local role authenticated;
  got := pg_temp.tentar(format(
    'update extrato_lancamentos set categoria_id = %s, justificativa = ''teste'' where id = %s',
    cat_comb, sai3));
  reset role;
  insert into resultado_teste values ('4', 'web: grava categoria e justificativa',
    'aceitou', got, got = 'aceitou');

  set local role authenticated;
  got := pg_temp.tentar(
    'insert into extrato_lancamentos (id_banco, data, valor, tipo_banco) values (''teste-011-web'', current_date, 1, ''x'')');
  reset role;
  insert into resultado_teste values ('4', 'web: insere lançamento',
    'recusa 42501', got, got like '42501%');

  set local role authenticated;
  got := pg_temp.tentar(format('delete from extrato_lancamentos where id = %s', sai3));
  reset role;
  insert into resultado_teste values ('4', 'web: apaga lançamento',
    'recusa 42501', got, got like '42501%');

  -- conciliado_em acompanha a categoria.
  select conciliado_em into conc from extrato_lancamentos where id = sai3;
  insert into resultado_teste values ('4', 'conciliado_em preenchido com a categoria',
    'preenchido', coalesce(conc::text, 'vazio'), conc is not null);
  update extrato_lancamentos set categoria_id = null where id = sai3;
  select conciliado_em into conc from extrato_lancamentos where id = sai3;
  insert into resultado_teste values ('4', 'conciliado_em limpo sem categoria',
    'vazio', coalesce(conc::text, 'vazio'), conc is null);

  -- ===================== critério 5: vínculo inválido é recusado =======================
  got := pg_temp.tentar(format(
    'update extrato_lancamentos set ordem_id = %s, movimento_id = %s where id = %s',
    ord_rec, mov_tb_rohan, ent));
  insert into resultado_teste values ('5', 'dois vínculos na mesma linha', 'TRV01', got, got like 'TRV01%');

  got := pg_temp.tentar(format('update extrato_lancamentos set ordem_id = %s where id = %s', ord_rec, sai));
  insert into resultado_teste values ('5', 'ordem numa saída', 'TRV01', got, got like 'TRV01%');

  got := pg_temp.tentar(format('update extrato_lancamentos set ordem_id = %s where id = %s', ord_fec, ent));
  insert into resultado_teste values ('5', 'ordem não recebida', 'TRV01', got, got like 'TRV01%');

  got := pg_temp.tentar(format('update extrato_lancamentos set despesa_id = %s where id = %s', desp, ent));
  insert into resultado_teste values ('5', 'despesa numa entrada', 'TRV01', got, got like 'TRV01%');

  got := pg_temp.tentar(format('update extrato_lancamentos set movimento_id = %s where id = %s', mov_tb_rohan, sai2));
  insert into resultado_teste values ('5', 'saída ligada a movimento TB -> Rohan', 'TRV01', got, got like 'TRV01%');

  got := pg_temp.tentar(format('update extrato_lancamentos set movimento_id = %s where id = %s', mov_rohan_tb, ent2));
  insert into resultado_teste values ('5', 'entrada ligada a movimento Rohan -> TB', 'TRV01', got, got like 'TRV01%');

  got := pg_temp.tentar(format(
    'update extrato_lancamentos set categoria_id = %s, justificativa = null where id = %s', cat_outros, sai3));
  insert into resultado_teste values ('5', 'Outros sem justificativa', 'TRV01', got, got like 'TRV01%');

  got := pg_temp.tentar(format(
    'update extrato_lancamentos set categoria_id = %s, justificativa = ''   '' where id = %s', cat_outros, sai3));
  insert into resultado_teste values ('5', 'Outros com justificativa só de espaços', 'TRV01', got, got like 'TRV01%');

  -- Controles: os vínculos válidos passam (e ficam para o critério 6).
  got := pg_temp.tentar(format(
    'update extrato_lancamentos set ordem_id = %s, categoria_id = %s, justificativa = ''boleto da ordem'' where id = %s',
    ord_rec, cat_frete, ent));
  insert into resultado_teste values ('5', 'controle: ordem recebida numa entrada', 'aceitou', got, got = 'aceitou');

  got := pg_temp.tentar(format(
    'update extrato_lancamentos set despesa_id = %s, categoria_id = %s, justificativa = ''abastecimento'' where id = %s',
    desp, cat_comb, sai));
  insert into resultado_teste values ('5', 'controle: despesa numa saída', 'aceitou', got, got = 'aceitou');

  got := pg_temp.tentar(format(
    'update extrato_lancamentos set movimento_id = %s, categoria_id = %s, justificativa = ''repasse'' where id = %s',
    mov_rohan_tb, cat_repasse, sai2));
  insert into resultado_teste values ('5', 'controle: saída com movimento Rohan -> TB', 'aceitou', got, got = 'aceitou');

  got := pg_temp.tentar(format('update extrato_lancamentos set movimento_id = %s where id = %s', mov_tb_rohan, ent2));
  insert into resultado_teste values ('5', 'controle: entrada com movimento TB -> Rohan', 'aceitou', got, got = 'aceitou');

  got := pg_temp.tentar(format(
    'update extrato_lancamentos set categoria_id = %s, justificativa = ''multa de trânsito'' where id = %s',
    cat_outros, sai3));
  insert into resultado_teste values ('5', 'controle: Outros com justificativa', 'aceitou', got, got = 'aceitou');

  -- Decisão 3: ordem ligada não deixa de ser recebida.
  got := pg_temp.tentar(format('update ordens_pagamento set status = ''fechada'' where id = %s', ord_rec));
  insert into resultado_teste values ('5', 'desfazer recebimento de ordem ligada', 'TRV01', got, got like 'TRV01%');

  -- =========== critério 6: excluir o vinculado mantém categoria e justificativa ===========
  delete from despesas where id = desp;
  select * into l from extrato_lancamentos where id = sai;
  insert into resultado_teste values ('6', 'despesa excluída: sem vínculo, explicação mantida',
    'sem despesa, Combustível, abastecimento',
    format('%s, %s, %s', coalesce(l.despesa_id::text, 'sem despesa'),
           (select nome from categorias_financeiras where id = l.categoria_id), l.justificativa),
    l.despesa_id is null and l.categoria_id = cat_comb and l.justificativa = 'abastecimento');

  delete from movimentos_entre_empresas where id = mov_rohan_tb;
  select * into l from extrato_lancamentos where id = sai2;
  insert into resultado_teste values ('6', 'movimento excluído: sem vínculo, explicação mantida',
    'sem movimento, Repasse à TransBeleze, repasse',
    format('%s, %s, %s', coalesce(l.movimento_id::text, 'sem movimento'),
           (select nome from categorias_financeiras where id = l.categoria_id), l.justificativa),
    l.movimento_id is null and l.categoria_id = cat_repasse and l.justificativa = 'repasse');

  -- A ordem recebida não pode ser excluída (trava da 005), e com o vínculo também não volta
  -- a aberta. O caminho até a exclusão é: tirar o vínculo, desfazer o recebimento, reabrir.
  -- O que se confere aqui é a ação da FK, com uma ordem aberta ligada à força: a trava só
  -- olha o vínculo quando ele muda, e o `set null` é um vínculo vazio.
  ord_apagar := pg_temp.ordem(cli, mot, cam, dia, 2400, true);
  e := pg_temp.lancamento('ordem-apagar', dia, 2400, 'ZZ TESTE CLIENTE');
  update extrato_lancamentos
     set ordem_id = ord_apagar, categoria_id = cat_frete, justificativa = 'vai perder a ordem'
   where id = e;
  alter table ordens_pagamento disable trigger user;
  update ordens_pagamento set status = 'aberta', recebida_em = null, empresa_recebedora = null
   where id = ord_apagar;
  update viagens set ordem_id = null where ordem_id = ord_apagar;
  delete from ordens_pagamento where id = ord_apagar;
  alter table ordens_pagamento enable trigger user;
  select * into l from extrato_lancamentos where id = e;
  insert into resultado_teste values ('6', 'ordem excluída: sem vínculo, explicação mantida',
    'sem ordem, Frete recebido, vai perder a ordem',
    format('%s, %s, %s', coalesce(l.ordem_id::text, 'sem ordem'),
           (select nome from categorias_financeiras where id = l.categoria_id), l.justificativa),
    l.ordem_id is null and l.categoria_id = cat_frete and l.justificativa = 'vai perder a ordem');

  -- ============== critério 7: "Usar nos outros N" muda só as sem categoria ==============
  -- Mesma contraparte: a escolhida (a), duas sem categoria (b, c) e uma já explicada (d).
  -- Outra contraparte: e2, sem categoria, que não pode mudar.
  a := pg_temp.lancamento('c7-a', dia, -100, 'ZZ TESTE POSTO C7');
  b := pg_temp.lancamento('c7-b', dia - 1, -110, 'ZZ TESTE POSTO C7');
  c := pg_temp.lancamento('c7-c', dia - 2, -120, 'ZZ TESTE POSTO C7');
  d := pg_temp.lancamento('c7-d', dia - 3, -130, 'ZZ TESTE POSTO C7');
  e := pg_temp.lancamento('c7-e', dia, -140, 'ZZ TESTE OUTRO POSTO');
  update extrato_lancamentos set categoria_id = cat_outros, justificativa = 'já explicado' where id = d;
  update extrato_lancamentos set categoria_id = cat_comb where id = a;

  -- A mesma consulta que a tela faz antes de perguntar: as outras linhas sem categoria da
  -- contraparte. O N mostrado é o tamanho desta lista.
  select count(*) into n from extrato_lancamentos
   where contraparte = 'ZZ TESTE POSTO C7' and categoria_id is null and id <> a;
  insert into resultado_teste values ('7', 'N mostrado antes de confirmar', '2', n::text, n = 2);

  -- E o mesmo update que a tela faz ao confirmar: os ids da prévia, ainda sem categoria.
  set local role authenticated;
  with alteradas as (
    update extrato_lancamentos set categoria_id = cat_comb
     where id in (b, c) and categoria_id is null
    returning id
  ) select count(*) into n from alteradas;
  reset role;
  insert into resultado_teste values ('7', 'linhas alteradas = N', '2', n::text, n = 2);

  select count(*) into n from extrato_lancamentos where id = d and categoria_id = cat_outros;
  insert into resultado_teste values ('7', 'a já explicada continua com a categoria dela', '1', n::text, n = 1);
  select count(*) into n from extrato_lancamentos where id = e and categoria_id is null;
  insert into resultado_teste values ('7', 'outra contraparte não muda', '1', n::text, n = 1);

  -- ============ critério 8: resumo = variação do saldo, em todos os meses ==============
  -- Duas linhas da TransBeleze em janeiro, uma explicada, para haver um mês com as duas
  -- situações mesmo antes da carga real.
  a := pg_temp.lancamento('c8-a', date '2026-01-10', 1000, 'ZZ TESTE C8', 'TransBeleze');
  b := pg_temp.lancamento('c8-b', date '2026-01-11', -250, 'ZZ TESTE C8', 'TransBeleze');
  update extrato_lancamentos set categoria_id = cat_frete where id = a;

  select count(*) into n from (
    select x.empresa, date_trunc('month', x.data)::date as mes,
           sum(x.valor) as soma,
           coalesce(sum(x.valor) filter (where x.categoria_id is null), 0) as sem
      from extrato_lancamentos x group by 1, 2
  ) linhas
  full join (
    select empresa, mes, sum(total) as soma,
           coalesce(sum(total) filter (where grupo = 'Sem explicação'), 0) as sem
      from extrato_resumo_mensal group by 1, 2
  ) resumo using (empresa, mes)
  where linhas.soma is distinct from resumo.soma or linhas.sem is distinct from resumo.sem;
  insert into resultado_teste values ('8', 'meses em que o resumo não bate com as linhas',
    '0', n::text, n = 0);

  select string_agg(grupo || ' ' || total, ', ' order by grupo) into got
    from extrato_resumo_mensal where empresa = 'TransBeleze' and mes = date '2026-01-01'
     and categoria in ('Frete recebido', 'Sem explicação');
  insert into resultado_teste values ('8', 'janeiro de teste: explicado e sem explicação',
    'Receita da operação 1000.00, Sem explicação -250.00', got,
    got = 'Receita da operação 1000.00, Sem explicação -250.00');

  -- A conferência: com uma sincronização mais nova que todas, a diferença é a conta da
  -- spec. O saldo informado é o que fecharia certo, então a diferença tem de ser zero.
  insert into sincronizacoes_extrato (iniciada_em, terminada_em, de, ate, novas, saldo_banco, disparo)
  select now() + interval '1 hour', now() + interval '1 hour', hoje, hoje, 0,
         c.extrato_saldo_inicial + c.soma_lancamentos, 'manual'
    from extrato_conferencia c;
  select diferenca::text into got from extrato_conferencia;
  insert into resultado_teste values ('3', 'conferência fecha com o saldo certo', '0.00', got, got = '0.00');

  -- Uma sincronização com erro, mais nova ainda, não entra na conferência.
  insert into sincronizacoes_extrato (iniciada_em, terminada_em, erro, disparo)
  values (now() + interval '2 hours', now() + interval '2 hours', 'teste', 'agendado');
  select diferenca::text into got from extrato_conferencia;
  insert into resultado_teste values ('3', 'sincronização com erro fica fora da conferência',
    '0.00', got, got = '0.00');

  -- ======================= critério 10: sem sessão (papel anon) =======================
  foreach campo in array array[
    'extrato_lancamentos', 'categorias_financeiras', 'sincronizacoes_extrato',
    'extrato_resumo_mensal', 'extrato_conferencia'
  ] loop
    set local role anon;
    begin
      execute format('select count(*) from %I', campo) into n;
      got := n || ' linhas';
    exception when others then
      got := 'erro ' || sqlstate || ': ' || sqlerrm;
    end;
    reset role;
    insert into resultado_teste values ('10', 'anon lê ' || campo,
      '0 linhas (equivale ao [] do GET)', got, got = '0 linhas');
  end loop;

  set local role anon;
  got := pg_temp.tentar(format('update extrato_lancamentos set justificativa = ''x'' where id = %s', ent));
  reset role;
  insert into resultado_teste values ('10', 'anon altera lançamento',
    'recusa 42501', got, got like '42501%');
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
