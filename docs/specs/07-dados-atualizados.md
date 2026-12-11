# Spec 07 — Dados atualizados ao voltar para a página

Rascunho para revisão (10/12/2026). Pré-requisito: nenhum; não depende da Spec 06.
Sem protótipo: não há tela nova. O único elemento visível é um aviso de falha, no padrão
dos avisos que já existem (toast do `sonner`).

## Problema

A web carrega tudo uma vez, quando a página abre (`buscarDados()` em
`src/hooks/useTransporteData.js`), e só busca de novo depois de uma gravação feita por ela.
O que muda no banco por outro caminho não chega à página aberta: o agente do Telegram, a web
aberta no celular e o `pg_cron` que passa a viagem para `concluida` (migration 008).

Na prática: o gerente deixa a web aberta no notebook, lança ou altera viagens pelo celular e
no dia seguinte abre o notebook. A página mostra os números da última vez que foi
recarregada, sem nenhum sinal de que estão velhos. Só um F5 corrige.

Hoje uma busca que falha também passa sem aviso: o código só troca as listas que vieram com
dados (`if (cli.data) …`). Se uma das 14 consultas falha, a tela mistura listas novas e
velhas, e ninguém fica sabendo.

## Escopo

| Lado | Afetado? | O quê |
| --- | --- | --- |
| Supabase | Não | Nenhuma mudança de schema, RLS ou trigger. Só as mesmas 14 consultas de leitura, mais vezes |
| Web | Sim | `useTransporteData.js` passa a buscar de novo quando a página volta a ficar visível ou a rede volta; aviso de falha; seleção do A faturar e do Legado ajustada à lista nova |
| Agente | Não | Não lê nem grava nada diferente |

Fica de fora:

- Atualização em tempo real (Supabase Realtime). Precisa de replicação por tabela e de
  cuidado com RLS no canal, e de qualquer forma exige esta busca ao voltar, porque o canal cai
  quando o notebook dorme.
- Busca periódica com a página à vista (a cada N minutos). Com a página em primeiro plano, quem
  está olhando é quem está mexendo, e trocar os dados embaixo dele atrapalha mais do que ajuda.
- Indicador permanente "Atualizado às HH:MM". Pode vir depois, se o aviso de falha não bastar.
- A carga inicial (com spinner) continua como está, inclusive no tratamento de erro. Fica
  registrado no `MELHORIAS.md`.

## Regras

1. **Quando buscar.** Em dois momentos: quando a página volta a ficar visível (evento
   `visibilitychange` com `document.visibilityState === "visible"`) e quando a rede volta
   (evento `online`). Abrir a tampa do notebook, voltar de outra aba ou de outro programa e
   reconectar o Wi-Fi caem nesses dois eventos.
2. **Só se os dados tiverem mais de 1 minuto.** A idade conta a partir da última busca
   **bem-sucedida**, seja a carga inicial, uma recarga depois de gravar ou esta busca
   automática. Alternar rápido entre abas não dispara as 14 consultas toda vez.
3. **Trocar de tela continua sem buscar.** O critério 9 da Spec 04 segue valendo: a busca
   depende de a página voltar a ficar visível, não da rota.
4. **Silenciosa.** A busca usa o modo `silencioso` que já existe: sem spinner de tela cheia.
   Ficam como estão a tela atual, os filtros do Painel, o rascunho de Nova viagem e Nova
   despesa, os grupos abertos no A faturar e no Legado e qualquer modal aberto.
5. **Tudo ou nada.** Numa busca silenciosa (a automática e a recarga depois de gravar), as
   listas só são trocadas se as 14 consultas derem certo. Se uma falhar, a tela continua
   inteira com os dados anteriores, que pelo menos são coerentes entre si.
6. **A busca mais recente ganha.** Se uma busca começa e, antes de ela terminar, outra começa
   (por exemplo, a automática ao voltar para a aba e a recarga de uma gravação logo em
   seguida), o resultado da mais antiga é descartado quando chegar. Sem isso, a resposta
   atrasada da busca automática poderia trazer de volta o estado de antes da gravação. O
   mesmo vale para as gravações que trocam a linha direto na lista, sem nova busca (editar,
   cancelar, reativar e excluir viagem ou despesa, cadastrar cliente, motorista, caminhão ou
   categoria): elas também descartam a busca que estiver no ar.
7. **Falha avisa, uma vez.** Quando a busca silenciosa falha, aparece um aviso de erro:
   "Não foi possível atualizar os dados. Os números na tela podem estar desatualizados.",
   com o botão "Tentar de novo". O aviso não se repete a cada falha (usa um `id` fixo no
   toast) e some sozinho quando uma busca seguinte dá certo.
8. **Seleção acompanha a lista.** No A faturar e no Legado, uma viagem marcada que deixou de
   estar no grupo depois da busca (foi para uma ordem pelo celular, foi cancelada, mudou de
   cliente) deixa de contar. Contador, soma e ação do rodapé usam só as viagens marcadas que
   ainda estão na tela. Hoje a soma já filtra, mas o contador (`marcadas.size`) e os ids
   enviados à ação (`idsSelecionados`) usam a seleção crua, e passariam a divergir da soma.
9. **Sessão expirada não muda nada aqui.** A biblioteca do Supabase renova o token antes da
   consulta. Se não conseguir, a sessão cai e o `PortaoSessao` mostra o login, como hoje.

## Mudanças na web

- `src/hooks/useTransporteData.js`
  - `buscarDados` guarda a hora da última busca bem-sucedida e um contador de busca (ambos em
    `useRef`). Ao terminar, só aplica o resultado se for da busca mais recente (regra 6).
  - No modo silencioso, confere os 14 resultados antes de trocar qualquer lista (regra 5).
    Em caso de falha, lança ou devolve o erro para quem chamou decidir o aviso.
  - Um `useEffect` registra os ouvintes de `visibilitychange` e `online`, chama a busca
    silenciosa quando a regra 2 permite e remove os ouvintes na desmontagem.
  - O aviso da regra 7 sai daqui com o `toast` do `sonner`, que já é usado no `App.jsx`.
- `src/components/ListaAgrupadaPorCliente.jsx`: contador e `idsSelecionados` passam a sair de
  `viagensMarcadas`, não de `marcadas` (regra 8).
- Nenhuma tela nova, nenhum componente novo, nenhuma biblioteca nova.

Recargas que já existem depois de gravar (`recarregar()` e os `buscarDados({ silencioso:
true })` de `handleSalvarViagem` e `handleSalvarDespesa`) passam pelas regras 5 a 7. Hoje,
se uma delas falha, a gravação deu certo mas a tela fica velha sem aviso; com esta spec, o
aviso aparece.

## Critérios de aceite

1. Com a web aberta no notebook, alterar uma viagem pelo celular (ou pelo Telegram), ir para
   outra aba por mais de 1 minuto e voltar: a alteração aparece sem recarregar a página. A
   aba Network mostra as 14 consultas.
2. Voltar para a aba antes de 1 minuto: nenhuma consulta nova.
3. Trocar de tela pelo menu continua sem disparar consultas (critério 9 da Spec 04).
4. Com um rascunho pela metade em Nova viagem, filtros mudados no Painel e um grupo aberto no
   A faturar, sair da aba por mais de 1 minuto e voltar: rascunho, filtros, grupo aberto e
   tela atual continuam iguais.
5. Marcar duas viagens de um cliente no A faturar; pelo celular, colocar uma delas numa
   ordem; voltar à aba depois de 1 minuto: o rodapé mostra "1 selecionada" com a soma dela, e
   "Criar ordem" envia só ela.
6. Com o DevTools em "Offline", sair da aba por mais de 1 minuto e voltar: os dados
   anteriores continuam na tela, inteiros, e o aviso da regra 7 aparece uma vez. Repetir sair
   e voltar não empilha avisos. Voltar para "Online" dispara a busca sozinha (evento `online`)
   e o aviso some.
7. "Tentar de novo" no aviso, com a rede de volta, atualiza os dados e fecha o aviso.
8. Com o DevTools em "Slow 3G", voltar para a aba (disparando a busca automática) e logo em
   seguida salvar uma edição de viagem: quando tudo termina, a tela mostra a viagem como foi
   salva.
9. Abrir a ordem #N numa aba, excluí-la pelo celular e voltar à aba depois de 1 minuto: a tela
   mostra "Ordem #N não encontrada. Ela pode ter sido excluída.", que já existe, sem erro.
10. Deixar a web aberta no notebook de um dia para o outro, com alterações feitas pelo celular
    no meio: ao abrir o notebook, os dados aparecem atualizados ou aparece o login (se a sessão
    caiu). Nunca dados velhos sem aviso.
11. `npm run build` sem erro e `npx eslint src/` sem erro novo além dos 4 pré-existentes.
12. `cd agent && npm test` passa sem mudança no agente.

## Como testar e ordem de deploy

Não há migration. Só a web sobe.

1. Rodar local com `npm run dev` e testar os critérios 1 a 9. Os critérios 1, 5 e 9 precisam
   de um segundo aparelho (ou de outra janela anônima com outro login) alterando o banco.
2. Critérios 11 e 12.
3. Push na `stable` depois do merge da branch `spec-07-dados-atualizados`.
4. Em produção: critério 10, de um dia para o outro.

## Riscos e reversão

| Risco | Consequência | Proteção |
| --- | --- | --- |
| Busca atrasada sobrescrevendo uma gravação | Tela volta ao estado anterior à gravação, o que parece "não salvou" | Regra 6; critério 8 |
| Falha parcial misturando listas novas e velhas | Totais que não batem entre telas (ordem nova sem resumo, por exemplo) | Regra 5; critério 6 |
| Seleção com viagem que saiu da lista | Contador e ação diferentes da soma mostrada | Regra 8; critério 5. Mesmo sem isso, o banco recusa com `TRV01` mover viagem que já está em ordem fechada |
| Volume de consultas | 14 consultas a cada volta à aba depois de 1 minuto. Com dois gerentes, dezenas por dia | Regra 2. Folgado no plano do Supabase |
| Dados trocando enquanto o gerente olha | Linha muda de lugar no momento do clique | A busca só dispara ao voltar para a página, nunca com ela à vista |

**Reversão.** Revert do commit da web. Não há nada no banco para desfazer.
