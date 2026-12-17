# PR 31 — Índices das tabelas quentes (auditoria de lançamento, item C1)

**Nada foi executado em nenhuma base de dados de produção.** Estes ficheiros são para rever e aplicar à mão na Neon. O código da app, o admin e a lógica de dinheiro não mudam. Só mudam estes ficheiros e a declaração dos mesmos índices no esquema (ver o fim).

Situação confirmada na Neon antes deste PR: `posts`, `notifications`, `comments` e `post_media` só tinham a chave primária; `likes` tinha `likes_unique`; `purchases` tinha `purchases_comprador_chave_uq`, `purchases_vendedor_tipo_criado_em_idx` e os dois de Colab.

## Ficheiros e ordem
| Ordem | Ficheiro | O que faz |
|---|---|---|
| 0 | (Neon) | Criar um **ramo de segurança** (ponto de retorno), como nas outras migrações. Ligar pelo endereço **direto** (sem `-pooler`). |
| 1 | `01-indices.sql` | Cria 11 índices, um comando por índice (`CREATE INDEX CONCURRENTLY IF NOT EXISTS`). Fora de transação. Idempotente. |
| 2 | `02-verificacao.sql` | Só leitura. Tem de dar 11 linhas com `existe = t` e `valido = t`, `tudo_certo = t` e nenhum «indice_invalido». |
| — | `90-reverter.sql` | `DROP INDEX CONCURRENTLY IF EXISTS` dos 11. Só apaga índices; nunca dados. |

Aplicar: `psql "$DATABASE_URL" -f 01-indices.sql` (o `psql` executa cada comando em autocommit, o que o `CONCURRENTLY` exige) e depois `psql "$DATABASE_URL" -f 02-verificacao.sql`. No editor SQL da Neon: um comando de cada vez. **Não** embrulhar em `BEGIN`/`COMMIT`.
Pode ser aplicado **antes ou depois** do deploy (a app não depende destes índices; sem eles só fica mais lenta). `CONCURRENTLY` não bloqueia leituras nem escritas.

## Tamanho e tempo esperados
Medidos na base local de volume (200 000 publicações, 300 000 ficheiros de média, 1 000 000 de notificações, 500 000 comentários, 600 000 gostos, 400 000 seguidores, 300 000 compras, 50 000 subscrições): **~120 MB de índices no total** e **~4 s** para criar os 11 (PostgreSQL 16, máquina de testes).

| Índice | Tamanho (volume de teste) |
|---|---|
| `notifications_destinatario_criado_idx` | 30 MB |
| `likes_tipo_criado_idx` | 18 MB |
| `comments_post_criado_idx` | 15 MB |
| `likes_alvo_idx` / `comments_criado_idx` | 11 MB / 11 MB |
| `purchases_comprador_criado_idx` | 9 MB |
| `follows_seguido_idx` | 8,7 MB |
| `post_media_post_ordem_idx` | 6,6 MB |
| `notifications_destinatario_nao_lidas_idx` | 1,5 MB |
| `posts_autor_publicado_idx` | 1,4 MB |
| `subscriptions_criador_estado_idx` | 0,5 MB |

Na produção o volume de hoje é muito menor, por isso espera-se **segundos a poucos minutos** (numa computação pequena da Neon, até ~10× mais lento do que na máquina de testes). O custo é proporcional ao tamanho da tabela: `notifications` é a maior. Cada índice acrescenta um pouco de trabalho a cada escrita na tabela (gostos e notificações são as mais escritas): é o preço de leituras de milissegundos em vez de leituras completas da tabela.

## Se um índice ficar INVÁLIDO
Acontece se o `CREATE INDEX CONCURRENTLY` for interrompido (ligação cortada, cancelado, erro). O `02-verificacao.sql` mostra `valido = f` e lista-o em «indice_invalido». Um índice inválido **não é usado nas consultas mas continua a custar em cada escrita**, e o `IF NOT EXISTS` do `01` **não o recria** (já existe). Passos:
1. `DROP INDEX CONCURRENTLY IF EXISTS <nome_do_indice>;`
2. Voltar a correr o comando desse índice do `01-indices.sql` (ou o ficheiro todo: é idempotente).
3. Voltar a correr o `02-verificacao.sql`.
(Testado localmente forçando um índice inválido: aparece em `valido = f` e em «indice_invalido»; depois do passo 1 e 2 fica `tudo_certo = t`.)

## PASSO 0 — Investigação: consultas reais e cobertura por índice
Cobertura = o que já existia na Neon (ver acima). «Falta» = a consulta lia a tabela inteira (`Seq Scan`) nas medições com volume.

| Tabela | Consulta real (endpoint) | Índice necessário | Já coberto? |
|---|---|---|---|
| **notifications** | `GET /notifications`: `destinatario_id = ? ORDER BY criado_em DESC LIMIT 20 OFFSET` | `(destinatario_id, criado_em)` | **Falta** (só a PK) → `notifications_destinatario_criado_idx` |
| | `GET /notifications/unread-count` (cada utilizador ligado, de 30 em 30 s) e `POST /notifications/read-all`: `destinatario_id = ? AND lida = false` | parcial `(destinatario_id) WHERE lida = false` | **Falta** → `notifications_destinatario_nao_lidas_idx` |
| | admin: `alvo_id = ? AND tipo LIKE 'colab_%' … LIMIT 50` (ficha de colaboração) | `(alvo_id)` | Falta, mas é só no admin, raro e limitado a 50 linhas: **não proposto** |
| **comments** | `GET /posts/:id/comments`: `post_id = ? AND comentario_pai_id IS NULL … ORDER BY criado_em DESC LIMIT 30` | `(post_id, criado_em)` | **Falta** → `comments_post_criado_idx` |
| | contagem por publicação em cada página de feed/perfil (`post_id IN (…) GROUP BY post_id`) e no detalhe | o mesmo `(post_id, …)` | **Falta** → o mesmo índice |
| | janela de 72 h de «Em alta»/«Para ti»: `criado_em > ? AND retirado_em IS NULL GROUP BY post_id` | parcial `(criado_em) WHERE retirado_em IS NULL` | **Falta** → `comments_criado_idx` |
| **post_media** | ficheiros de cada página de feed/perfil/coleções: `post_id IN (…) ORDER BY ordem` | `(post_id, ordem)` | **Falta** → `post_media_post_ordem_idx` |
| | `POST /posts`: deteção de reenvio (`url IN (…)` ligado a `posts` do autor) | `(url)` | Falta, mas só corre ao PUBLICAR (1× por publicação); a medir se a tabela crescer: **não proposto** |
| **likes** | contagem de gostos por publicação (`alvo_tipo='post' AND alvo_id IN (…) GROUP BY alvo_id`), detalhe do post, sugestões, apagar os gostos ao retirar | `(alvo_tipo, alvo_id)` | **NÃO coberto**: `likes_unique (utilizador_id, alvo_tipo, alvo_id)` começa por `utilizador_id` → `likes_alvo_idx` |
| | «o utilizador gostou?» (`utilizador_id = ? AND alvo_tipo AND alvo_id`), gostar/desgostar | `(utilizador_id, alvo_tipo, alvo_id)` | **Coberto** por `likes_unique` |
| | janela de 72 h de «Em alta»/«Para ti»: `alvo_tipo = 'post' AND criado_em > ? GROUP BY alvo_id` | `(alvo_tipo, criado_em)` | **Falta** → `likes_tipo_criado_idx` |
| **purchases** | Carteira «Histórico» (`comprador_id = ? AND colab_parceira = false ORDER BY criado_em DESC`), desbloqueios já pagos de cada publicação exclusiva do feed (`comprador_id = ? AND tipo = 'ppv' AND conteudo_id IN (…)`), colecção «Comprado» | `(comprador_id, criado_em)` | **NÃO coberto**: `purchases_comprador_chave_uq` é parcial (`WHERE chave_idempotencia IS NOT NULL`) e o planeador não o usa → `purchases_comprador_criado_idx` |
| | idempotência de gorjetas/mensagens (`comprador_id = ? AND chave_idempotencia = ?`) | — | **Coberto** por `purchases_comprador_chave_uq` |
| | Painel Criador (estatísticas, ganhos, transações), gorjetas, mensagens prioritárias, vendas de colaboração (`vendedor_id = ? [AND tipo]`, `colab_id`) | — | **Coberto** por `purchases_vendedor_tipo_criado_em_idx` e `purchases_colab_*` (o vendedor é a 1.ª coluna; medido: Bitmap Index Scan) |
| **posts** | contagens de publicações e listas por autor(es) (`autor_id [= \| IN] … AND estado = 'publicado'`): Painel Criador, perfil, `/users/me`, sugestões | parcial `(autor_id) WHERE estado = 'publicado'` | **Falta** → `posts_autor_publicado_idx` |
| | feed «Tudo»/«Para ti»/Explorar (`ORDER BY criado_em DESC, id DESC LIMIT 12`) | `(criado_em DESC, id DESC)` parcial | **AVALIADO E REJEITADO** (ver abaixo) |
| | perfil (`autor_id = ? OR id IN (SELECT … colaboracoes)`) e «A seguir» (`autor_id IN (…) OR id IN (…)`) | — | **Nenhum índice resolve** o `OR` com sub-consulta: fica leitura da tabela (só uma mudança na consulta, noutro PR) |
| **follows** | contagem de seguidores (cada perfil, `/auth/me`, login), «quem me segue» (`seguido_id = ?`) | `(seguido_id, seguidor_id)` | **NÃO coberto**: `follows_unique (seguidor_id, seguido_id)` só serve «quem eu sigo» → `follows_seguido_idx` |
| | «quem eu sigo», `seguindo` do feed (`seguidor_id = ? AND estado = 'aceite'`) | — | **Coberto** por `follows_unique` |
| **subscriptions** | Painel Criador (subscritores ativos, receita do mês, acesso: `criador_id = ? AND estado …`) | `(criador_id, estado)` | **Falta** (os existentes começam por `subscritor_id`) → `subscriptions_criador_estado_idx` |
| | «A subscreve B», subscrições do utilizador | — | **Coberto** por `subscriptions_unica_ativa` e `subscriptions_subscritor_criador_idx` |
| **colaboracoes** | `parceira_id/autora_id + estado` (feed, perfil) | — | **Coberto** (`colaboracoes_parceira_estado_idx`, `colaboracoes_autora_estado_idx`) |
| **saved_posts, destaques, destaque_itens** | por utilizador / criadora / destaque / post | — | **Coberto** (únicos e índices dos PR de destaques) |
| **users** (pesquisa) | `lower(username) LIKE '%…%'` | só com `pg_trgm` (extensão) | Fora do âmbito (precisa de extensão; 30 000 utilizadores lêem-se em ~10 ms) |

### Índices avaliados e REJEITADOS
- **`posts (criado_em DESC, id DESC) WHERE estado = 'publicado' AND retirado_em IS NULL` (feed global).** Medido com o volume de teste: (a) **piora** o separador «Para ti»: o planeador passa a percorrer o índice pela ordem do tempo com um `Nested Loop` sobre as agregações de 72 h, e a consulta, que demorava ~230 ms, **passou de 4 minutos e foi cancelada aos 30 s** (reproduzido com `EXPLAIN ANALYZE` e `statement_timeout`); (b) **não ajuda** «Tudo» nem Explorar (291 → 306 ms), porque a consulta calcula `count(*) over()` (o total) e por isso lê todas as linhas na mesma. Só passa a valer a pena quando a consulta do feed deixar de calcular o total e de juntar as agregações antes de limitar (alteração de código, PR à parte; ver «Seguimentos»).
- `notifications (alvo_id)` e `post_media (url)`: só admin ou só ao publicar (ver tabela).

## Resultados (base local de volume; tempo total de BD por pedido, mediana; «antes» = duas corridas)
| Pedido | Antes (ms) | Depois (ms) |
|---|---|---|
| Nº de não lidas (utilizador com mais avisos) | 42 / 37 | **0,1** |
| Lista de notificações | 38 / 27 | **0,2** |
| Comentários da publicação mais comentada | 20 / 19 | **0,4** |
| Carteira: histórico do comprador | 14 / 15 | **0,2** |
| Perfil de criadora (publicações), grande / pequena | 190 / 167 (e 204 / 194) | **56 / 46** |
| Painel Criador: estatísticas | 30 / 40 | **7,5** |
| Feed «A seguir» | 220 / 198 | **71** |
| Feed «Em alta» | 384 / 416 | **163–209** |
| Feed «Para ti» | 401 / 418 | **205–272** |
| Feed «Tudo» / Explorar | 478 / 418 · 476 / 483 | 298–303 · 329–371 |
| Perfil (dados), Painel Criador: ganhos / transações | 40–57 · 6 · 10 | 34–44 · 6 · 8–11 |

Pormenores e planos completos (`EXPLAIN (ANALYZE, BUFFERS)`) no relatório do PR. Nos feeds e perfis o ganho vem das consultas de apoio (ficheiros, gostos, comentários, seguidores: deixam de ler tabelas inteiras). A consulta principal de «Tudo»/Explorar/«Para ti» continua a ser uma leitura completa de `posts` (~200–290 ms com 200 000 publicações) por causa do `count(*) over()` e do `OR` da colaboração: **não há índice que a resolva** sem mudar a consulta (ver «Seguimentos»).

## Seguimentos (fora deste PR, código)
Para o feed e os perfis deixarem de ler `posts` por inteiro: (1) não calcular `count(*) over()` quando há cursor; (2) separar o `OR` (`autor_id = … OR id IN (colaboracoes)`) em duas consultas ou `UNION`; (3) só então criar `posts (criado_em DESC, id DESC) WHERE estado = 'publicado' AND retirado_em IS NULL` e medir «Para ti» de novo.

## Esquema (`lib/db/src/schema`)
Os 11 índices estão **declarados** nos ficheiros de esquema (`posts.ts`, `notifications.ts`, `follows.ts`, `subscriptions.ts`) com **a mesma definição** do SQL. Razão: sem isso, um `drizzle-kit push` (só desenvolvimento; `scripts/post-merge.sh`) **apagaria** estes índices (verificado). Não gera migração: o projeto não usa migrações do `drizzle-kit` (só `push` e SQL manual), e com os índices já criados o `push` não vê diferenças (verificado: nenhum `CREATE`/`DROP INDEX` para estes 11). Os índices «por data» são crescentes (sem `DESC`) de propósito: o Postgres percorre-os ao contrário (`Index Scan Backward`) com o mesmo custo, e o `drizzle-kit` não consegue declarar `DESC` de forma que coincida com a base.
