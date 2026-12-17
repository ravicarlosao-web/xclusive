-- PR 23 — Colab. PASSO 2 de 4 (NADA FOI EXECUTADO: para REVER antes de aplicar).
-- Tudo ADITIVO: a aplicação ANTIGA continua a funcionar com isto (os valores por omissão deixam tudo como estava: todas as publicações ficam 'publicado',
-- nenhuma conta muda de comportamento, nenhuma compra é de colaboração).
--   users:      colab_aceita_convites (true por omissão: «Receber convites de colaboração»; só conta com o interruptor global ligado)
--   posts:      estado ('publicado' por omissão): 'retido' (à espera da parceira), 'rascunho' (devolvido à autora), 'encerrado' (colaboração terminada)
--   purchases:  colab_id (NULL nas vendas normais), colab_parceira (false) e colab_origem_id (NULL; na linha da parceira aponta para a linha da autora da mesma venda): as duas linhas de uma venda numa colaboração
--   colaboracoes: tabela nova (um convite/colaboração por linha) com os seus CHECK, FK e índices (a tabela nasce vazia: os índices criam-se já aqui, sem CONCURRENTLY)
-- ADD COLUMN com valor por omissão constante é só metadados no PostgreSQL 11+ (não reescreve as tabelas). Os CHECK/FK sobre tabelas existentes entram NOT VALID e validam-se no passo 4.
BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS colab_aceita_convites boolean NOT NULL DEFAULT true;

ALTER TABLE posts ADD COLUMN IF NOT EXISTS estado text NOT NULL DEFAULT 'publicado';
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'posts_estado_chk') THEN ALTER TABLE posts ADD CONSTRAINT posts_estado_chk CHECK (estado IN ('publicado', 'retido', 'rascunho', 'encerrado')) NOT VALID; END IF; END $$;

CREATE TABLE IF NOT EXISTS colaboracoes (
  id            serial PRIMARY KEY,
  post_id       integer REFERENCES posts(id) ON DELETE SET NULL,
  autora_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parceira_id   integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  percentagem   smallint NOT NULL DEFAULT 50,
  estado        text NOT NULL DEFAULT 'pendente',
  convidado_em  timestamp NOT NULL DEFAULT now(),
  expira_em     timestamp NOT NULL,
  respondido_em timestamp,
  aceite_em     timestamp,
  terminada_em  timestamp,
  terminada_por integer REFERENCES users(id) ON DELETE SET NULL,
  motivo_fim    text,
  CONSTRAINT colaboracoes_percentagem_chk CHECK (percentagem BETWEEN 10 AND 90 AND percentagem % 5 = 0),
  CONSTRAINT colaboracoes_estado_chk CHECK (estado IN ('pendente', 'ativa', 'recusada', 'expirada', 'cancelada', 'terminada')),
  CONSTRAINT colaboracoes_pares_chk CHECK (autora_id <> parceira_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS colaboracoes_post_viva_uq ON colaboracoes (post_id) WHERE estado IN ('pendente', 'ativa') AND post_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS colaboracoes_par_pendente_uq ON colaboracoes (autora_id, parceira_id) WHERE estado = 'pendente';
CREATE INDEX IF NOT EXISTS colaboracoes_parceira_estado_idx ON colaboracoes (parceira_id, estado);
CREATE INDEX IF NOT EXISTS colaboracoes_autora_estado_idx ON colaboracoes (autora_id, estado);

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS colab_id integer;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS colab_parceira boolean NOT NULL DEFAULT false;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS colab_origem_id integer;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchases_colab_id_fkey') THEN ALTER TABLE purchases ADD CONSTRAINT purchases_colab_id_fkey FOREIGN KEY (colab_id) REFERENCES colaboracoes(id) ON DELETE SET NULL NOT VALID; END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchases_colab_origem_id_fkey') THEN ALTER TABLE purchases ADD CONSTRAINT purchases_colab_origem_id_fkey FOREIGN KEY (colab_origem_id) REFERENCES purchases(id) ON DELETE SET NULL NOT VALID; END IF; END $$;

COMMIT;
