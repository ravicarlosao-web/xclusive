import { pgTable, serial, integer, text, boolean, timestamp, pgEnum, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

export const notificationTipoEnum = pgEnum("notification_tipo", [
  "novo_seguidor",
  "like_post",
  "like_reel",
  "comentario",
  "mencao",
  "nova_subscricao",
  "pagamento_recebido",
  "sistema",
  "gorjeta_recebida",
  "mensagem_prioritaria",
  "colab_convite",
  "colab_aceite",
  "colab_recusado",
  "colab_expirado",
  "colab_cancelado",
  "colab_terminado",
  "colab_venda",
  "colab_moderacao",
]);

export const notificationsTable = pgTable("notifications", {
  id: serial("id").primaryKey(),
  destinatarioId: integer("destinatario_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  tipo: notificationTipoEnum("tipo").notNull(),
  atorId: integer("ator_id").references(() => usersTable.id, { onDelete: "set null" }),
  alvoId: integer("alvo_id"),
  postThumbnail: text("post_thumbnail"),
  mensagem: text("mensagem"),
  lida: boolean("lida").notNull().default(false),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
}, (t) => [
  // PR 31: declarados SÓ para o `drizzle-kit push` (dev) não os apagar. Em produção criam-se à mão (docs/deploy/pr31-indices/01-indices.sql); estas linhas não geram migração.
  index("notifications_destinatario_criado_idx").on(t.destinatarioId, t.criadoEm),
  index("notifications_destinatario_nao_lidas_idx").on(t.destinatarioId).where(sql`${t.lida} = false`),
]);

export type Notification = typeof notificationsTable.$inferSelect;
