import { pgTable, serial, integer, text, boolean, timestamp, pgEnum } from "drizzle-orm/pg-core";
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
});

export type Notification = typeof notificationsTable.$inferSelect;
