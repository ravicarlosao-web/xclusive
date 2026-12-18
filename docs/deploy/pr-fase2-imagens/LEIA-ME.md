# Fase 2 das imagens — reprocessar as imagens JÁ guardadas no Bunny

**Porquê:** antes do #234 as imagens ficavam guardadas **tal e qual** (com EXIF/GPS, 7 MB…). O #234 só trata as imagens novas. Este script aplica às antigas as **mesmas regras** (`artifacts/api-server/src/lib/processarImagem.ts`): orientação EXIF aplicada, **todos os metadados removidos**, máx. 1600 px (avatar 512 px), sem ampliar, WebP qualidade 80 (PNG com transparência mantém-na).

**O que NÃO se toca:** GIF e animados, vídeos, KYC (`kyc/`), cópias de prova (`provas/`) e imagens que já estão em `.webp` limpo. Se uma imagem não puder ser processada, regista-se e salta-se (**nunca se apaga**).

Script: `scripts/reprocessar-imagens-bunny.mjs` (sem migrações; só usa as variáveis que a API já usa: `DATABASE_URL`, `BUNNY_*`).

## Como correr (por esta ordem, no servidor, fora da API)
1. **Snapshot manual da base na Neon** (obrigatório; o script só aplica com `--confirmo-snapshot`).
2. Carregar as variáveis do `.env` da API e entrar na pasta do projeto. Exemplo:
   ```bash
   set -a; . /caminho/do/.env; set +a
   cd /caminho/do/xclusive
   ```
3. **Simulação** (não escreve nada; mostra quantas imagens, em que colunas, tamanho antes/depois estimado):
   ```bash
   pnpm --filter @workspace/scripts exec tsx reprocessar-imagens-bunny.mjs
   ```
   Corre também `01-leitura.sql` (blocos 1, 4 e 5) na Neon para ver o estado antes e confirmar que nenhuma coluna ficou de fora.
4. **Lote pequeno** (ex.: 20 imagens) a sério:
   ```bash
   pnpm --filter @workspace/scripts exec tsx reprocessar-imagens-bunny.mjs --aplicar --confirmo-snapshot --limite 20
   ```
5. **Verificar no site** (abrir publicações, avatares, capas, mensagens e uma publicação exclusiva): as imagens devem abrir normalmente. Conferir no CSV `reprocessar-imagens-mapa.csv` (antiga → nova) e no bloco 3 do `01-leitura.sql` (a chave antiga tem de dar 0).
6. **Aplicar o resto**, por partes se quiseres (`--limite N`, `--lote N`). Se for interrompido, é só voltar a correr o mesmo comando: **retoma** (o ficheiro `reprocessar-imagens-estado.jsonl` guarda o que já foi feito; não repete).
   ```bash
   pnpm --filter @workspace/scripts exec tsx reprocessar-imagens-bunny.mjs --aplicar --confirmo-snapshot --lote 50
   ```
7. Conferir com o `01-leitura.sql`: bloco 2 («por reprocessar») tem de ir a 0.
8. **Só depois, e passados alguns dias** de o site estar a funcionar bem: apagar os ficheiros antigos.
   Primeiro a simulação (mostra quantos seriam apagados e porque ficam bloqueados), depois a sério:
   ```bash
   pnpm --filter @workspace/scripts exec tsx reprocessar-imagens-bunny.mjs --apagar-antigos
   pnpm --filter @workspace/scripts exec tsx reprocessar-imagens-bunny.mjs --apagar-antigos --aplicar --confirmo-snapshot
   ```

## O que o script faz por cada imagem (fluxo seguro)
1. Descarrega (URL assinado se for `paid/`) → confirma pelos bytes que é uma imagem → processa.
2. Envia a versão nova (**chave nova**, `.webp`) para a mesma zona (pública ou privada `paid/`).
3. **Verifica** que a nova responde **200**, é WebP e tem os mesmos bytes. Se não, apaga a nova e **não toca na base**.
4. Atualiza **todas** as colunas que apontam para a chave antiga, **numa transação por imagem** (se falhar, a base fica como estava e a nova é apagada).
5. Regista no CSV `chave_antiga,chave_nova,zona,bytes_antes,bytes_depois,referencias,linhas_atualizadas,quando` e no ficheiro de estado.
Os ficheiros **antigos não se apagam** neste passo.

## `--apagar-antigos` (modo à parte; simulação por omissão)
Só apaga um ficheiro antigo se **todas** estas condições se verificarem: está no CSV e no estado como «feito» com a mesma chave nova; a chave é `users/…` ou `paid/…` (nunca `kyc/` nem `provas/`); a versão **nova responde 200**; a base **já aponta para a nova**; e **nenhuma coluna da base referencia a chave antiga** — incluindo as **provas guardadas** (`reports.alvo_snapshot`, `menor_cases.acessos_preservados`), que nunca são alteradas. Quando uma prova guardada ainda usa a imagem antiga, o ficheiro antigo fica (aparece como «bloqueado»).

## Colunas que guardam chaves/URLs de imagem (todas tratadas)
| Tabela.coluna | O que é | Tamanho máx. |
|---|---|---|
| `users.avatar_url` | avatar | 512 px |
| `users.capa_url` | capa do perfil | 1600 px |
| `post_media.url` | imagens (e vídeos, que se saltam) de publicações e carrosséis, públicas e `paid/` | 1600 px |
| `stories.media_url` | stories | 1600 px |
| `highlights.capa_url` | capa dos destaques | 1600 px |
| `messages.media_url` | imagens de mensagens | 1600 px |
| `notifications.post_thumbnail` | miniatura (cópia do URL da média) nas notificações | 1600 px |
| `boas_vindas_config.midia_url` | imagem da mensagem de boas-vindas | 1600 px |
| `boas_vindas_envios.midia_url` | cópia dessa imagem em cada envio | 1600 px |

Só leitura (nunca alteradas; **bloqueiam** o apagar): `reports.alvo_snapshot` (cópia da denúncia, com hash), `menor_cases.acessos_preservados`.
Fora do alcance de propósito: `kyc_submissions.*_key` (KYC), `provas/…` (cópias de prova de denúncias), comprovativos (base64 na base).
Ao arrancar, o script **avisa** se encontrar na base colunas de texto/JSON com nome de «imagem» que não estão nesta lista (bloco 4 do `01-leitura.sql` faz o mesmo; o bloco 5 pesquisa por valores).

## Notas
- O script **nunca** escreve nada sem `--aplicar --confirmo-snapshot`, e nunca imprime a ligação à base, chaves nem URLs assinados.
- Se uma imagem falhar sem motivo claro, corre com `REPROCESSAR_DEPURAR=1` à frente do comando: mostra a causa do erro de rede (nunca a ligação, chaves nem URLs assinados).
- Não há migrações. Corre fora do horário de pico: faz um pedido de cada vez ao Bunny.
- Para voltar atrás: o snapshot da Neon repõe a base; os ficheiros antigos continuam no Bunny até se correr `--apagar-antigos`.
