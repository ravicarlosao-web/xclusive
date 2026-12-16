-- PR 21 — Mensagens prioritárias. PASSO 3 de 4 (NADA FOI EXECUTADO: para REVER antes de aplicar).
-- Índices PARCIAIS (só indexam as mensagens prioritárias, por isso ficam minúsculos). CREATE INDEX CONCURRENTLY não bloqueia as escritas, mas NÃO pode correr dentro de
-- uma transação: corre cada instrução à parte (sem BEGIN/COMMIT). Se uma falhar a meio, deixa um índice INVÁLIDO: apaga-o (DROP INDEX ...) e repete.
CREATE INDEX CONCURRENTLY IF NOT EXISTS messages_prioritaria_conversa_idx ON messages (conversation_id, id) WHERE prioritaria;
CREATE INDEX CONCURRENTLY IF NOT EXISTS messages_prioritaria_autor_idx ON messages (autor_id, criado_em) WHERE prioritaria;
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS messages_compra_prioritaria_uq ON messages (compra_prioritaria_id) WHERE compra_prioritaria_id IS NOT NULL;
