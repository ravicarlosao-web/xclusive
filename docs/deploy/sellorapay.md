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
URL a registar no painel da Sellorapay: `https://xclusive.ao/api/webhooks/sellorapay` (eventos `payment.pending`, `payment.completed`, `payment.failed`, `payment.expired`; o `webhook.test` do painel responde 200 sem creditar). Assinatura `X-Sellorapay-Signature: t=<unix>,v1=<hex>` (HMAC-SHA256 de `<t>.<corpo exato>`), carimbo até 300 s; `X-Sellorapay-Event-Id` deduplica. O Nginx não precisa de nada de especial (a rota passa pelo `location /api/`; corpo ≤ 64 kB; não há limitador por IP). Alterações ao Nginx são do dono.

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
| 4xx/422 ao criar (recusa clara) | carregamento `rejeitado`, mensagem em português; 401/403 também avisa os administradores |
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
6. **Pagamento real de teste de 2000 Kz** (conta do dono, Multicaixa Express): confirmar **uma só** subida de saldo de 2000 Kz; `pagamentos_externos`: `estado='completed'`, `fee_centimos=20000`, `net_centimos=180000`, `fee_percent=10.00`, `id_externo` preenchido; `topup_requests`: `taxa_fee=200.00`, `valor_net=1800.00`, `taxa_percent=10.00`; uma auditoria `pagamento_creditado`; e que o `GET /payments/{id}` devolve `livemode: true` (se não devolver, o pagamento fica em revisão `livemode_falso`: ver abaixo). Repetir com a Referência.
7. Só depois alargar (esvaziar a lista de teste = todos).

## O que só um pagamento real confirma
O formato exato das respostas da Sellorapay foi assumido a partir de um resumo da documentação (campos `id`, `status`, `amount` inteiro em Kz, `reference`, `livemode`, `fee`, `net`, `fee_percent`, `expires_at`, entidade e referência Multicaixa em `reference_details`/campos equivalentes, lista em `data`, tipo do evento em `type`). O dinheiro nunca depende de campos assumidos: sem `livemode: true`, sem id, sem `amount` inteiro igual ou sem a nossa `reference`, o pagamento **não credita** e vai para revisão manual. Se o pagamento de teste de 2000 Kz for para revisão, ver `motivo_revisao` em `pagamentos_externos` e ajustar o leitor (`lib/sellorapay.ts`).
Também por confirmar: se a criação exige o campo `customer`; o nome dos campos da entidade/referência; o nome do evento `payment.pending`; e se o `GET /methods` usa `available`.

## Reverter / desligar
`pagamentos_fornecedor_ativo` → `"kursipay"` (ou apagar a linha): só bloqueia a **criação**; o webhook e o varredor continuam a processar o que já existe.
