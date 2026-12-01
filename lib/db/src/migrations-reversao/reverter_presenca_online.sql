-- Reversão de add_presenca_online.sql: apaga as 2 colunas (perde-se só a presença e a preferência «mostrar online») e o registo da migração.
-- NÃO é executada pelo deploy. Só correr à mão, depois de reverter o código que as usa.
ALTER TABLE users DROP COLUMN IF EXISTS mostrar_online;
ALTER TABLE users DROP COLUMN IF EXISTS ultimo_acesso_em;
DELETE FROM schema_migracoes WHERE nome = 'add_presenca_online.sql';
