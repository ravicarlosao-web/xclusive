-- PR 23 — Colab (colaboração em publicações). PASSO 1 de 4 (NADA FOI EXECUTADO: para REVER antes de aplicar).
-- Acrescenta os 8 tipos de notificação novos. ALTER TYPE ... ADD VALUE tem de correr SOZINHO, FORA de uma transação (sem BEGIN/COMMIT à volta), uma instrução de cada vez.
-- (O IF NOT EXISTS torna repetir o passo inofensivo.) O código novo só usa estes valores depois de este passo terminar.
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_convite';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_aceite';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_recusado';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_expirado';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_cancelado';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_terminado';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_venda';
ALTER TYPE notification_tipo ADD VALUE IF NOT EXISTS 'colab_moderacao';
