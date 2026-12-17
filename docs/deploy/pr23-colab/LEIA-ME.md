# PR 23 — Colab (colaboração em publicações), parte servidor

**Nada foi executado em nenhuma base de dados.** Estes ficheiros são para rever e aplicar à mão na Neon, **antes do deploy** do PR 23 (o código novo lê as colunas e a tabela novas: `select * from users/posts/purchases` falha sem elas).
A funcionalidade nasce **DESLIGADA**: o interruptor global `platform_settings.colab_ativo` não existe (ausente = desligado). Com o interruptor desligado as rotas novas respondem 403 e nenhuma resposta existente muda de forma.

## Ordem

| Passo | Ficheiro | Como corre | O que faz |
|---|---|---|---|
| 1 | `01-valores-de-enum.sql` | **sem transação**, uma instrução de cada vez | 8 valores novos em `notification_tipo` (`colab_convite`, `colab_aceite`, `colab_recusado`, `colab_expirado`, `colab_cancelado`, `colab_terminado`, `colab_venda`, `colab_moderacao`) |
| 2 | `02-colunas-e-tabela.sql` | numa transação (já tem BEGIN/COMMIT) | `users.colab_aceita_convites`, `posts.estado`, `purchases.colab_id`, `colab_parceira` e `colab_origem_id`, tabela nova `colaboracoes` (+ 4 índices na tabela vazia); CHECK e FK sobre tabelas existentes entram `NOT VALID` |
| 3 | `03-indices.sql` | **sem transação**, instrução a instrução | 2 índices parciais em `purchases` com `CREATE INDEX CONCURRENTLY` (não bloqueia escritas) |
| 4 | `04-validar-checks.sql` | normal | valida o CHECK de `posts.estado` e as 2 FK novas de `purchases` |
| — | `05-verificar.sql` | só leitura | todas as linhas têm de dizer `ok` |
| ↩ | `90-reverter.sql` | ver o cabeçalho | reversão (só depois de retirar o código); os valores de enum ficam |

Os `ALTER TYPE ... ADD VALUE` (passo 1) e o `CREATE INDEX CONCURRENTLY` (passo 3) **correm um de cada vez, FORA de transação**. O passo 1 tem de terminar antes de o código novo usar os valores; o passo 4 vem depois do 2.
Tudo é aditivo e idempotente (`IF NOT EXISTS`): repetir um passo não faz mal (os `ADD CONSTRAINT` verificam se já existem). A aplicação ANTIGA continua a funcionar com estas colunas (valores por omissão).

## Ligar a funcionalidade (NÃO feito, decisão tua, depois do deploy)
```sql
INSERT INTO platform_settings (key, value) VALUES ('colab_ativo', '{"value": true}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
-- desligar:  DELETE FROM platform_settings WHERE key = 'colab_ativo';
```
Ligar/desligar tem efeito imediato (lê-se a cada pedido). Desligado: as rotas novas respondem 403. Uma colaboração JÁ aceite continua a dividir o dinheiro e a aparecer nos dois perfis (o compromisso com a parceira não desaparece); os convites pendentes continuam a expirar (o varredor corre sempre).

## O que o código faz com isto
- **posts.estado**: `publicado` (tudo o que já existe), `retido` (à espera da parceira), `rascunho` (devolvido à autora), `encerrado` (colaboração terminada). Só `publicado` é público: a condição vive em `postVisivel()` (lib/takedown.ts), que TODAS as leituras já usavam.
- **colaboracoes**: um convite/colaboração por linha (autora, parceira, percentagem 10 a 90 em passos de 5, estado, expiração aos 7 dias). A percentagem fixa-se na aceitação (nenhuma rota a altera).
- **purchases.colab_id / colab_parceira / colab_origem_id**: cada venda de desbloqueio ou gorjeta numa colaboração grava DUAS linhas (a da autora e a da parceira, mesmo comprador e tipo) na mesma transação da venda. Por isso `scripts/reconciliar-saldos.mjs` (que soma todas as linhas de `purchases`) **não precisa de alteração**: ganhos = Σ(valor − comissão) por vendedora continua a bater; o saldo do comprador = Σ valor das duas linhas = o que pagou.
- A idempotência usa o que já existe: `purchases_comprador_chave_uq` (a chave fica só na linha da autora).
- **Acesso pago em colaboração**: SÓ por compra (a subscrição da autora não dá acesso); a autora e a parceira têm sempre acesso. As publicações normais não mudam.
- **Moderação**: retirar ou repor uma publicação em colaboração ativa avisa a autora e a parceira (`colab_moderacao`, uma vez cada).
- Expiração: à leitura/ação (hora da base de dados) e por varredor (`COLAB_VARREDOR_MS`, 5 min por omissão).
