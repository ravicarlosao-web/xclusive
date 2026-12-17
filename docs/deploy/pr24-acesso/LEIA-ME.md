# PR 24 — Regras de acesso às publicações (regra B)

**Nada foi executado em nenhuma base de dados.** Este PR não acrescenta colunas, tabelas nem valores de enum: o código novo funciona sobre a base atual. O que está aqui são consultas
de leitura para decidires, e um passo de dados (aditivo e com reversão) para limpar subscrições que o código antigo deixou ativas.

## Ordem

1. **`01-leitura.sql`** — só leitura (`BEGIN READ ONLY … ROLLBACK`). Corre-o na Neon ANTES do deploy e **revê o resultado** (a), (b), (c), (d), (e).
2. **Tu revês.** O que interessa: (a) deve dar 0 (média exclusiva fora da zona privada); (b) são as criadoras que vendem com preço mas têm subscrição gratuita (a regra nova trata-as bem:
   só quem compra vê); (c) são as subscrições gratuitas que o passo 02 termina; (d2) diz quantos fãs deixam de ver publicações com preço por só estarem subscritos.
3. **`02-dados.sql`** — termina (estado `expirada`) as subscrições GRATUITAS ativas de criadoras que já estão «paga». Copia primeiro as linhas para `subscricoes_gratuitas_pr24` e só toca em
   `subscriptions`. O ficheiro verifica, antes de gravar, que saldos, ganhos e `purchases` (nº de linhas e soma) ficam iguais; se algo não bater, desfaz tudo. Corre numa só transação:
   `psql -v ON_ERROR_STOP=1 -f 02-dados.sql`. É seguro repetir (não duplica a cópia nem altera mais nada).
4. **Deploy** do PR 24.

Reversão do passo 02: `90-reverter-dados.sql` (repõe as que continuam `expirada` e sem fim, e que não colidam com uma subscrição ativa do mesmo par).
O deploy do código não depende do passo 02 para funcionar: a regra nova já não deixa uma subscrição gratuita abrir publicações com preço; o passo 02 tira o acesso às **exclusivas sem preço**
a quem tinha uma subscrição gratuita de uma criadora entretanto «paga».

## O que o código faz (resumo)
- Exclusiva **com preço** = venda única, para toda a gente: só a autora, a parceira de uma colaboração ativa e quem comprou o desbloqueio. Nenhuma subscrição abre.
- Exclusiva **sem preço** = conteúdo de subscrição (`subscricaoComAcesso`, inclui a gratuita).
- Uma só função decide (`lib/exclusiveAccess.ts` → `decidirAcesso`); o post individual, o feed, o Explorar, o perfil, os destaques, as colecções e o desbloqueio usam-na.
- Quando a criadora muda para «paga» (`PATCH /creator/subscription-type`), as subscrições gratuitas dela terminam na mesma transação; as pagas não se tocam.
- Publicação exclusiva **bloqueada**: o servidor não envia a legenda (`legenda: null`, `legendaOculta: true`); contadores continuam visíveis.
