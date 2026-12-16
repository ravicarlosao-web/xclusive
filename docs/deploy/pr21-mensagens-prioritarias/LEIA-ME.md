# PR 21 — Mensagens prioritárias (pay-to-read), parte servidor

**Nada foi executado em nenhuma base de dados.** Estes ficheiros são para rever e aplicar à mão na Neon, **antes do deploy** do PR 21 (o código novo lê as colunas novas).
A funcionalidade nasce **DESLIGADA**: o interruptor global `platform_settings.mensagens_prioritarias_ativo` não existe (ausente = desligado) e nenhuma conta tem a opção ligada.

## Ordem

| Passo | Ficheiro | Como corre | O que faz |
|---|---|---|---|
| 1 | `01-valores-de-enum.sql` | **sem transação** (cada linha à parte) | acrescenta `mensagem_prioritaria` a `purchase_tipo` e a `notification_tipo` |
| 2 | `02-colunas.sql` | numa transação (já tem BEGIN/COMMIT) | colunas novas em `users` (2) e `messages` (3) + CHECK `NOT VALID` |
| 3 | `03-indices.sql` | **sem transação**, instrução a instrução | 3 índices parciais com `CONCURRENTLY` (não bloqueia escritas) |
| 4 | `04-validar-checks.sql` | normal | valida os 3 CHECK |
| — | `05-verificar.sql` | só leitura | todas as linhas têm de dizer `ok` |
| ↩ | `90-reverter.sql` | ver cabeçalho | reversão (só depois de retirar o código); os valores de enum ficam |

O passo 1 tem de terminar antes de o código novo usar o valor; os restantes passos são independentes entre si, exceto 4 depois de 2.
Tudo é aditivo e idempotente (`IF NOT EXISTS`): repetir um passo não faz mal. A aplicação ANTIGA continua a funcionar com estas colunas (valores por omissão).

## Ligar a funcionalidade (NÃO feito, decisão tua, depois do deploy)
```sql
INSERT INTO platform_settings (key, value) VALUES ('mensagens_prioritarias_ativo', '{"value": true}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
-- desligar:  DELETE FROM platform_settings WHERE key = 'mensagens_prioritarias_ativo';
```
Ligar/desligar tem efeito imediato (lê-se a cada pedido). Desligado: as rotas novas respondem 403 e nada muda para ninguém.

## O que o código faz com isto
- `users.mensagens_prioritarias_ativo` / `preco_mensagem_prioritaria`: a criadora **verificada** liga e define o preço (inteiro de Kz entre os mesmos mínimo e máximo das gorjetas: 50 a 100 000).
- `messages.prioritaria` / `valor_prioritaria` / `compra_prioritaria_id`: a mensagem paga, ligada à sua linha em `purchases` (tipo `mensagem_prioritaria`). Pendente/respondida deduz-se (não se guarda).
- A idempotência usa o que já existe: `purchases.chave_idempotencia` + `purchases_comprador_chave_uq` (uma cobrança por remetente e chave).
- Reconciliação: `scripts/reconciliar-saldos.mjs` já soma TODAS as linhas de `purchases`, por isso não precisa de alteração.
