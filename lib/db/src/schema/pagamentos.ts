import { pgTable, serial, integer, varchar, bigint, numeric, timestamp, index, unique, check, foreignKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { topupRequestsTable } from "./admin";

/**
 * Pagamentos EXTERNOS de carregamento (Sellorapay e, no futuro, a kursiPay) atrás da abstração lib/pagamentos (migração add_pagamentos_externos.sql).
 * As tabelas da kursiPay atual (kursipay_pagamentos e kursipay_eventos) NÃO mudam: o fluxo da kursiPay continua a usá-las.
 *
 * pagamentos_externos: UM por carregamento (topup_requests). `id_externo` é o id do pagamento no fornecedor (NULL até o fornecedor responder; vários NULL são permitidos);
 *   a chave única (fornecedor, id_externo) é a garantia de que um pagamento do fornecedor só se liga a UM carregamento e, por isso, só credita UMA vez.
 *   Valores em CÊNTIMOS INTEIROS (valor bruto = o que o utilizador pagou e o que recebe de saldo; fee = taxa do fornecedor, absorvida pela xclusive; net = líquido).
 *   `estado` é o estado LOCAL (a_criar | pending | completed | failed | expired | revisao); `estado_fornecedor` o último estado NORMALIZADO que o fornecedor confirmou.
 * pagamento_eventos: eventos de webhook já processados; a chave única (fornecedor, evento_id) deduplica as repetições (grava-se na MESMA transação que o processamento).
 * FKs RESTRICT: um pagamento ou um utilizador com histórico não se apaga por cascata. Todos os nomes de CHECK, UNIQUE, FK e índices são explícitos e iguais aos da migração.
 */
export const pagamentosExternosTable = pgTable("pagamentos_externos", {
  id: serial("id").primaryKey(),
  fornecedor: varchar("fornecedor", { length: 20 }).notNull(),
  idExterno: varchar("id_externo", { length: 100 }),
  topupRequestId: integer("topup_request_id").notNull(),
  userId: integer("user_id").notNull(),
  metodo: varchar("metodo", { length: 24 }),
  estado: varchar("estado", { length: 24 }).notNull().default("a_criar"),
  estadoFornecedor: varchar("estado_fornecedor", { length: 24 }),
  valorCentimos: bigint("valor_centimos", { mode: "number" }).notNull(),
  moeda: varchar("moeda", { length: 3 }).notNull().default("AOA"),
  feeCentimos: bigint("fee_centimos", { mode: "number" }),
  netCentimos: bigint("net_centimos", { mode: "number" }),
  feePercent: numeric("fee_percent", { precision: 5, scale: 2 }),
  entidade: varchar("entidade", { length: 12 }),
  referencia: varchar("referencia", { length: 24 }),
  validaAte: timestamp("valida_ate"),
  telefoneMascarado: varchar("telefone_mascarado", { length: 24 }),
  motivoRevisao: varchar("motivo_revisao", { length: 40 }),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em").notNull().defaultNow(),
  pagoEm: timestamp("pago_em"),
}, (t) => [
  unique("pagamentos_externos_topup_unq").on(t.topupRequestId),
  unique("pagamentos_externos_fornecedor_id_externo_unq").on(t.fornecedor, t.idExterno),
  foreignKey({ name: "pagamentos_externos_topup_fk", columns: [t.topupRequestId], foreignColumns: [topupRequestsTable.id] }).onDelete("restrict"),
  foreignKey({ name: "pagamentos_externos_user_fk", columns: [t.userId], foreignColumns: [usersTable.id] }).onDelete("restrict"),
  check("pagamentos_externos_fornecedor_chk", sql`${t.fornecedor} IN ('kursipay', 'sellorapay')`),
  check("pagamentos_externos_metodo_chk", sql`${t.metodo} IS NULL OR ${t.metodo} IN ('multicaixa_express', 'reference')`),
  check("pagamentos_externos_estado_chk", sql`${t.estado} IN ('a_criar', 'pending', 'completed', 'failed', 'expired', 'revisao')`),
  check("pagamentos_externos_estado_fornecedor_chk", sql`${t.estadoFornecedor} IS NULL OR ${t.estadoFornecedor} IN ('pending', 'completed', 'failed', 'expired')`),
  check("pagamentos_externos_valor_chk", sql`${t.valorCentimos} > 0`),
  check("pagamentos_externos_fee_chk", sql`${t.feeCentimos} IS NULL OR ${t.feeCentimos} >= 0`),
  check("pagamentos_externos_net_chk", sql`${t.netCentimos} IS NULL OR ${t.netCentimos} >= 0`),
  check("pagamentos_externos_fee_percent_chk", sql`${t.feePercent} IS NULL OR (${t.feePercent} >= 0 AND ${t.feePercent} <= 100)`),
  check("pagamentos_externos_revisao_chk", sql`${t.estado} <> 'revisao' OR ${t.motivoRevisao} IS NOT NULL`),
  index("pagamentos_externos_user_idx").on(t.userId),
  index("pagamentos_externos_pendentes_idx").on(t.fornecedor, t.atualizadoEm).where(sql`${t.estado} IN ('a_criar', 'pending')`),
]);

export const pagamentoEventosTable = pgTable("pagamento_eventos", {
  id: serial("id").primaryKey(),
  fornecedor: varchar("fornecedor", { length: 20 }).notNull(),
  eventoId: varchar("evento_id", { length: 100 }).notNull(),
  tipo: varchar("tipo", { length: 40 }).notNull(),
  idExterno: varchar("id_externo", { length: 100 }),
  resultado: varchar("resultado", { length: 40 }).notNull(),
  recebidoEm: timestamp("recebido_em").notNull().defaultNow(),
}, (t) => [
  unique("pagamento_eventos_fornecedor_evento_unq").on(t.fornecedor, t.eventoId),
  check("pagamento_eventos_fornecedor_chk", sql`${t.fornecedor} IN ('kursipay', 'sellorapay')`),
]);

export type PagamentoExterno = typeof pagamentosExternosTable.$inferSelect;
