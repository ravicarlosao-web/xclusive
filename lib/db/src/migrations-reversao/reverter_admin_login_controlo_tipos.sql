-- ─────────────────────────────────────────────────────────────────────────────
-- REVERSÃO de alargar_admin_login_controlo_tipos.sql: volta o CHECK de admin_login_controlo.tipo a só 'conta' e 'ip'.
-- ATENÇÃO: com o CHECK antigo os limites de login/registo/recuperação (lgc, lgi, rgi, rge, rci) deixam de gravar (o código cai para o limitador em memória, com erro no registo).
-- Apaga só os contadores desses 5 tipos (dados efémeros, janelas de 15 min a 1 h); as linhas do admin ('conta', 'ip') ficam intactas.
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES): linhas por tipo (só informação).
SELECT tipo, count(*) AS linhas FROM admin_login_controlo GROUP BY tipo ORDER BY tipo;

-- Instrução 1 (aplicar sozinha): sem isto o ADD CONSTRAINT falha com linhas fora do conjunto antigo.
DELETE FROM admin_login_controlo WHERE tipo NOT IN ('conta', 'ip');

-- Instrução 2 (aplicar sozinha):
ALTER TABLE admin_login_controlo DROP CONSTRAINT IF EXISTS admin_login_controlo_tipo_chk, ADD CONSTRAINT admin_login_controlo_tipo_chk CHECK (tipo IN ('conta', 'ip'));

-- Instrução 3 (aplicar sozinha): retira o registo da migração.
DELETE FROM schema_migracoes WHERE nome = 'alargar_admin_login_controlo_tipos.sql';

-- Verificação (DEPOIS): o CHECK volta a ter 2 tipos (1 linha).
SELECT conname, pg_get_constraintdef(oid) AS definicao FROM pg_constraint WHERE conname = 'admin_login_controlo_tipo_chk';
