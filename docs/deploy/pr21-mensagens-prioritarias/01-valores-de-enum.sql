-- PR 21 — Mensagens prioritárias. PASSO 1 de 4 (NADA FOI EXECUTADO: este ficheiro é para REVER antes de aplicar).
-- Acrescenta o tipo de transação e o tipo de notificação. ALTER TYPE ... ADD VALUE tem de correr SOZINHO, FORA de uma transação (sem BEGIN/COMMIT à volta),
-- e o valor novo só pode ser usado depois de este passo terminar (por isso é um ficheiro à parte). Aditivo: nenhum dado existente muda.
-- IF NOT EXISTS: repetir o ficheiro não faz mal.
ALTER TYPE purchase_tipo ADD VALUE IF NOT EXISTS 'mensagem_prioritaria';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'mensagem_prioritaria';
