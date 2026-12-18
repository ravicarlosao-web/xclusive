import { pgTable, serial, text, boolean, timestamp, pgEnum, varchar, numeric, check, integer, index, uniqueIndex, unique, jsonb } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const tipoContaEnum = pgEnum("tipo_conta", ["pessoal", "criador"]);
export const tipoSubscricaoEnum = pgEnum("tipo_subscricao", ["gratuita", "paga"]);

// Roles: 'user' | 'creator' | 'admin' | 'superadmin'
// Added via: ALTER TABLE users ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'user';

export const usersTable = pgTable("users", {
  id: serial("id").primaryKey(),
  // O @ é IMUTÁVEL e NUNCA se liberta (decisão de produto, PR 33): contas encerradas, banidas ou apagadas continuam a ocupar o @; não existe mudança de @ nem fluxo que apague esta linha.
  // Sempre em minúsculas (CHECK users_username_minusculas_chk). Nomes reservados: artifacts/api-server/src/lib/nomesReservados.ts. Ver docs/deploy/pr33-arroba/LEIA-ME.md.
  username: varchar("username", { length: 50 }).notNull().unique(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  nomeExibicao: varchar("nome_exibicao", { length: 100 }).notNull(),
  bio: text("bio"),
  avatarUrl: text("avatar_url"),
  capaUrl: text("capa_url"),
  link: text("link"),
  /** Redes sociais da criadora, só a forma canónica sem «https://»: {"instagram": "instagram.com/ana", "tiktok": "tiktok.com/@ana", …}. Ver artifacts/api-server/src/lib/redesSociais.ts. */
  redesSociais: jsonb("redes_sociais").notNull().default(sql`'{}'::jsonb`),
  tipoConta: tipoContaEnum("tipo_conta").notNull().default("pessoal"),
  verificado: boolean("verificado").notNull().default(false),
  privado: boolean("privado").notNull().default(false),
  /** Último pedido autenticado bem-sucedido (no máximo 1 escrita por minuto). Só serve para o ponto «online» (3 min); nunca sai da API. */
  ultimoAcessoEm: timestamp("ultimo_acesso_em"),
  /** A criadora aceita mostrar o ponto verde «online» no perfil (ligado por defeito). */
  mostrarOnline: boolean("mostrar_online").notNull().default(true),
  dataNascimento: text("data_nascimento"),
  ativo: boolean("ativo").notNull().default(true),
  role: varchar("role", { length: 20 }).notNull().default("user"),
  criadoEm: timestamp("criado_em").notNull().defaultNow(),
  /**
   * Saldo pré-carregado disponível para gorjetas e subscrições.
   * Nunca pode ser negativo — garantido por constraint na DB e verificação na aplicação.
   */
  saldo: numeric("saldo", { precision: 12, scale: 2 }).notNull().default("0"),
  /**
   * Ganhos acumulados do criador (créditos recebidos de gorjetas e subscrições).
   */
  ganhos: numeric("ganhos", { precision: 12, scale: 2 }).notNull().default("0"),
  /**
   * Taxa de comissão personalizada para este criador (percentagem, 0-100).
   * NULL = usa a taxa global definida em platform_settings.commission_rate.
   * Quando definida, sobrepõe a taxa global exclusivamente para este criador.
   */
  comissaoPersonalizada: numeric("comissao_personalizada", { precision: 5, scale: 2 }),
  /**
   * Tipo de subscrição da criadora para NOVAS subscrições: "gratuita" (sem cobrança nem fim)
   * ou "paga" (plano, 1 mês, renovação manual). Default "paga" = comportamento anterior.
   * Subscrições em curso não são afetadas por mudanças.
   */
  tipoSubscricao: tipoSubscricaoEnum("tipo_subscricao").notNull().default("paga"),
  /**
   * Preferência sobre conteúdo +18: 'ver' | 'filtrar'. NULL = ainda não escolheu (o servidor trata como 'filtrar').
   * A escolha e a respetiva data são gravadas na MESMA transação que a linha de user_mais18_choices.
   */
  preferenciaMais18: text("preferencia_mais18"),
  preferenciaMais18Em: timestamp("preferencia_mais18_em"),
  /**
   * Conta encerrada pelo próprio utilizador (ver routes/users.ts: POST /users/me/encerrar). Uma conta encerrada tem SEMPRE
   * ativo=false (CHECK abaixo): a BD recusa reativá-la sem reabrir (POST /admin/users/:id/reabrir limpa os dois campos).
   */
  encerradaEm: timestamp("encerrada_em"),
  /**
   * Conta banida de forma permanente (ver lib/banimento.ts). Tem SEMPRE ativo=false (CHECK abaixo); não se reabre nem se reativa.
   * Os identificadores (email, documento) ficam bloqueados em `identifier_blocks`, só como hash.
   */
  banidaEm: timestamp("banida_em"),
  /**
   * Quem pode escrever-me: 'todos' | 'seguidores_assinantes' | 'assinantes'. Só tem efeito em contas tipo_conta = 'criador'
   * (qualquer outra conta conta como 'todos'). Ver lib/permissaoMensagem.ts.
   */
  quemPodeEscrever: varchar("quem_pode_escrever", { length: 24 }).notNull().default("todos"),
  /** Última alteração da palavra-passe: qualquer token (acesso ou refresh) emitido nesse segundo ou antes deixa de valer. NULL = nunca alterada. */
  passwordAlteradaEm: timestamp("password_alterada_em"),
  /** Admin: a palavra-passe tem de ser trocada no próximo acesso (os endpoints de admin só aceitam a troca enquanto estiver ativa). */
  trocaPasswordObrigatoria: boolean("troca_password_obrigatoria").notNull().default(false),
  /** Quando o email da conta foi verificado (exigido para pedir para ser criador). NULL = não verificado; sem preenchimento retroativo. Mudar o email tem de a repor a NULL. */
  emailVerificadoEm: timestamp("email_verificado_em", { withTimezone: true }),
  /**
   * false = conta criada com o Google, que ainda não definiu palavra-passe (o hash guardado é aleatório e ninguém o conhece).
   * Passa a true quando a pessoa define uma palavra-passe (redefinir ou alterar). Contas anteriores: true.
   */
  passwordDefinida: boolean("password_definida").notNull().default(true),
  /**
   * PR 21 — Mensagens prioritárias (pay-to-read). Só tem efeito em criadoras verificadas e com o interruptor global
   * (platform_settings.mensagens_prioritarias_ativo) ligado. Preço em Kz (inteiro; limites = os das gorjetas). Ver lib/mensagemPrioritaria.ts.
   */
  mensagensPrioritariasAtivo: boolean("mensagens_prioritarias_ativo").notNull().default(false),
  precoMensagemPrioritaria: numeric("preco_mensagem_prioritaria", { precision: 10, scale: 2 }),
  /** PR 23 (Colab): a criadora aceita receber convites de colaboração (ligado por omissão). Só conta com platform_settings.colab_ativo ligado. */
  colabAceitaConvites: boolean("colab_aceita_convites").notNull().default(true),
}, (table) => [
  check("users_msg_prioritaria_preco_chk", sql`${table.precoMensagemPrioritaria} IS NULL OR ${table.precoMensagemPrioritaria} > 0`),
  check("users_msg_prioritaria_ativo_preco_chk", sql`${table.mensagensPrioritariasAtivo} = false OR ${table.precoMensagemPrioritaria} IS NOT NULL`),
  check("users_quem_pode_escrever_chk", sql`${table.quemPodeEscrever} IN ('todos', 'seguidores_assinantes', 'assinantes')`),
  // Email único sem distinguir maiúsculas de minúsculas (o registo guarda-o em minúsculas; isto protege contra corridas e contas antigas).
  uniqueIndex("users_email_lower_uq").on(sql`lower(${table.email})`),
  // Username sempre em minúsculas (o registo já o guarda assim). Migração separada: só se aplica com 0 violações.
  check("users_username_minusculas_chk", sql`${table.username} = lower(${table.username})`),
  check("users_banida_inativa_chk", sql`${table.banidaEm} IS NULL OR ${table.ativo} = false`),
  check("users_encerrada_inativa_chk", sql`${table.encerradaEm} IS NULL OR ${table.ativo} = false`),
  check("users_redes_sociais_obj_chk", sql`jsonb_typeof(${table.redesSociais}) = 'object'`),
  check("users_saldo_nao_negativo", sql`${table.saldo} >= 0`),
  check("users_ganhos_nao_negativo", sql`${table.ganhos} >= 0`),
  check("users_preferencia_mais18_check", sql`${table.preferenciaMais18} IN ('ver', 'filtrar')`),
]);

/**
 * Fila de encerramento de contas: uma linha por encerramento (a janela de arrependimento termina em `apagar_apos`; a
 * purga real é do PR de retenção). `ON DELETE RESTRICT`: a prova do encerramento conserva-se.
 */
export const accountClosuresTable = pgTable("account_closures", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  encerradaEm: timestamp("encerrada_em").notNull().defaultNow(),
  origem: varchar("origem", { length: 20 }).notNull().default("utilizador"),
  tipoConta: varchar("tipo_conta", { length: 20 }).notNull(),
  ip: varchar("ip", { length: 45 }),
  userAgent: varchar("user_agent", { length: 400 }),
  apagarApos: timestamp("apagar_apos").notNull(),
  /** pendente | reaberta | processada */
  estado: varchar("estado", { length: 20 }).notNull().default("pendente"),
  reabertaEm: timestamp("reaberta_em"),
  reabertaPor: integer("reaberta_por").references(() => usersTable.id, { onDelete: "set null" }),
  reabertaMotivo: text("reaberta_motivo"),
  processadaEm: timestamp("processada_em"),
}, (t) => [
  index("account_closures_fila_idx").on(t.estado, t.apagarApos),
]);

/**
 * Bloqueios de identificadores (banimento permanente; reutilizável pelo PR dos menores). Guarda SÓ HASHES (HMAC-SHA256 com
 * BAN_HASH_PEPPER), nunca o email nem o documento em claro. Único por (tipo, hash). `user_id` ON DELETE RESTRICT.
 */
export const identifierBlocksTable = pgTable("identifier_blocks", {
  id: serial("id").primaryKey(),
  /** email | documento */
  tipo: varchar("tipo", { length: 20 }).notNull(),
  hash: varchar("hash", { length: 64 }).notNull(),
  /** banimento | menor */
  origem: varchar("origem", { length: 20 }).notNull().default("banimento"),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  banidaPor: integer("banida_por").references(() => usersTable.id, { onDelete: "set null" }),
  motivo: text("motivo"),
  /** Caso de menor que originou o bloqueio (FK para menor_cases na BD; sem referência aqui para evitar import circular). */
  casoId: integer("caso_id"),
  criadaEm: timestamp("criada_em").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("identifier_blocks_tipo_hash_uq").on(t.tipo, t.hash),
  index("identifier_blocks_user_idx").on(t.userId),
  check("identifier_blocks_tipo_chk", sql`${t.tipo} IN ('email', 'documento')`),
  check("identifier_blocks_origem_chk", sql`${t.origem} IN ('banimento', 'menor')`),
]);

/**
 * Aceite dos documentos legais no registo (prova do que foi aceite, quando e de onde).
 * Escrita na MESMA transação da criação do utilizador. O IP nunca é registado em logs.
 * Uma linha por aceite (um novo aceite de versões futuras acrescenta outra linha).
 */
export const userLegalAcceptancesTable = pgTable("user_legal_acceptances", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  termosVersao: varchar("termos_versao", { length: 40 }).notNull(),
  privacidadeVersao: varchar("privacidade_versao", { length: 40 }).notNull(),
  /** Versões dos restantes documentos e aceite de cookies (NULL nas linhas anteriores ao aceite múltiplo). */
  conteudoVersao: text("conteudo_versao"),
  direitosAutorVersao: text("direitos_autor_versao"),
  reembolsosVersao: text("reembolsos_versao"),
  cookiesAceites: boolean("cookies_aceites"),
  aceiteEm: timestamp("aceite_em").notNull().defaultNow(),
  // Evidência do registo (ip, user_agent): dados pessoais — prazo de retenção a definir pelo advogado.
  ip: varchar("ip", { length: 45 }),
  /** User-Agent do pedido (cortado a 400 caracteres). */
  userAgent: varchar("user_agent", { length: 400 }),
  /** Declarou ter 18 anos ou mais (NULL nas linhas anteriores à declaração). */
  maioridadeConfirmada: boolean("maioridade_confirmada"),
  /** Origem do aceite: 'registo' (hoje); futuros re-aceites usam outro valor. */
  origem: varchar("origem", { length: 20 }).notNull().default("registo"),
}, (t) => [
  index("user_legal_acceptances_user_idx").on(t.userId),
]);

/**
 * Identidade Google ligada a uma conta (login com o Google). A identidade é o `sub` da Google, NUNCA o email: o email só serve para
 * mostrar/auditar (`email_google`, apagado em cascata com a conta). Uma conta tem no máximo uma identidade e um `sub` só liga a uma conta.
 */
export const userGoogleIdentitiesTable = pgTable("user_google_identities", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  googleSub: varchar("google_sub", { length: 255 }).notNull(),
  emailGoogle: varchar("email_google", { length: 255 }).notNull(),
  ligadoEm: timestamp("ligado_em", { withTimezone: true }).notNull().defaultNow(),
  ultimoLoginEm: timestamp("ultimo_login_em", { withTimezone: true }),
}, (t) => [
  unique("user_google_identities_user_uq").on(t.userId),
  unique("user_google_identities_sub_uq").on(t.googleSub),
]);

/**
 * Histórico (append-only) das escolhas sobre conteúdo +18: valor, versão do texto do cartão mostrado,
 * data e IP. Escrita na MESMA transação do UPDATE de users.preferencia_mais18. O IP nunca é registado em logs.
 */
export const userMais18ChoicesTable = pgTable("user_mais18_choices", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  valor: text("valor").notNull(),
  textoVersao: varchar("texto_versao", { length: 40 }).notNull(),
  escolhidaEm: timestamp("escolhida_em").notNull().defaultNow(),
  ip: varchar("ip", { length: 45 }),
}, (t) => [
  check("user_mais18_choices_valor_check", sql`${t.valor} IN ('ver', 'filtrar')`),
  index("user_mais18_choices_user_idx").on(t.userId, t.escolhidaEm),
]);

export const insertUserSchema = createInsertSchema(usersTable).omit({ id: true, criadoEm: true });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
