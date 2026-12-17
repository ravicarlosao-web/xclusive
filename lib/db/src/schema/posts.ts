import { pgTable, serial, integer, text, boolean, timestamp, pgEnum, numeric, unique, check, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

export const postTipoEnum = pgEnum("post_tipo", ["imagem", "video", "carrossel", "texto"]);
export const mediaTipoEnum = pgEnum("media_tipo", ["imagem", "video"]);

export const postsTable = pgTable("posts", {
  id: serial("id").primaryKey(),
  autorId: integer("autor_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  legenda: text("legenda"),
  localizacao: text("localizacao"),
  tipo: postTipoEnum("tipo").notNull().default("imagem"),
  exclusivo: boolean("exclusivo").notNull().default(false),
  /** Conteúdo +18 marcado pela criadora (PR 3). Só quem escolheu "ver" o vê; a autora vê sempre o seu. */
  mais18: boolean("mais18").notNull().default(false),
  precoDesbloqueio: numeric("preco_desbloqueio", { precision: 10, scale: 2 }),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
  /** Retirada de conteúdo (takedown): esconde sem apagar; os ficheiros ficam retidos. */
  retiradoEm: timestamp("retirado_em"),
  retiradoMotivo: text("retirado_motivo"),
  retiradoPor: integer("retirado_por").references(() => usersTable.id, { onDelete: "set null" }),
  /**
   * PR 23 (Colab): 'publicado' (por omissão: tudo o que já existe), 'retido' (à espera de a parceira aceitar), 'rascunho' (devolvido à autora: recusa, expiração ou cancelamento)
   * ou 'encerrado' (colaboração terminada). Só 'publicado' é público: ver postVisivel() em lib/takedown.ts.
   */
  estado: text("estado").notNull().default("publicado"),
}, (t) => [
  check("posts_estado_chk", sql`${t.estado} IN ('publicado', 'retido', 'rascunho', 'encerrado')`),
  // PR 31: declarado SÓ para o `drizzle-kit push` (dev) não o apagar. Em produção cria-se à mão (docs/deploy/pr31-indices/01-indices.sql); esta linha não gera migração.
  index("posts_autor_publicado_idx").on(t.autorId).where(sql`${t.estado} = 'publicado'`),
]);

export const postMediaTable = pgTable("post_media", {
  id: serial("id").primaryKey(),
  postId: integer("post_id").notNull().references(() => postsTable.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  tipo: mediaTipoEnum("tipo").notNull().default("imagem"),
  ordem: integer("ordem").notNull().default(0),
}, (t) => [
  // PR 31: declarado SÓ para o `drizzle-kit push` (dev) não o apagar. Em produção cria-se à mão (docs/deploy/pr31-indices/01-indices.sql); esta linha não gera migração.
  index("post_media_post_ordem_idx").on(t.postId, t.ordem),
]);

export const likesTable = pgTable("likes", {
  id: serial("id").primaryKey(),
  utilizadorId: integer("utilizador_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  alvoTipo: text("alvo_tipo").notNull(), // post, comentario
  alvoId: integer("alvo_id").notNull(),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
}, (t) => [
  unique("likes_unique").on(t.utilizadorId, t.alvoTipo, t.alvoId),
  // PR 31: declarado SÓ para o `drizzle-kit push` (dev) não o apagar. Em produção cria-se à mão (docs/deploy/pr31-indices/01-indices.sql); esta linha não gera migração.
  index("likes_alvo_idx").on(t.alvoTipo, t.alvoId),
  index("likes_tipo_criado_idx").on(t.alvoTipo, t.criadoEm),
]);

export const savedPostsTable = pgTable("saved_posts", {
  id: serial("id").primaryKey(),
  utilizadorId: integer("utilizador_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  postId: integer("post_id").notNull().references(() => postsTable.id, { onDelete: "cascade" }),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
}, (t) => [unique("saved_posts_unique").on(t.utilizadorId, t.postId)]);

export const commentsTable = pgTable("comments", {
  id: serial("id").primaryKey(),
  postId: integer("post_id").notNull().references(() => postsTable.id, { onDelete: "cascade" }),
  autorId: integer("autor_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  comentarioPaiId: integer("comentario_pai_id"),
  texto: text("texto").notNull(),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
  /** Retirada de conteúdo (takedown): esconde sem apagar; os ficheiros ficam retidos. */
  retiradoEm: timestamp("retirado_em"),
  retiradoMotivo: text("retirado_motivo"),
  retiradoPor: integer("retirado_por").references(() => usersTable.id, { onDelete: "set null" }),
}, (t) => [
  // PR 31: declarado SÓ para o `drizzle-kit push` (dev) não o apagar. Em produção cria-se à mão (docs/deploy/pr31-indices/01-indices.sql); esta linha não gera migração.
  index("comments_post_criado_idx").on(t.postId, t.criadoEm),
  index("comments_criado_idx").on(t.criadoEm).where(sql`${t.retiradoEm} IS NULL`),
]);

export const hashtagsTable = pgTable("hashtags", {
  id: serial("id").primaryKey(),
  nome: text("nome").notNull().unique(),
  totalPosts: integer("total_posts").notNull().default(0),
});

export const postHashtagsTable = pgTable("post_hashtags", {
  postId: integer("post_id").notNull().references(() => postsTable.id, { onDelete: "cascade" }),
  hashtagId: integer("hashtag_id").notNull().references(() => hashtagsTable.id, { onDelete: "cascade" }),
});

export type Post = typeof postsTable.$inferSelect;
export type PostMedia = typeof postMediaTable.$inferSelect;
export type Like = typeof likesTable.$inferSelect;
export type Comment = typeof commentsTable.$inferSelect;
export type Hashtag = typeof hashtagsTable.$inferSelect;
