-- Migration: sincronização diária do extrato do Inter pelo pg_cron
-- (docs/specs/06-conciliacao-bancaria.md)
--
-- Rode este script inteiro no Supabase Dashboard -> SQL Editor -> New query -> Run.
--
-- SÓ DEPOIS DE:
--   1. a migration 011 aplicada;
--   2. a Edge Function `sincronizar-extrato` publicada, com o segredo
--      EXTRATO_SEGREDO_AGENDAMENTO cadastrado em Edge Functions -> Secrets;
--   3. os dois segredos abaixo criados no Vault (Project Settings -> Vault, ou pelo SQL).
--      Os valores NÃO entram neste arquivo: ele vai para o repositório.
--
--        select vault.create_secret(
--          'https://<ref-do-projeto>.supabase.co/functions/v1/sincronizar-extrato',
--          'extrato_url_funcao');
--        select vault.create_secret('<o mesmo valor de EXTRATO_SEGREDO_AGENDAMENTO>',
--          'extrato_segredo_agendamento');
--
-- O QUE FAZ
--   1. Ativa o `pg_net`, a extensão que faz o Postgres chamar uma URL.
--   2. Agenda a tarefa `sincronizar-extrato` todo dia às 10h UTC (7h de Brasília): ela chama
--      a função com o cabeçalho `x-agendamento`, que a função compara com o segredo dela.
--
-- POR QUE O SEGREDO E NÃO UM TOKEN DE SESSÃO
-- O agendamento não tem gerente logado. A verificação de JWT do Supabase fica desligada na
-- função, e ela mesma aceita uma de duas coisas: a sessão de um gerente (o botão da tela) ou
-- este segredo. Sem nenhum dos dois, 401 (critério 10).
--
-- POR QUE 7h
-- A sincronização pega da última data gravada menos 7 dias até hoje, então o horário não
-- decide o que entra — só quando a tela amanhece atualizada. Se uma execução falhar, a do
-- dia seguinte cobre o buraco, e a falha fica em `sincronizacoes_extrato`, visível na tela.
--
-- ONDE VER SE ESTÁ RODANDO
--   - na tela Conciliação, "Sincronizado em" e a faixa de erro;
--   - em `sincronizacoes_extrato` (disparo = 'agendado');
--   - em `cron.job_run_details` (a chamada saiu do Postgres) e `net._http_response` (o que a
--     função respondeu). Consulta pronta no fim deste arquivo.
--
-- IMPACTO NA WEB: nenhum. IMPACTO NO AGENTE: nenhum.
--
-- SE O `create extension` FOR RECUSADO POR PERMISSÃO: ative o pg_net pelo painel
-- (Database -> Extensions -> pg_net) e rode este script de novo. Ele pode rodar mais de uma
-- vez: agendar com um nome que já existe substitui a tarefa anterior.

begin;

create extension if not exists pg_net with schema extensions;

-- O comando lê a URL e o segredo do Vault a cada execução: trocar um deles no Vault vale
-- a partir da próxima, sem reagendar. `timeout_milliseconds` cobre a carga mais longa (a
-- função espera entre as chamadas ao Inter); o padrão do pg_net, 5 s, cortaria a espera.
select cron.schedule(
  'sincronizar-extrato',
  '0 10 * * *',
  $cmd$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets
             where name = 'extrato_url_funcao'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-agendamento', (select decrypted_secret from vault.decrypted_secrets
                         where name = 'extrato_segredo_agendamento')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
  $cmd$
);

commit;

-- Conferência automática. Esperado: quatro linhas, todas com ok = true.
select item, esperado, obtido, obtido = esperado as ok
from (
  values
    ('extensão pg_net ativa',
     '1',
     (select count(*)::text from pg_extension where extname = 'pg_net')),

    ('tarefa agendada às 10h UTC e ativa',
     '1',
     (select count(*)::text from cron.job
       where jobname = 'sincronizar-extrato' and schedule = '0 10 * * *' and active)),

    ('URL da função no Vault',
     '1',
     (select count(*)::text from vault.decrypted_secrets
       where name = 'extrato_url_funcao' and decrypted_secret like 'https://%/functions/v1/sincronizar-extrato')),

    ('segredo de agendamento no Vault',
     '1',
     (select count(*)::text from vault.decrypted_secrets
       where name = 'extrato_segredo_agendamento' and length(decrypted_secret) >= 32))
) as t(item, esperado, obtido);

-- Para testar sem esperar o dia seguinte, rode só o comando da tarefa:
--
--   select net.http_post(
--     url := (select decrypted_secret from vault.decrypted_secrets where name = 'extrato_url_funcao'),
--     headers := jsonb_build_object('Content-Type', 'application/json',
--       'x-agendamento', (select decrypted_secret from vault.decrypted_secrets
--                          where name = 'extrato_segredo_agendamento')),
--     body := '{}'::jsonb, timeout_milliseconds := 120000);
--
-- e, alguns segundos depois, veja a resposta da função e a linha gravada:
--
--   select status_code, content from net._http_response order by created desc limit 1;
--   select * from sincronizacoes_extrato order by id desc limit 1;
--
-- Execuções do agendamento:
--
--   select start_time, status, return_message
--     from cron.job_run_details
--    where jobid = (select jobid from cron.job where jobname = 'sincronizar-extrato')
--    order by start_time desc limit 10;

-- Reversão. Sem o agendamento, a sincronização só acontece pelo botão da tela. O pg_net
-- fica: desligá-lo quebraria qualquer outro uso no projeto. Os segredos do Vault podem ser
-- apagados pelo painel.
--
--   begin;
--   select cron.unschedule('sincronizar-extrato');
--   commit;
