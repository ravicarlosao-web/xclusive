-- PR 23 — Colab. PASSO 4 de 4 (NADA FOI EXECUTADO: para REVER antes de aplicar). Valida o que entrou NOT VALID no passo 2 (depois do passo 2; é rápido e não bloqueia leituras).
ALTER TABLE posts VALIDATE CONSTRAINT posts_estado_chk;
ALTER TABLE purchases VALIDATE CONSTRAINT purchases_colab_id_fkey;
ALTER TABLE purchases VALIDATE CONSTRAINT purchases_colab_origem_id_fkey;
