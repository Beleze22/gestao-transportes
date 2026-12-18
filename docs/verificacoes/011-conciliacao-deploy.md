# Spec 06: roteiro de publicação da Conciliação

Passos na ordem. Cada um diz onde fazer e o que deve aparecer. O que é SQL vai no **SQL
Editor** do Supabase. Nenhum valor secreto entra neste arquivo nem no chat: os comandos
copiam direto para a área de transferência.

Onde aparece `<ref>`, use o identificador do projeto: é o começo do endereço em
`VITE_SUPABASE_URL` no `.env.local` (`https://<ref>.supabase.co`), e também aparece na URL do
painel do Supabase. Ele não está escrito aqui de propósito: o Netlify barra o build quando o
valor de uma variável de ambiente aparece num arquivo do repositório.

Pastas citadas:
- `~/Developer/conciliacao-bancaria/Inter_API-Chave_e_Certificado/`: o certificado, a chave e
  o `credenciais.env`. Fica fora do repositório.

---

## 1. Migration 011 (banco)

Rode `agent/migrations/011_conciliacao_bancaria.sql` inteiro. No fim aparece uma conferência
com 10 linhas, **todas com `ok = true`**.

A 011 é aditiva: nenhuma tela que já existe muda, e o agente não usa as tabelas novas. Pode
rodar antes de a web nova estar no ar.

## 2. Testes da 011 (critérios 4 a 8)

Rode `docs/verificacoes/011-conciliacao-testes.sql` inteiro. Ele começa com `begin` e termina
com `rollback`: não deixa nada gravado. Ele termina com duas consultas: o resumo (quantos
passaram e quantos falharam) e o detalhe, com as que falharam no topo. Esperado: **56
passaram, 0 falharam**, e `passou = true` em todas as linhas do detalhe. Se alguma falhar,
pare e me mande o detalhe.

## 3. Segredos

Em **Edge Functions > Secrets**, confira ou crie os seis segredos abaixo. Se a prova de
dezembro já criou alguns, mantenha só os que têm exatamente estes nomes.

| Segredo | De onde vem |
|---|---|
| `INTER_CLIENT_ID` | `credenciais.env` |
| `INTER_CLIENT_SECRET` | `credenciais.env` |
| `INTER_CONTA` | `credenciais.env` |
| `INTER_CERT_B64` | comando abaixo |
| `INTER_KEY_B64` | comando abaixo |
| `EXTRATO_SEGREDO_AGENDAMENTO` | comando abaixo |

No Terminal, um comando por vez. Cada um põe o valor na área de transferência, e você cola no
campo do segredo:

```bash
cd ~/Developer/conciliacao-bancaria/Inter_API-Chave_e_Certificado
base64 -i "Inter API_Certificado.crt" | tr -d '\n' | pbcopy   # cole em INTER_CERT_B64
base64 -i "Inter API_Chave.key" | tr -d '\n' | pbcopy         # cole em INTER_KEY_B64
openssl rand -hex 32 | tr -d '\n' | pbcopy                    # cole em EXTRATO_SEGREDO_AGENDAMENTO
```

**Logo depois do último comando**, com o mesmo valor ainda copiado, rode no SQL Editor
(substituindo o texto entre `< >` pelo que está na área de transferência):

```sql
select vault.create_secret('<cole aqui>', 'extrato_segredo_agendamento');
select vault.create_secret(
  'https://<ref>.supabase.co/functions/v1/sincronizar-extrato',
  'extrato_url_funcao');
```

O segredo precisa ser o **mesmo** nos dois lugares: o `pg_cron` manda o do Vault e a função
compara com o dela. Se errar, gere outro e troque nos dois.

## 4. A função `sincronizar-extrato`

Em **Edge Functions > Deploy a new function > Via Editor**:

1. **Nome: `sincronizar-extrato`, exatamente assim, já na criação.** Renomear depois não muda
   a URL (aconteceu com a prova, que ficou em `super-responder`).
2. Dois arquivos, com o conteúdo de `supabase/functions/sincronizar-extrato/`:
   - `index.ts`
   - `extrato.ts` (botão de adicionar arquivo; o nome tem que ser este, porque o `index.ts`
     importa `./extrato.ts`).
   O `extrato.test.ts` não vai.
3. Publique. Depois, nos detalhes da função, **desligue a verificação de JWT** ("Verify JWT" ou
   "Enforce JWT Verification"). A função confere a sessão por conta própria; com a verificação
   ligada, o `pg_cron` (que não tem sessão) é barrado antes de chegar nela.

Teste sem sessão (critério 10, parte da função). No Terminal:

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST \
  https://<ref>.supabase.co/functions/v1/sincronizar-extrato
```

Esperado: **401**.

## 5. Carga inicial (critérios 2 e 3)

A tela nova ainda não está no ar, então a primeira sincronização é feita pelo console do
navegador. Entre no sistema em produção, abra o console (no Safari: Desenvolvedor > Mostrar
Console JavaScript) e cole:

```js
(async () => {
  const sessao = JSON.parse(localStorage.getItem('sb-<ref>-auth-token'));
  const r = await fetch('https://<ref>.supabase.co/functions/v1/sincronizar-extrato', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + sessao.access_token, 'Content-Type': 'application/json' },
    body: '{}',
  });
  console.log(r.status, await r.json());
})();
```

Leva por volta de 30 a 40 segundos: o ano é lido em quatro janelas de até 89 dias, com 7
segundos de pausa entre as chamadas. Esperado: `200 {novas: ~1070, de: "2026-01-01", ate: <hoje>, saldo_banco: …}`.

**Rode de novo.** Esperado: `200 {novas: 0, …}` (**critério 2**).

Depois, no SQL Editor:

```sql
-- Critério 2: as duas sincronizações, a segunda com 0 novas e sem erro.
select id, disparo, iniciada_em, de, ate, novas, saldo_banco, erro
from sincronizacoes_extrato order by id desc limit 2;

-- Critério 3: saldo de partida + soma das linhas = saldo do Inter. diferenca = 0.00.
select * from extrato_conferencia;

-- Nenhum lançamento repetido (deve voltar vazio).
select empresa, id_banco, count(*) from extrato_lancamentos
group by 1, 2 having count(*) > 1;
```

Se `diferenca` não for `0.00`, pare e me mande o resultado. Não siga para o passo 6.

## 6. Agendamento diário (migration 012)

Só com os passos 3 a 5 feitos. Rode `agent/migrations/012_agendar_sincronizacao_extrato.sql`
inteiro. A conferência no fim tem 4 linhas, **todas `ok = true`**.

Para não esperar o dia seguinte, o fim da 012 tem, comentado, o teste manual: dispara a mesma
chamada do agendamento e mostra a resposta da função. Esperado: status 200 e uma linha nova em
`sincronizacoes_extrato` com `disparo = 'agendado'`.

No dia seguinte, depois das 7h:

```sql
select id, disparo, iniciada_em, novas, erro
from sincronizacoes_extrato where disparo = 'agendado' order by id desc limit 3;
```

## 7. Publicar a web (com a sua autorização)

Depois de eu fazer o merge da branch `spec-06-conciliacao-bancaria` na `stable` e o push, o
Netlify publica a tela. Confira:

- O menu mostra **Conciliação** no grupo Financeiro, com o contador de lançamentos sem
  explicação.
- A tela abre sem faixa vermelha de conferência (**critério 3**, lado da tela).
- **Critério 12:** no celular, a lista aparece como cartões, e dá para escolher categoria,
  escrever justificativa e abrir "Ligar a…" num deles.

**Critério 10**, leitura sem sessão. No Terminal, com a chave publishable (a mesma de
`VITE_SUPABASE_KEY` no `.env.local`; ela é pública, vai no site):

```bash
CHAVE='<chave publishable>'
for t in extrato_lancamentos categorias_financeiras sincronizacoes_extrato extrato_resumo_mensal extrato_conferencia; do
  printf '%s: ' $t
  curl -s "https://<ref>.supabase.co/rest/v1/$t?select=*&limit=1" -H "apikey: $CHAVE"
  echo
done
```

Esperado: `[]` nas cinco.

## 8. Falha visível na tela (critério 9)

1. Em **Edge Functions > Secrets**, troque `INTER_CLIENT_SECRET` por `errado`.
2. Na tela de Conciliação, clique em **Sincronizar agora**. Esperado: aviso de erro e a faixa
   vermelha "A sincronização de … falhou: O Inter recusou o acesso (erro 400). Confira os
   segredos INTER_CLIENT_ID e INTER_CLIENT_SECRET…" (o número do erro pode ser 400 ou 401).
3. No SQL Editor:
   ```sql
   select id, disparo, iniciada_em, erro from sincronizacoes_extrato order by id desc limit 1;
   ```
   Esperado: a mesma mensagem em `erro`.
4. **Volte o valor certo** de `INTER_CLIENT_SECRET` (do `credenciais.env`) e sincronize de novo.
   A faixa vermelha some.

## 9. Limpeza

- Apague a função de prova **`super-responder`** em Edge Functions. Ela não é mais usada e
  aceita chamadas com sessão.
- Me avise as datas em que a 011 e a 012 foram aplicadas, para eu atualizar a tabela do README.
