# Limites de pedidos do registo, login e recuperação de palavra-passe

Código: `artifacts/api-server/src/lib/limitesAuth.ts` (+ tetos em `app.ts`). Os contadores usam a tabela `admin_login_controlo`, com tipos próprios (`lgc`, `lgi`, `rgi`, `rge`, `rci`; os do admin são `conta` e `ip`). **Exige a migração `alargar_admin_login_controlo_tipos.sql`** (alarga o CHECK `admin_login_controlo_tipo_chk` aos 7 tipos; idempotente; reversão em `migrations-reversao/reverter_admin_login_controlo_tipos.sql`): sem ela a BD recusa os 5 tipos novos (erro 23514). Sobrevivem a `pm2 restart` e valem para todas as instâncias.

## Valores
| Rota | O que conta | Limite | Bloqueio |
|---|---|---|---|
| `POST /api/auth/login` | só tentativas FALHADAS (login certo não gasta quota e apaga as falhas da conta) | **8 por conta** / 15 min · **150 por IP** / 15 min | 15 min (429 + `Retry-After`) |
| `POST /api/auth/register` | só pedidos VÁLIDOS que chegam à tentativa (validação 400 não conta; email já registado conta) | **100 por IP** / hora · **5 por email** / hora | até ao fim da janela |
| `POST /api/auth/esqueci-password` | todos os pedidos do IP | **60 por IP** / hora (+ os 3/hora por email que já existiam, na BD) | até ao fim da janela |
| `POST /api/auth/google` (entrar com o Google) | todos os pedidos do IP (Express, em memória) | **100 por IP** / 15 min (PR 30: eram 10; redes móveis partilham o IP) | até ao fim da janela |
| `POST /api/auth/google/nonce` (um por tentativa de «entrar») | todos os pedidos do IP | **100 por IP** / 15 min (PR 30: eram 30; tem de acompanhar o «entrar») | até ao fim da janela |
| `POST /api/auth/google/completar` (criar conta com o Google) | todos os pedidos do IP | **60 por IP** / hora (PR 30: eram 5) | até ao fim da janela |
| `POST /api/auth/google/ligar` e `DELETE /api/auth/google` | todos os pedidos do IP (com sessão) | **10 por IP** / 15 min (inalterado) | até ao fim da janela |
| `POST /api/auth/verificar-email/pedir` | (inalterado) 10 por IP e 5 por conta / 15 min no Express; 3 por endereço / hora e 60 s entre pedidos na BD | | |
| tetos de inundação (memória, por IP, contam tudo) | login 600 / 15 min · registo 200 / hora · recuperação 100 / 15 min | | |

A chave da conta é o SHA-256 do email (ou username) normalizado, igual para contas que existem e que não existem (a resposta, o bloqueio e o tempo são iguais). O IP é o `req.ip` (IPv6 ao prefixo /56).
429 em português: «Demasiadas tentativas. Tenta novamente daqui a N minutos.», com `Retry-After` (segundos) e `esperarSegundos`.

## IP real atrás do Nginx (TEM de se confirmar na VPS)
A API usa `trust proxy = 1`: o IP do cliente é o ÚLTIMO endereço do `X-Forwarded-For` acrescentado pelo Nginx. No `location /api/` do site tem de existir:
```nginx
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;      # ou, mais forte:  $remote_addr;
```
- Com essa linha (testado com um Nginx real, suite `limites-auth-ip`) um cliente **não** contorna o limite mudando o cabeçalho.
- **Sem ela**, o Nginx deixa passar o cabeçalho do cliente: contorna-se o limite por IP **e**, sem cabeçalho, todos os clientes aparecem como `127.0.0.1` (um só limite partilhado por toda a gente). A API avisa uma vez nos registos (`pm2 logs xclusive-api | grep ip_cliente_local`).
- Se houver uma CDN/proxy à frente do Nginx, o IP visto é o dela: ver o passo 5 de `nginx-limites-admin.md`.
- A porta da API nunca deve estar acessível de fora (senão o cabeçalho falsifica-se).
Verificação rápida (sem credenciais): `for i in $(seq 1 155); do curl -s -o /dev/null -w "%{http_code}\n" -X POST -H 'Content-Type: application/json' -H "X-Forwarded-For: 203.0.113.$i" -d '{"email":"x@y.z","password":"errada12345"}' https://xclusive.ao/api/auth/login; done | sort | uniq -c` → com o Nginx certo, 150 × `401` e 5 × `429` (o cabeçalho falso não ajuda). Depois espera 15 min ou liberta o IP (abaixo).

## Nginx
Neste repositório o Nginx só limita `/api/admin/*` (`nginx-limites-admin.exemplo.conf`: 20 pedidos/s com burst 40; login do painel 10/min com burst 5). Não há limite do Nginx para `/api/auth/*`; os do Express são os acima. Nada a alterar. Opcional (NÃO aplicado), um teto de inundação mais cedo: `limit_req_zone $binary_remote_addr zone=xcl_auth:10m rate=10r/s;` e `limit_req zone=xcl_auth burst=40 nodelay;` num `location ~ ^/api/auth/(login|register|esqueci-password)$` (com os mesmos `proxy_pass`/`proxy_set_header`).

## Suporte: ver e libertar bloqueios (só com cuidado, na BD de produção)
```sql
-- quem está bloqueado agora (só contagens por tipo; as chaves são hashes/IPs)
select tipo, count(*) from admin_login_controlo where tipo in ('lgc','lgi','rgi','rge','rci') and bloqueado_ate > now() group by tipo;
-- libertar UMA conta que se bloqueou a si própria (SUBSTITUIR o email):
delete from admin_login_controlo where tipo = 'lgc' and chave = encode(sha256(convert_to(lower(trim('pessoa@exemplo.com')), 'UTF8')), 'hex');
```
Nota: um atacante que falhe 8 vezes o email de outra pessoa bloqueia essa conta durante 15 min (compromisso do limite por conta; a mitigação a seguir seria um desafio/captcha).

## Se a BD recusar os contadores (sem falha silenciosa)
- Cada falha de leitura/escrita regista um **ERRO** (`Limites de autenticação: a escrita ou leitura dos contadores na BD FALHOU…`, com `codigo` do Postgres, `operacao` e `suprimidos`; no máximo 1 por operação e por 10 s; nunca email, IP nem SQL) e o pedido é limitado por um contador **em memória** com os mesmos valores (por processo: perde-se num `pm2 restart`).
- No arranque, a API grava e apaga uma linha de ensaio por tipo numa transação revertida. Se falhar, escreve `LIMITES DE AUTENTICAÇÃO COM FALHA` (log em nível error e no stderr) e arranca na mesma. Ver: `pm2 logs <api> | grep -E "LIMITES DE AUTENTICA|Limites de autentica"`.
- Verificação SQL (só leitura): `select pg_get_constraintdef(oid) from pg_constraint where conname = 'admin_login_controlo_tipo_chk';` deve listar `conta, ip, lgc, lgi, rgi, rge, rci`.
