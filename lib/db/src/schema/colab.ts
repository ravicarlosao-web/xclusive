import { pgTable, serial, integer, text, timestamp, smallint, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { postsTable } from "./posts";

/**
 * PR 23 — Colab: uma criadora (autora) convida outra (parceira) a dividir uma publicação. Uma linha por convite/colaboração.
 * Estados: 'pendente' (a publicação está RETIDA), 'ativa' (aceite: a publicação é pública nos dois perfis), e os finais 'recusada', 'expirada', 'cancelada'
 * (a publicação volta à autora como rascunho) e 'terminada' (a publicação sai dos dois perfis). A percentagem da parceira (10 a 90, passos de 5) fixa-se na aceitação e
 * não muda depois (ver o gatilho no SQL de migração e lib/colab.ts). O dinheiro vive em `purchases` (colab_id, colab_parceira), não aqui.
 */
export const colaboracoesTable = pgTable("colaboracoes", {
  id: serial("id").primaryKey(),
  postId: integer("post_id").references(() => postsTable.id, { onDelete: "set null" }),
  autoraId: integer("autora_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  parceiraId: integer("parceira_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  percentagem: smallint("percentagem").notNull().default(50),
  estado: text("estado").notNull().default("pendente"),
  convidadoEm: timestamp("convidado_em").notNull().defaultNow(),
  expiraEm: timestamp("expira_em").notNull(),
  respondidoEm: timestamp("respondido_em"),
  aceiteEm: timestamp("aceite_em"),
  terminadaEm: timestamp("terminada_em"),
  /** Quem terminou/cancelou/removeu: o id da autora ou da parceira; NULL quando foi a moderação, a expiração ou a eliminação do post. */
  terminadaPor: integer("terminada_por").references(() => usersTable.id, { onDelete: "set null" }),
  /** 'autora' | 'parceira' | 'moderacao' | 'post_apagado' (motivo de fim) — informativo. */
  motivoFim: text("motivo_fim"),
}, (t) => [
  check("colaboracoes_percentagem_chk", sql`${t.percentagem} BETWEEN 10 AND 90 AND ${t.percentagem} % 5 = 0`),
  check("colaboracoes_estado_chk", sql`${t.estado} IN ('pendente', 'ativa', 'recusada', 'expirada', 'cancelada', 'terminada')`),
  check("colaboracoes_pares_chk", sql`${t.autoraId} <> ${t.parceiraId}`),
  uniqueIndex("colaboracoes_post_viva_uq").on(t.postId).where(sql`${t.estado} IN ('pendente', 'ativa') AND ${t.postId} IS NOT NULL`),
  uniqueIndex("colaboracoes_par_pendente_uq").on(t.autoraId, t.parceiraId).where(sql`${t.estado} = 'pendente'`),
  index("colaboracoes_parceira_estado_idx").on(t.parceiraId, t.estado),
  index("colaboracoes_autora_estado_idx").on(t.autoraId, t.estado),
]);

export type Colaboracao = typeof colaboracoesTable.$inferSelect;
