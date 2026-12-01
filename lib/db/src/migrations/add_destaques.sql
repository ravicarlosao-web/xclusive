-- ─────────────────────────────────────────────────────────────────────────────
-- Migration (ADITIVA): «Destaques» do perfil público da criadora (coleções curadas de posts que já existem; sem ficheiros novos).
--
-- Cria 2 tabelas NOVAS e vazias: destaques (até 8 por criadora; título 1–24 caracteres; capa opcional; ordem 0–7; ativo) e destaque_itens (até 30 por destaque;
-- único (destaque, post) pela chave primária; ordem 0–29). Os limites de quantidade (8 e 30) aplicam-se na API; a BD garante tamanho do título e intervalos da ordem.
-- Apagar um post tira-o dos destaques (ON DELETE CASCADE); se era a capa, a capa fica nula (ON DELETE SET NULL). Apagar a criadora apaga os destaques (CASCADE).
-- NÃO altera nem apaga nenhuma tabela ou linha existente (nem posts, nem utilizadores). Idempotente.
-- Aplicar ANTES do deploy do código novo. Reversão: lib/db/src/migrations-reversao/reverter_destaques.sql.
-- ─────────────────────────────────────────────────────────────────────────────

-- Pré-verificação (ANTES): 0 e 0 = as tabelas ainda não existem.
SELECT count(*) FILTER (WHERE table_name = 'destaques') AS destaques_ja_existe,
       count(*) FILTER (WHERE table_name = 'destaque_itens') AS itens_ja_existe
FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('destaques', 'destaque_itens');

-- Instrução 1 (aplicar sozinha): os destaques.
CREATE TABLE IF NOT EXISTS destaques (
  id serial PRIMARY KEY,
  criadora_id integer NOT NULL CONSTRAINT destaques_criadora_id_users_id_fk REFERENCES users (id) ON DELETE CASCADE,
  titulo varchar(24) NOT NULL,
  capa_post_id integer CONSTRAINT destaques_capa_post_id_posts_id_fk REFERENCES posts (id) ON DELETE SET NULL,
  ordem integer NOT NULL DEFAULT 0,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamp NOT NULL DEFAULT now(),
  atualizado_em timestamp NOT NULL DEFAULT now(),
  CONSTRAINT destaques_titulo_chk CHECK (char_length(titulo) BETWEEN 1 AND 24 AND titulo = btrim(titulo)),
  CONSTRAINT destaques_ordem_chk CHECK (ordem BETWEEN 0 AND 7)
);

-- Instrução 2 (aplicar sozinha): os itens (um post só pode estar uma vez em cada destaque).
CREATE TABLE IF NOT EXISTS destaque_itens (
  destaque_id integer NOT NULL CONSTRAINT destaque_itens_destaque_id_destaques_id_fk REFERENCES destaques (id) ON DELETE CASCADE,
  post_id integer NOT NULL CONSTRAINT destaque_itens_post_id_posts_id_fk REFERENCES posts (id) ON DELETE CASCADE,
  ordem integer NOT NULL DEFAULT 0,
  criado_em timestamp NOT NULL DEFAULT now(),
  CONSTRAINT destaque_itens_pk PRIMARY KEY (destaque_id, post_id),
  CONSTRAINT destaque_itens_ordem_chk CHECK (ordem BETWEEN 0 AND 29)
);

-- Instrução 3 (aplicar sozinha): índices.
CREATE INDEX IF NOT EXISTS destaques_criadora_idx ON destaques (criadora_id, ordem);
CREATE INDEX IF NOT EXISTS destaque_itens_ordem_idx ON destaque_itens (destaque_id, ordem);
CREATE INDEX IF NOT EXISTS destaque_itens_post_idx ON destaque_itens (post_id);

-- Instrução 4 (aplicar sozinha): registo da migração (guarda de migrações do deploy).
INSERT INTO schema_migracoes (nome) VALUES ('add_destaques.sql') ON CONFLICT DO NOTHING;

-- Verificação (DEPOIS): as duas tabelas existem, vazias.
SELECT (SELECT count(*) FROM destaques) AS destaques, (SELECT count(*) FROM destaque_itens) AS itens;
SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name IN ('destaques', 'destaque_itens') ORDER BY table_name, ordinal_position;
