# Sellorapay — carregamento de saldo (Multicaixa Express e Referência)

Segundo fornecedor de pagamentos, ao lado da kursiPay (que continua a ser o destino final). **A Sellorapay não tem ambiente de testes: cada pagamento criado é dinheiro real.** Só entradas: o código nunca chama endpoints de reembolso (a API não os tem).
Este documento **não contém chaves nem segredos** (nunca os escrever aqui, em tickets, em commits ou em logs).

## Regra de ouro
**Nunca usar a chave real (`sk_live_…`) fora da produção** (nem em desenvolvimento, nem em testes, nem em pré-produção). Os testes usam um servidor simulado local (`SELLORAPAY_API_BASE=http://127.0.0.1:…`); com `NODE_ENV=test` o servidor **recusa** o host oficial.

## Variáveis de ambiente (só no `.env` da API; nunca no repositório)
| Variável | Valor |
|---|---|
| `SELLORAPAY_SECRET_KEY` | a chave secreta (`sk_live_…`) |
| `SELLORAPAY_WEBHOOK_SECRET` | o segredo do webhook (`whsec_…`), mostrado na criação do endpoint no painel da Sellorapay |
| `SELLORAPAY_API_BASE` | **opcional e só para testes**: `http://127.0.0.1:<porta>` ou `http://localhost:<porta>`. Qualquer outro host é ignorado (usa-se o oficial `https://api.sellorapay.com/api/gateway/v1`) |

Sem as duas primeiras (ou inválidas) a API arranca na mesma, regista um aviso só com os **nomes** em falta e as rotas da Sellorapay respondem 503. (Variáveis `PAGAMENTOS_*` e `SELLORAPAY_TEMPO_CRIAR_MS` existem só para os testes automáticos: não definir em produção.)

## Webhook
**Configurar no painel da Sellorapay (passo a passo):**
1. Criar um endpoint de webhook com a URL **`https://xclusive.ao/api/webhooks/sellorapay`** (HTTPS, exatamente este endereço: a Sellorapay **não segue redireccionamentos**, por isso a URL não pode redirecionar, por exemplo de `www` para o domínio sem `www`).
2. Selecionar os **QUATRO eventos**: `payment.pending`, `payment.completed`, `payment.failed` e `payment.expired`. (O `webhook.test` é enviado pelo painel e não se seleciona.)
3. Guardar o segredo `whsec_…` mostrado na criação em `SELLORAPAY_WEBHOOK_SECRET` (só no `.env` da API) e reiniciar a API.
4. Enviar um **`webhook.test`** a partir do painel: tem de dar 200 (nos logs da API aparece `Sellorapay webhook` com `resultado: "teste"`; nada é creditado).

Formato (contrato): corpo `{ "id": "evt_…", "type", "created_at", "livemode", "data": { …objeto payment… } }`; cabeçalhos `X-Sellorapay-Event`, `X-Sellorapay-Event-Id` (igual ao `id` do corpo e estável entre tentativas), `X-Sellorapay-Signature: t=<unix>,v1=<hex de 64>` e `User-Agent: Sellorapay-Gateway-Webhooks/1.0`. Assinatura = HMAC-SHA256 de `<t>.<corpo exato>` com o segredo `whsec_…`, comparada em tempo constante, carimbo até 300 s (5 min) e nunca no futuro. Tipos: `payment.pending`, `payment.completed`, `payment.failed`, `payment.expired` e `webhook.test`; cada pagamento gera no máximo um evento de cada tipo. A API responde 2xx em menos de 8 s; qualquer outra resposta (ou nenhuma) conta como falha e a Sellorapay repete a 1, 5, 30, 120 e 360 min (até 6 tentativas). O Nginx não precisa de nada de especial (a rota passa pelo `location /api/`; corpo ≤ 64 kB; não há limitador por IP). Alterações ao Nginx são do dono.

## Definições (tabela `platform_settings`, `value = {"value": …}`; a omissão preserva o comportamento atual)
| Chave | Significado |
|---|---|
| `pagamentos_fornecedor_ativo` | `"kursipay"` (omissão) ou `"sellorapay"`. Ausente ou inválido = `kursipay` |
| `sellorapay_utilizadores_teste` | lista de ids de utilizador. **Vazia ou ausente = TODOS** (quando o fornecedor ativo é a Sellorapay); preenchida = só estes veem e usam a Sellorapay. **Preencher a lista ANTES de passar o fornecedor ativo a `sellorapay`.** |
| `topup_valor_min_sellorapay` | mínimo por carregamento em Kz (piso **2000**: um valor menor ou inválido vale 2000). A transferência manual mantém os 500 Kz |
| `sellorapay_valor_max` | máximo por carregamento (omissão 100 000; até 1 000 000) |

## Como funciona (resumo)
1. `GET /api/wallet/topup/sellorapay/config` diz se está ativa **para esta conta**, o mínimo/máximo e os métodos (GET /methods em cache curto).
2. `POST …/express {valor, telefone}` (o telefone vai só ao fornecedor; guarda-se apenas a versão **mascarada**) e `POST …/referencia {valor}`. O valor é inteiro em Kz.
3. Cria-se o pedido (`topup_requests`, `payment_method='sellorapay'`, `fornecedor='sellorapay'`, referência `XCL-…`) e o registo em `pagamentos_externos` (`a_criar`) **antes** de chamar a API; a `Idempotency-Key` é `xclusive-<referência>` (fixa por carregamento).
4. O saldo só se credita com `payment.completed` verificado **e** o `GET /payments/{id}` a devolver `completed` com valor, referência e `livemode: true` iguais ao nosso registo. **Crédito pelo valor bruto**; `fee`, `net` e `fee_percent` que a Sellorapay reporta ficam gravados (`pagamentos_externos` e `topup_requests.taxa_fee/valor_net/taxa_percent`); nunca são calculados por nós.
5. O varredor (≈ 60 s, no processo da API) é a rede de segurança: consulta os pagamentos por confirmar, liga os «em verificação» pela referência e apanha o pagamento tardio (failed/expired das últimas 48 h).

## Situação → o que acontece
| Situação | O que acontece |
|---|---|
| 5xx ou falha de rede ao criar | repete uma vez, com a **mesma** `Idempotency-Key`; se continuar, o pedido fica **«em verificação»** (`a_criar`, carregamento `processando`), nunca falhado |
| Timeout ao criar (o Express pode demorar ~25 s; limite 35 s) | **sem repetir**; fica «em verificação»; o varredor procura `GET /payments?reference=` (passados 2 min) e liga o pagamento; nunca há segundo pedido |
| «Em verificação» e o fornecedor não conhece o pedido | passados 10 min fecha-se localmente como expirado (motivo `sem_pagamento_no_fornecedor`, carregamento `rejeitado`); **continua creditável** se aparecer um pagamento pago com a referência |
| Utilizador com um pedido «em verificação» | não pode fazer outro (409) até resolver ou passarem 10 min |
| 429 ao criar | resposta 429 com `Retry-After`; **nunca** marca o carregamento falhado (fica `a_criar` fora da contagem «em verificação» e o varredor fecha-o se nada aparecer) |
| 429 num GET (webhook ou varredor) | webhook: 502 sem registar o evento (o fornecedor repete); varredor: pára o ciclo e espera o `Retry-After` |
| 422 `validation_error` ao criar (campos em `error.fields`) | carregamento `rejeitado`, «dados inválidos» (os campos não vão para o utilizador); 422 `invalid_request` (método indisponível): mensagem própria |
| 403 `gateway_disabled` / `account_not_authorized` / `integration_suspended` (e 401, 400 `invalid_request`) | carregamento `rejeitado`, **mensagem neutra** de indisponibilidade ao utilizador e **alerta aos administradores** |
| 409 `idempotency_conflict` ao criar (também significa «pedido igual ainda em processamento») | **nunca é falha**: fica «em verificação» e o varredor consulta; sem segundo pedido |
| Express recusado logo pelo processador (resposta com `status: "failed"` e `failure_message`) | carregamento `rejeitado`; o utilizador vê «pagamento recusado» (a mensagem do processador não é mostrada nem guardada) |
| Resposta à criação incoerente (valor/referência/livemode) | `revisao_manual`, administradores avisados, nunca se manda pagar |
| `payment.completed` mas o GET diz outra coisa / falha | 409 / 502 **sem registar o evento**: o fornecedor repete |
| Pagamento pago depois de `failed`/`expired`/fechado localmente | credita **uma vez** se valor e referência coincidirem |
| Valor, referência ou `livemode` diferentes (ou `livemode` ausente) | **não credita**: `revisao_manual` (motivo `valor_diferente`, `referencia_diferente`, `livemode_falso`) e alerta aos administradores |
| Dois pagamentos para o mesmo carregamento | o segundo vai para revisão (`id_externo_diferente`) |
| Pagamento confirmado sem carregamento nosso | nada se credita; alerta aos administradores |
| `payment.failed`/`payment.expired` depois de creditado | ignorado: **nunca desfaz** um crédito |
| `webhook.test` | 200, registado, sem GET nem crédito |
| Assinatura inválida, carimbo > 300 s ou no futuro, sem `X-Sellorapay-Event-Id` | 400 sem qualquer efeito |

## Limites de abuso (na base de dados: sobrevivem a reinícios)
Por utilizador: no máximo **5 carregamentos Sellorapay por hora**, **60 s** entre pedidos e **1** pedido «em verificação». Teto global em memória: **≤ 50 criações por minuto** (o fornecedor limita a 60). Todos respondem 429/409 em português com `Retry-After`.

## Checklist de ligação (produção)
1. Privacidade/Termos v2.2.2 em vigor (o telemóvel é comunicado à Sellorapay).
2. Migração `add_pagamentos_externos.sql` já aplicada na Neon (PR 1).
3. Variáveis `SELLORAPAY_SECRET_KEY` e `SELLORAPAY_WEBHOOK_SECRET` no `.env` da API; reiniciar a API (o aviso de arranque desaparece).
4. No painel da Sellorapay: endpoint `https://xclusive.ao/api/webhooks/sellorapay`; **«Enviar teste»** (`webhook.test`) → tem de dar 200 (confirmar nos logs: `Sellorapay webhook` com `resultado: "teste"`).
5. `sellorapay_utilizadores_teste` = `[id da conta do dono]` e só depois `pagamentos_fornecedor_ativo` = `"sellorapay"`.
6. **Pagamento real de teste de 2000 Kz** (conta do dono, Multicaixa Express): confirmar **uma só** subida de saldo de 2000 Kz; `pagamentos_externos`: `estado='completed'`, `fee_centimos=20000`, `net_centimos=180000`, `fee_percent=10.00`, `id_externo` preenchido; `topup_requests`: `taxa_fee=200.00`, `valor_net=1800.00`, `taxa_percent=10.00`; uma auditoria `pagamento_creditado`; e que o `GET /payments/{id}` devolve `livemode: true` (se não devolver, o pagamento fica em revisão `livemode_falso`). Repetir com a Referência.
7. Só depois alargar (esvaziar a lista de teste = todos).

## O que só um pagamento real confirma
O **contrato** (campos, `next_action`, envelope do webhook, erros, `/methods`, listagem) está na documentação da Sellorapay e coberto pela suite de contrato; já não é suposição. Continua por confirmar, só com o pagamento real de teste de 2000 Kz:
- que a conta de produção tem o **Multicaixa Express** (e a Referência) **disponíveis** (`GET /methods` com `available: true`) e que o mínimo devolvido é 2000;
- que o **webhook chega** com a assinatura certa para `https://xclusive.ao/api/webhooks/sellorapay` (o `webhook.test` do painel prova a ligação e a assinatura; o `payment.completed` real prova o resto);
- os **tempos reais**: quanto demora o Express a responder (até ~25 s) e quanto tempo a entidade e a referência da Referência demoram a aparecer (12 a 20 s);
- que o `fee` real é 10% (200 Kz em 2000 Kz) e que o `GET /payments/{id}` devolve `livemode: true` num pagamento real;
- que o filtro `GET /payments?reference=` devolve o pagamento pela nossa referência (o código confere a referência de cada item da lista, mas só o uso real mostra o comportamento do filtro).
Se alguma coisa não bater, o pagamento **não credita** (vai para revisão manual) em vez de creditar mal.

## Reverter / desligar
`pagamentos_fornecedor_ativo` → `"kursipay"` (ou apagar a linha): só bloqueia a **criação**; o webhook e o varredor continuam a processar o que já existe.
