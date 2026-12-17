import { pgTable, serial, integer, text, boolean, timestamp, numeric, pgEnum, index, uniqueIndex, varchar, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { colaboracoesTable } from "./colab";

export const subscriptionEstadoEnum = pgEnum("subscription_estado", ["ativa", "cancelada", "expirada"]);
export const purchaseTipoEnum = pgEnum("purchase_tipo", ["subscricao", "ppv", "gorjeta", "bilhete_live", "mensagem_prioritaria"]);

export const subscriptionPlansTable = pgTable("subscription_plans", {
  id: serial("id").primaryKey(),
  criadorId: integer("criador_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  nome: text("nome").notNull(),
  preco: numeric("preco", { precision: 10, scale: 2 }).notNull(),
  beneficios: text("beneficios"),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
});

export const subscriptionsTable = pgTable("subscriptions", {
  id: serial("id").primaryKey(),
  subscriitorId: integer("subscritor_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  criadorId: integer("criador_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  planoId: integer("plano_id").references(() => subscriptionPlansTable.id, { onDelete: "set null" }),
  estado: subscriptionEstadoEnum("estado").notNull().default("ativa"),
  inicioEm: timestamp("inicio_em").notNull().defaultNow(),
  /**
   * Fim do período pago. NULL = subscrição gratuita (sem data de fim).
   * Acesso: ver lib/exclusiveAccess.ts. Escrito na criação, na renovação manual e lido pelo job de expiração.
   */
  renovacaoEm: timestamp("renovacao_em"),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
}, (t) => [
  // No máximo uma subscrição "ativa" por par subscritor/criador (duplicados e cliques duplos).
  uniqueIndex("subscriptions_unica_ativa").on(t.subscriitorId, t.criadorId).where(sql`${t.estado} = 'ativa'`),
  // Consultas "A subscreve B" (inclui 'cancelada' dentro do prazo, que o índice parcial acima não cobre)
  index("subscriptions_subscritor_criador_idx").on(t.subscriitorId, t.criadorId),
  // PR 31: declarado SÓ para o `drizzle-kit push` (dev) não o apagar. Em produção cria-se à mão (docs/deploy/pr31-indices/01-indices.sql); esta linha não gera migração.
  index("subscriptions_criador_estado_idx").on(t.criadorId, t.estado),
]);

export const purchasesTable = pgTable("purchases", {
  id: serial("id").primaryKey(),
  compradorId: integer("comprador_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  vendedorId: integer("vendedor_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  tipo: purchaseTipoEnum("tipo").notNull(),
  valor: numeric("valor", { precision: 10, scale: 2 }).notNull(),
  /**
   * Valor retido pela plataforma (taxa de comissão aplicada no momento do pagamento).
   * valorCreditadoAoCriador = valor - comissao
   * Default 0 para retrocompatibilidade com registos anteriores a esta migração.
   */
  comissao: numeric("comissao", { precision: 10, scale: 2 }).notNull().default("0"),
  /**
   * Taxa de comissão (percentagem, 0-100) aplicada NESTA compra, gravada no momento do pagamento.
   * NULL = compra anterior ao registo da taxa (só se conhece o montante em `comissao`).
   */
  taxaComissao: numeric("taxa_comissao", { precision: 5, scale: 2 }),
  conteudoId: integer("conteudo_id"),
  descricao: text("descricao"),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
  /** Chave de idempotência (opcional) das gorjetas de posts e de lives: a mesma (comprador, chave) devolve a compra original. NULL nas restantes. */
  chaveIdempotencia: varchar("chave_idempotencia", { length: 64 }),
  /** SHA-256 do pedido que gravou a chave (tipo da gorjeta, alvo, valor, mensagem): a mesma chave com outro pedido é um conflito (409). */
  pedidoHash: varchar("pedido_hash", { length: 64 }),
  /** PR 23 (Colab): a colaboração a que esta venda pertence (as duas linhas da venda, a da autora e a da parceira). NULL nas vendas normais. */
  colabId: integer("colab_id").references(() => colaboracoesTable.id, { onDelete: "set null" }),
  /** PR 23: true na linha da PARCEIRA (a parte dela, mesmo comprador). Nunca aparece como compra do comprador (carteira e «Comprado» ignoram-na). */
  colabParceira: boolean("colab_parceira").notNull().default(false),
  /** PR 23: na linha da PARCEIRA, o id da linha da AUTORA da mesma venda (o comprador paga o total = a soma das duas; a carteira dele mostra um só débito). NULL nas restantes. */
  colabOrigemId: integer("colab_origem_id").references((): AnyPgColumn => purchasesTable.id, { onDelete: "set null" }),
}, (t) => [
  // Suporta GET /users/:username/gorjetas com ORDER BY criado_em DESC e LIMIT/OFFSET
  index("purchases_vendedor_tipo_criado_em_idx").on(t.vendedorId, t.tipo, t.criadoEm),
  // A chave é do comprador: a mesma chave em contas diferentes é permitida
  // PR 23: as vendas de uma colaboração (as duas linhas de cada venda)
  index("purchases_colab_idx").on(t.colabId).where(sql`${t.colabId} IS NOT NULL`),
  index("purchases_colab_origem_idx").on(t.colabOrigemId).where(sql`${t.colabOrigemId} IS NOT NULL`),
  uniqueIndex("purchases_comprador_chave_uq").on(t.compradorId, t.chaveIdempotencia).where(sql`${t.chaveIdempotencia} IS NOT NULL`),
  // PR 31: declarado SÓ para o `drizzle-kit push` (dev) não o apagar. Em produção cria-se à mão (docs/deploy/pr31-indices/01-indices.sql); esta linha não gera migração.
  index("purchases_comprador_criado_idx").on(t.compradorId, t.criadoEm),
]);


export type SubscriptionPlan = typeof subscriptionPlansTable.$inferSelect;
export type Subscription = typeof subscriptionsTable.$inferSelect;
export type Purchase = typeof purchasesTable.$inferSelect;
