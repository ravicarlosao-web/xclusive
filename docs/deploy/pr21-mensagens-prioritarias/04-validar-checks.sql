-- PR 21 — Mensagens prioritárias. PASSO 4 de 4 (NADA FOI EXECUTADO: para REVER antes de aplicar).
-- Valida os CHECK criados NOT VALID no passo 2 (só leitura longa, não bloqueia as escritas). Todas as linhas existentes cumprem-nos (valores por omissão).
ALTER TABLE users VALIDATE CONSTRAINT users_msg_prioritaria_preco_chk;
ALTER TABLE users VALIDATE CONSTRAINT users_msg_prioritaria_ativo_preco_chk;
ALTER TABLE messages VALIDATE CONSTRAINT messages_prioritaria_chk;
