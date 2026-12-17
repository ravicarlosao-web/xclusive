import { pgTable, serial, integer, timestamp, pgEnum, unique, index } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const followStateEnum = pgEnum("follow_state", ["aceite", "pendente"]);

export const followsTable = pgTable("follows", {
  id: serial("id").primaryKey(),
  seguidorId: integer("seguidor_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  seguidoId: integer("seguido_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  estado: followStateEnum("estado").notNull().default("aceite"),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
}, (t) => [
  unique("follows_unique").on(t.seguidorId, t.seguidoId),
  // PR 31: declarado SÓ para o `drizzle-kit push` (dev) não o apagar. Em produção cria-se à mão (docs/deploy/pr31-indices/01-indices.sql); esta linha não gera migração.
  index("follows_seguido_idx").on(t.seguidoId, t.seguidorId),
]);

export type Follow = typeof followsTable.$inferSelect;
