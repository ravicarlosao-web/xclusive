-- PR 23 — Colab. PASSO 3 de 4 (NADA FOI EXECUTADO: para REVER antes de aplicar).
-- Índices PARCIAIS em purchases (só indexa as vendas de colaboração, por isso fica minúsculo). CREATE INDEX CONCURRENTLY não bloqueia as escritas, mas NÃO pode correr dentro de
-- uma transação: corre cada instrução à parte (sem BEGIN/COMMIT). Se falhar a meio, deixa um índice INVÁLIDO: apaga-o (DROP INDEX ...) e repete.
CREATE INDEX CONCURRENTLY IF NOT EXISTS purchases_colab_idx ON purchases (colab_id) WHERE colab_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS purchases_colab_origem_idx ON purchases (colab_origem_id) WHERE colab_origem_id IS NOT NULL;
