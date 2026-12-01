import { pgTable, serial, integer, boolean, timestamp, varchar, index, primaryKey, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { postsTable } from "./posts";

/**
 * «Destaques» do perfil público da criadora: coleções curadas por ela, feitas só de posts que JÁ existem (sem ficheiros novos). Limites (aplicados na API, ver
 * artifacts/api-server/src/lib/destaques.ts): 8 destaques por criadora, 30 itens por destaque, título de 1 a 24 caracteres. Apagar um post tira-o dos destaques (CASCADE);
 * se era a capa, a capa passa a nula (a API usa o primeiro item). O acesso a cada item é SEMPRE o do post original.
 */
export const destaquesTable = pgTable("destaques", {
  id: serial("id").primaryKey(),
  criadoraId: integer("criadora_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  titulo: varchar("titulo", { length: 24 }).notNull(),
  /** Post de capa (um dos itens; garantido pela API). Nulo = usa o primeiro item. */
  capaPostId: integer("capa_post_id").references(() => postsTable.id, { onDelete: "set null" }),
  ordem: integer("ordem").notNull().default(0),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em").notNull().defaultNow(),
}, (t) => [
  check("destaques_titulo_chk", sql`char_length(${t.titulo}) BETWEEN 1 AND 24 AND ${t.titulo} = btrim(${t.titulo})`),
  check("destaques_ordem_chk", sql`${t.ordem} BETWEEN 0 AND 7`),
  index("destaques_criadora_idx").on(t.criadoraId, t.ordem),
]);

export const destaqueItensTable = pgTable("destaque_itens", {
  destaqueId: integer("destaque_id").notNull().references(() => destaquesTable.id, { onDelete: "cascade" }),
  postId: integer("post_id").notNull().references(() => postsTable.id, { onDelete: "cascade" }),
  ordem: integer("ordem").notNull().default(0),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
}, (t) => [
  primaryKey({ name: "destaque_itens_pk", columns: [t.destaqueId, t.postId] }),
  check("destaque_itens_ordem_chk", sql`${t.ordem} BETWEEN 0 AND 29`),
  index("destaque_itens_ordem_idx").on(t.destaqueId, t.ordem),
  index("destaque_itens_post_idx").on(t.postId),
]);
