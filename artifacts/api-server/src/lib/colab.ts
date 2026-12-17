import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { db, platformSettingsTable, usersTable, postsTable, purchasesTable, notificationsTable, auditLogTable, colaboracoesTable } from "@workspace/db";
import type { Colaboracao } from "@workspace/db";
import { urlMedia } from "./storage";
import { ROLES_ADMIN } from "./contasPublicas";
import { bloqueadoEntre } from "./permissaoMensagem";
import { logger } from "./logger";
import { erroSeguro } from "./erroSeguro";

/**
 * PR 23 — Colab (colaboração em publicações). Uma criadora VERIFICADA (autora) cria uma publicação e convida outra criadora verificada (parceira) a dividi-la. A publicação fica RETIDA
 * (posts.estado = 'retido': ninguém a vê, só a autora e, em pré-visualização, a parceira convidada) até a parceira aceitar. Aceite: passa a 'publicado' (aparece nos dois perfis, UMA vez
 * nos feeds) e a receita das VENDAS DE DESBLOQUEIO e das GORJETAS dessa publicação divide-se (as subscrições não se dividem).
 *
 * O DINHEIRO NÃO É DUPLICADO AQUI: as rotas de desbloqueio e de gorjeta continuam a bloquear, a calcular a comissão (a da autora, a de sempre), a debitar o comprador e a validar a
 * idempotência; só o passo «creditar a criadora e registar a compra» passa por `registarVendaColab`, que parte o LÍQUIDO em cêntimos e grava duas linhas em `purchases`
 * (a da autora e a da parceira, mesmo comprador, mesmo tipo) na MESMA transação. Assim saldo e ganhos continuam a bater com as linhas (scripts/financeiro-formula.mjs não muda).
 *
 * Interruptor global: platform_settings.colab_ativo = {"value": true}. Ausente ou diferente de true = DESLIGADO (as rotas novas respondem 403). Uma colaboração JÁ aceite continua a
 * dividir o dinheiro e a mostrar-se mesmo com o interruptor desligado depois (o compromisso com a parceira não desaparece); o varredor dos convites também continua.
 */
export const CHAVE_INTERRUPTOR = "colab_ativo";

export const COLAB = {
  PCT_MIN: 10, PCT_MAX: 90, PCT_PASSO: 5, PCT_OMISSAO: 50,
  VALIDADE_DIAS: 7,
  MAX_PENDENTES_POR_AUTORA: 10,
} as const;

export const ACAO_AUDITORIA = {
  convite: "colab_convite", aceite: "colab_aceite", recusa: "colab_recusa", cancelamento: "colab_cancelamento", expirou: "colab_expirou",
  terminada: "colab_terminada", venda: "colab_venda",
} as const;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Q = Tx | typeof db;

/** Erro de regra de negócio com código estável (o front mostra a mensagem; os testes comparam o código). */
export class ColabErro extends Error {
  constructor(message: string, public readonly httpStatus: number, public readonly codigo?: string, public readonly extra?: Record<string, unknown>) {
    super(message);
    this.name = "ColabErro";
  }
}

export const ERRO_DESLIGADA = () => new ColabErro("As colaborações não estão disponíveis.", 403, "funcionalidade_desligada");

/** O interruptor global está ligado? Lê-se a cada pedido (ligar/desligar tem efeito imediato, em todos os processos). */
export async function colabAtivo(q: Q = db): Promise<boolean> {
  const [r] = await q.select({ value: platformSettingsTable.value }).from(platformSettingsTable).where(eq(platformSettingsTable.key, CHAVE_INTERRUPTOR)).limit(1);
  const v = r?.value;
  return v !== null && typeof v === "object" && !Array.isArray(v) && (v as { value?: unknown }).value === true;
}

/** Percentagem da parceira: inteiro de 10 a 90 em passos de 5. */
export function percentagemValida(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= COLAB.PCT_MIN && v <= COLAB.PCT_MAX && v % COLAB.PCT_PASSO === 0;
}
export const MSG_PERCENTAGEM = `A percentagem da parceira tem de ser um múltiplo de ${COLAB.PCT_PASSO} entre ${COLAB.PCT_MIN} e ${COLAB.PCT_MAX}.`;

// ── Divisão do dinheiro (funções puras, em cêntimos inteiros) ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface DivisaoVenda {
  /** Linha da autora e linha da parceira: valor bruto e comissão (cêntimos) de cada uma; líquido = valor − comissão. */
  autora: { valorCent: number; comissaoCent: number; liquidoCent: number };
  parceira: { valorCent: number; comissaoCent: number; liquidoCent: number };
}

/**
 * Divide uma venda. `valorCent` = o que o comprador pagou; `comissaoCent` = a comissão da plataforma sobre o total (a de sempre, calculada pela rota). A percentagem aplica-se
 * ao LÍQUIDO (valor − comissão): a parceira recebe floor(líquido × pct / 100) e o RESTO do arredondamento fica com a autora. A comissão reparte-se na mesma proporção
 * (floor para a parceira, resto para a autora), só para cada linha ficar coerente (valor − comissão = o que cada uma recebe). A soma das duas linhas é sempre igual ao pago.
 */
export function dividirVenda(valorCent: number, comissaoCent: number, pct: number): DivisaoVenda {
  if (!Number.isInteger(valorCent) || !Number.isInteger(comissaoCent) || valorCent < 0 || comissaoCent < 0 || comissaoCent > valorCent) throw new Error("dividirVenda: valores inválidos");
  if (!percentagemValida(pct)) throw new Error("dividirVenda: percentagem inválida");
  const liquido = valorCent - comissaoCent;
  const liquidoParceira = Math.floor((liquido * pct) / 100);
  const comissaoParceira = Math.floor((comissaoCent * pct) / 100);
  const valorParceira = liquidoParceira + comissaoParceira;
  return {
    parceira: { valorCent: valorParceira, comissaoCent: comissaoParceira, liquidoCent: liquidoParceira },
    autora: { valorCent: valorCent - valorParceira, comissaoCent: comissaoCent - comissaoParceira, liquidoCent: liquido - liquidoParceira },
  };
}

const dec = (cent: number): string => (cent / 100).toFixed(2);

// ── Leituras ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A colaboração ATIVA de uma publicação (ou null). Sem bloqueio: serve para decidir se a rota tem de dividir; a rota volta a validar sob bloqueio (ver `bloquearColabAtiva`). */
export async function colabAtivaDoPost(q: Q, postId: number): Promise<Colaboracao | null> {
  const [c] = await q.select().from(colaboracoesTable).where(and(eq(colaboracoesTable.postId, postId), eq(colaboracoesTable.estado, "ativa"))).limit(1);
  return c ?? null;
}

/**
 * Dentro da transação da venda (já com as linhas dos utilizadores bloqueadas): bloqueia a linha da colaboração em modo partilhado e confirma que continua ATIVA.
 * Terminar uma colaboração bloqueia a mesma linha em modo exclusivo, por isso cada venda fica inteiramente antes ou inteiramente depois do fim (nunca a meio).
 * Devolve null se já não está ativa (a rota responde como a um post que não existe: nada é cobrado).
 */
export async function bloquearColabAtiva(tx: Tx, colabId: number): Promise<Colaboracao | null> {
  const [c] = await tx.select().from(colaboracoesTable).where(eq(colaboracoesTable.id, colabId)).for("share");
  return c && c.estado === "ativa" ? c : null;
}

/**
 * Dentro da transação da venda (já com as linhas dos utilizadores bloqueadas): a publicação continua 'publicado'? Terminar uma colaboração muda a colaboração E a publicação na mesma
 * transação, que também bloqueia as linhas das duas criadoras: uma venda que leu a publicação visível ANTES do fim e a colaboração DEPOIS (por isso «normal») apanha aqui o estado novo e
 * é recusada, em vez de vender a 100% a uma colaboração já terminada. Nas publicações normais é sempre 'publicado' (nada muda).
 */
export async function postAindaPublicado(tx: Tx, postId: number): Promise<boolean> {
  const [p] = await tx.select({ estado: postsTable.estado }).from(postsTable).where(eq(postsTable.id, postId)).limit(1);
  return !!p && p.estado === "publicado";
}

/** A parceira (ativa) da publicação é este utilizador? Usado para o acesso ao conteúdo pago e para impedir que dê gorjeta a si própria. */
export async function eParceiraAtiva(q: Q, userId: number | undefined, postId: number): Promise<boolean> {
  if (!userId) return false;
  const [c] = await q.select({ id: colaboracoesTable.id }).from(colaboracoesTable)
    .where(and(eq(colaboracoesTable.postId, postId), eq(colaboracoesTable.parceiraId, userId), eq(colaboracoesTable.estado, "ativa"))).limit(1);
  return !!c;
}

/** Condição SQL: publicações onde `userId` é a PARCEIRA de uma colaboração ativa (para os perfis e os feeds). */
export const postsComoParceiraSql = (userId: number | SQL): SQL =>
  sql`${postsTable.id} IN (SELECT c.post_id FROM colaboracoes c WHERE c.estado = 'ativa' AND c.post_id IS NOT NULL AND c.parceira_id = ${userId})`;

/** Condição SQL do PERFIL de uma criadora: as suas publicações E as que partilha como parceira (uma publicação nunca aparece duas vezes: é uma linha só). */
export const postsDoPerfilSql = (userId: number): SQL => sql`(${postsTable.autorId} = ${userId} OR ${postsComoParceiraSql(userId)})`;

type UtilizadorLinha = typeof usersTable.$inferSelect;
export const resumoCriadora = (u: UtilizadorLinha) => ({
  id: u.id, username: u.username, nomeExibicao: u.nomeExibicao, avatarUrl: urlMedia(u.avatarUrl), verificado: u.verificado, tipoConta: u.tipoConta,
  estaASeguir: false, segueVoce: false, totalSeguidores: 0,
});

/**
 * A informação da colaboração para as respostas de posts (uma consulta para a página inteira): `colaboracao` só existe nas publicações com colaboração ATIVA.
 * Todos veem as duas criadoras; a percentagem só as duas a veem.
 */
export async function lerColaboracoesDePosts(postIds: number[], viewerId: number | undefined): Promise<Map<number, Record<string, unknown>>> {
  const out = new Map<number, Record<string, unknown>>();
  if (postIds.length === 0) return out;
  const cs = await db.select().from(colaboracoesTable).where(and(inArray(colaboracoesTable.postId, postIds), eq(colaboracoesTable.estado, "ativa")));
  if (cs.length === 0) return out;
  const us = await db.select().from(usersTable).where(inArray(usersTable.id, [...new Set(cs.flatMap((c) => [c.autoraId, c.parceiraId]))]));
  const por = new Map(us.map((u) => [u.id, u]));
  for (const c of cs) {
    const a = por.get(c.autoraId), p = por.get(c.parceiraId);
    if (c.postId === null || !a || !p) continue;
    out.set(c.postId, {
      id: c.id, estado: c.estado, autora: resumoCriadora(a), parceira: resumoCriadora(p),
      ...(viewerId === c.autoraId || viewerId === c.parceiraId ? { percentagemParceira: c.percentagem } : {}),
    });
  }
  return out;
}

// ── Elegibilidade e regras do convite ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Elegibilidade { ok: boolean; erro?: ColabErro; parceira?: UtilizadorLinha }

/** A parceira pode receber o convite? (criadora VERIFICADA e ativa, não administração, sem bloqueio com a autora, com os convites ligados). Mensagem genérica para o que não deve ser revelado. */
export async function verificarParceira(q: Q, autoraId: number, parceiraUsername: string): Promise<Elegibilidade> {
  const indisponivel = new ColabErro("Não é possível convidar esta criadora.", 404, "parceira_indisponivel");
  const [p] = await q.select().from(usersTable).where(eq(usersTable.username, parceiraUsername.trim().toLowerCase())).limit(1);
  if (!p) return { ok: false, erro: indisponivel };
  if (p.id === autoraId) return { ok: false, erro: new ColabErro("Não podes convidar a tua própria conta.", 400, "propria_conta") };
  if (p.tipoConta !== "criador" || !p.verificado || !p.ativo || (ROLES_ADMIN as readonly string[]).includes(p.role)) return { ok: false, erro: indisponivel };
  if (await bloqueadoEntre(autoraId, p.id, q)) return { ok: false, erro: indisponivel };
  if (!p.colabAceitaConvites) return { ok: false, erro: new ColabErro("Esta criadora não está a receber convites de colaboração.", 409, "convites_desligados") };
  return { ok: true, parceira: p };
}

/** Só publicações gratuitas ou de desbloqueio pago (nunca «só para subscritores», nunca enquetes). */
export function erroDeTipoDeAcesso(p: { exclusivo?: boolean; precoDesbloqueio?: number; enquete?: boolean }): ColabErro | null {
  if (p.enquete) return new ColabErro("Uma enquete não pode ser feita em colaboração.", 400, "tipo_acesso_invalido");
  if (p.exclusivo) {
    if (!p.precoDesbloqueio || p.precoDesbloqueio <= 0) return new ColabErro("Em colaboração, a publicação é gratuita ou de desbloqueio pago (define um preço). Não pode ser só para subscritores.", 400, "tipo_acesso_invalido");
  } else if (p.precoDesbloqueio) {
    return new ColabErro("Uma publicação gratuita não tem preço de desbloqueio.", 400, "tipo_acesso_invalido");
  }
  return null;
}

/** Primeira instrução da transação que cria um convite: serializa os pedidos da mesma autora (limites e duplo clique) sem deadlock. */
export async function bloquearAutora(tx: Tx, autoraId: number): Promise<void> {
  await tx.execute(sql`SELECT id FROM users WHERE id = ${autoraId} FOR UPDATE`);
}

/**
 * Cria o convite DENTRO da transação do chamador (que já inseriu a publicação com estado 'retido'): bloqueia a linha da autora (serializa os limites e os duplos cliques),
 * confirma os limites (máx. 10 pendentes por autora, 1 pendente por par), grava a colaboração (expira em 7 dias, hora da base de dados) e notifica a parceira.
 */
export async function criarConvite(tx: Tx, o: { postId: number; autoraId: number; parceiraId: number; percentagem: number }): Promise<Colaboracao> {
  if (!percentagemValida(o.percentagem)) throw new ColabErro(MSG_PERCENTAGEM, 400, "percentagem_invalida");
  // A linha da autora já tem de estar bloqueada (`bloquearAutora`, ANTES de inserir a publicação: o INSERT toma FOR KEY SHARE na linha da autora e pedir depois FOR UPDATE
  // com dois pedidos em simultâneo é um deadlock).
  // Convites pendentes mas já vencidos (o varredor ainda não passou) fecham-se aqui: não podem contar para os limites nem bloquear o par (índice único do par pendente).
  await expirarVencidosDaAutora(tx, o.autoraId);
  const [{ n }] = (await tx.execute(sql`SELECT count(*)::int AS n FROM colaboracoes WHERE autora_id = ${o.autoraId} AND estado = 'pendente'`)).rows as { n: number }[];
  if (n >= COLAB.MAX_PENDENTES_POR_AUTORA) throw new ColabErro(`Tens ${COLAB.MAX_PENDENTES_POR_AUTORA} convites pendentes. Espera que respondam ou cancela algum.`, 409, "limite_convites");
  const [par] = (await tx.execute(sql`SELECT 1 AS x FROM colaboracoes WHERE autora_id = ${o.autoraId} AND parceira_id = ${o.parceiraId} AND estado = 'pendente' LIMIT 1`)).rows;
  if (par) throw new ColabErro("Já tens um convite pendente para esta criadora.", 409, "convite_pendente_par");
  const [c] = await tx.insert(colaboracoesTable).values({
    postId: o.postId, autoraId: o.autoraId, parceiraId: o.parceiraId, percentagem: o.percentagem,
    expiraEm: sql`now() + (${COLAB.VALIDADE_DIAS} * interval '1 day')` as unknown as Date,
  }).returning();
  await tx.insert(notificationsTable).values({
    destinatarioId: o.parceiraId, tipo: "colab_convite", atorId: o.autoraId, alvoId: c.id,
    mensagem: `convidou-te para uma colaboração (ficas com ${o.percentagem}%). Vê a publicação antes de aceitar.`,
  });
  await tx.insert(auditLogTable).values({ adminId: o.autoraId, action: ACAO_AUDITORIA.convite, targetType: "colab", targetId: c.id, details: { post: o.postId, parceira: o.parceiraId, percentagem: o.percentagem } });
  return c;
}

async function expirarVencidosDaAutora(tx: Tx, autoraId: number): Promise<void> {
  const ids = (await tx.execute(sql`SELECT id FROM colaboracoes WHERE autora_id = ${autoraId} AND estado = 'pendente' AND expira_em <= now() ORDER BY id`)).rows as { id: number }[];
  for (const { id } of ids) await expirarSeVencido(tx, id);
}

// ── Transições (todas com a linha da colaboração bloqueada FOR UPDATE: duplo clique, 2 processos e corridas aceitar/cancelar/expirar ficam serializados) ──────────────────────────
type Linha = Colaboracao;
const lerBloqueada = async (tx: Tx, id: number): Promise<(Linha & { vencida: boolean }) | null> => {
  const r = (await tx.execute(sql`SELECT c.*, (c.expira_em <= now()) AS vencida FROM colaboracoes c WHERE c.id = ${id} FOR UPDATE`)).rows[0] as Record<string, unknown> | undefined;
  if (!r) return null;
  const [c] = await tx.select().from(colaboracoesTable).where(eq(colaboracoesTable.id, id));
  return { ...c, vencida: r["vencida"] === true };
};

/** Devolve a publicação à autora como rascunho (recusa, expiração, cancelamento). */
async function devolverRascunho(tx: Tx, postId: number | null): Promise<void> {
  if (postId === null) return;
  await tx.update(postsTable).set({ estado: "rascunho" }).where(and(eq(postsTable.id, postId), eq(postsTable.estado, "retido")));
}

const notificar = (tx: Tx, destinatarioId: number, atorId: number | null, tipo: typeof notificationsTable.$inferInsert["tipo"], colabId: number, mensagem: string) =>
  tx.insert(notificationsTable).values({ destinatarioId, tipo, atorId, alvoId: colabId, mensagem });

/** Marca como expirado (se ainda pendente e vencido) já com a linha bloqueada pelo chamador. Idempotente: só a primeira vez notifica. */
async function aplicarExpiracao(tx: Tx, c: Linha): Promise<boolean> {
  const r = await tx.update(colaboracoesTable).set({ estado: "expirada", respondidoEm: sql`now()` as unknown as Date, motivoFim: "expirou" })
    .where(and(eq(colaboracoesTable.id, c.id), eq(colaboracoesTable.estado, "pendente"))).returning({ id: colaboracoesTable.id });
  if (r.length === 0) return false;
  await devolverRascunho(tx, c.postId);
  await notificar(tx, c.autoraId, c.parceiraId, "colab_expirado", c.id, "O convite de colaboração expirou sem resposta. A publicação voltou para os teus rascunhos.");
  await notificar(tx, c.parceiraId, c.autoraId, "colab_expirado", c.id, "O convite de colaboração expirou.");
  await tx.insert(auditLogTable).values({ adminId: c.autoraId, action: ACAO_AUDITORIA.expirou, targetType: "colab", targetId: c.id, details: { post: c.postId } });
  return true;
}

/** Expira o convite se estiver pendente e vencido (bloqueia a linha). Usado pelo varredor, pelas leituras e pelas ações. */
export async function expirarSeVencido(tx: Tx, id: number): Promise<boolean> {
  const c = await lerBloqueada(tx, id);
  if (!c || c.estado !== "pendente" || !c.vencida) return false;
  return aplicarExpiracao(tx, c);
}

export type ResultadoTransicao = { ok: true; colab: Colaboracao; repetida: boolean } | { ok: false; erro: ColabErro };

/** ACEITAR (só a parceira convidada). Atómico; repetir o pedido (duplo clique) devolve a colaboração já aceite sem repetir nada. */
export async function aceitarConvite(tx: Tx, colabId: number, userId: number): Promise<ResultadoTransicao> {
  const c = await lerBloqueada(tx, colabId);
  if (!c || c.parceiraId !== userId) return { ok: false, erro: new ColabErro("Convite não encontrado.", 404, "convite_nao_encontrado") };
  if (c.estado === "ativa") return { ok: true, colab: c, repetida: true };
  if (c.estado === "pendente" && c.vencida) { await aplicarExpiracao(tx, c); return { ok: false, erro: new ColabErro("Este convite expirou.", 410, "convite_expirado") }; }
  if (c.estado === "expirada") return { ok: false, erro: new ColabErro("Este convite expirou.", 410, "convite_expirado") };
  if (c.estado !== "pendente") return { ok: false, erro: new ColabErro("Este convite já não está disponível.", 409, "convite_indisponivel") };
  // Revalida as duas contas (pode ter mudado desde o convite). Mensagem única para não revelar bloqueios.
  const contas = await tx.select().from(usersTable).where(inArray(usersTable.id, [c.autoraId, c.parceiraId]));
  const [autora, parceira] = [contas.find((u) => u.id === c.autoraId), contas.find((u) => u.id === c.parceiraId)];
  const ok = (u?: UtilizadorLinha) => !!u && u.tipoConta === "criador" && u.verificado && u.ativo;
  if (!ok(autora) || !ok(parceira) || (await bloqueadoEntre(c.autoraId, c.parceiraId, tx))) return { ok: false, erro: new ColabErro("Não é possível aceitar este convite.", 409, "convite_indisponivel") };
  if (c.postId === null) return { ok: false, erro: new ColabErro("Convite não encontrado.", 404, "convite_nao_encontrado") };
  const [post] = await tx.select({ estado: postsTable.estado, retiradoEm: postsTable.retiradoEm }).from(postsTable).where(eq(postsTable.id, c.postId)).for("update");
  if (!post || post.estado !== "retido" || post.retiradoEm) return { ok: false, erro: new ColabErro("Este convite já não está disponível.", 409, "convite_indisponivel") };
  // A percentagem FICA FIXA aqui (nenhuma rota a altera depois). A data da publicação passa a ser a da aceitação (é quando fica pública).
  const [novo] = await tx.update(colaboracoesTable).set({ estado: "ativa", aceiteEm: sql`now()` as unknown as Date, respondidoEm: sql`now()` as unknown as Date })
    .where(and(eq(colaboracoesTable.id, c.id), eq(colaboracoesTable.estado, "pendente"))).returning();
  await tx.update(postsTable).set({ estado: "publicado", criadoEm: sql`now()` as unknown as Date }).where(eq(postsTable.id, c.postId));
  await notificar(tx, c.autoraId, c.parceiraId, "colab_aceite", c.id, "aceitou o teu convite. A publicação já está nos dois perfis.");
  await tx.insert(auditLogTable).values({ adminId: userId, action: ACAO_AUDITORIA.aceite, targetType: "colab", targetId: c.id, details: { post: c.postId, autora: c.autoraId, parceira: c.parceiraId, percentagem: c.percentagem } });
  return { ok: true, colab: novo, repetida: false };
}

/** RECUSAR (só a parceira convidada): a publicação volta à autora como rascunho. */
export async function recusarConvite(tx: Tx, colabId: number, userId: number): Promise<ResultadoTransicao> {
  const c = await lerBloqueada(tx, colabId);
  if (!c || c.parceiraId !== userId) return { ok: false, erro: new ColabErro("Convite não encontrado.", 404, "convite_nao_encontrado") };
  if (c.estado === "recusada") return { ok: true, colab: c, repetida: true };
  if (c.estado === "pendente" && c.vencida) { await aplicarExpiracao(tx, c); return { ok: false, erro: new ColabErro("Este convite expirou.", 410, "convite_expirado") }; }
  if (c.estado !== "pendente") return { ok: false, erro: new ColabErro("Este convite já não está disponível.", 409, c.estado === "expirada" ? "convite_expirado" : "convite_indisponivel") };
  const [novo] = await tx.update(colaboracoesTable).set({ estado: "recusada", respondidoEm: sql`now()` as unknown as Date, terminadaPor: userId, motivoFim: "parceira" })
    .where(and(eq(colaboracoesTable.id, c.id), eq(colaboracoesTable.estado, "pendente"))).returning();
  await devolverRascunho(tx, c.postId);
  await notificar(tx, c.autoraId, userId, "colab_recusado", c.id, "recusou o teu convite de colaboração. A publicação voltou para os teus rascunhos.");
  await tx.insert(auditLogTable).values({ adminId: userId, action: ACAO_AUDITORIA.recusa, targetType: "colab", targetId: c.id, details: { post: c.postId } });
  return { ok: true, colab: novo, repetida: false };
}

/** CANCELAR (só a autora, antes da aceitação): a publicação volta a ser rascunho. */
export async function cancelarConvite(tx: Tx, colabId: number, userId: number): Promise<ResultadoTransicao> {
  const c = await lerBloqueada(tx, colabId);
  if (!c || c.autoraId !== userId) return { ok: false, erro: new ColabErro("Convite não encontrado.", 404, "convite_nao_encontrado") };
  if (c.estado === "cancelada") return { ok: true, colab: c, repetida: true };
  if (c.estado === "pendente" && c.vencida) { await aplicarExpiracao(tx, c); return { ok: false, erro: new ColabErro("Este convite já expirou.", 410, "convite_expirado") }; }
  if (c.estado !== "pendente") return { ok: false, erro: new ColabErro("Este convite já não está pendente.", 409, c.estado === "ativa" ? "ja_aceite" : "convite_indisponivel") };
  const [novo] = await tx.update(colaboracoesTable).set({ estado: "cancelada", respondidoEm: sql`now()` as unknown as Date, terminadaPor: userId, motivoFim: "autora" })
    .where(and(eq(colaboracoesTable.id, c.id), eq(colaboracoesTable.estado, "pendente"))).returning();
  await devolverRascunho(tx, c.postId);
  await notificar(tx, c.parceiraId, userId, "colab_cancelado", c.id, "cancelou o convite de colaboração.");
  await tx.insert(auditLogTable).values({ adminId: userId, action: ACAO_AUDITORIA.cancelamento, targetType: "colab", targetId: c.id, details: { post: c.postId } });
  return { ok: true, colab: novo, repetida: false };
}

/**
 * TERMINAR a colaboração (qualquer das duas): a publicação sai dos DOIS perfis e deixa de vender e de receber gorjetas (estado 'encerrado'); o que já foi recebido fica.
 * `motivo` 'moderacao' / 'post_apagado' é usado pelo sistema (sem utilizador a agir).
 */
export async function terminarColaboracao(tx: Tx, colabId: number, userId: number | null, motivo: "autora" | "parceira" | "moderacao" | "post_apagado" = "autora"): Promise<ResultadoTransicao> {
  // ORDEM DE BLOQUEIOS (a mesma das vendas): primeiro as linhas das duas criadoras (por id), depois a colaboração. Uma venda tem as linhas dos utilizadores bloqueadas e pede a colaboração
  // em modo partilhado; se terminar bloqueasse a colaboração primeiro, as notificações/auditoria (FK para users) esperariam pela venda e a venda pela colaboração: deadlock.
  const par = (await tx.execute(sql`SELECT autora_id, parceira_id FROM colaboracoes WHERE id = ${colabId}`)).rows[0] as { autora_id: number; parceira_id: number } | undefined;
  if (par) await tx.execute(sql`SELECT id FROM users WHERE id IN (${par.autora_id}, ${par.parceira_id}) ORDER BY id FOR UPDATE`);
  const c = await lerBloqueada(tx, colabId);
  if (!c || (userId !== null && c.autoraId !== userId && c.parceiraId !== userId)) return { ok: false, erro: new ColabErro("Colaboração não encontrada.", 404, "colab_nao_encontrada") };
  if (c.estado === "terminada") return { ok: true, colab: c, repetida: true };
  if (c.estado !== "ativa") return { ok: false, erro: new ColabErro("Esta colaboração não está ativa.", 409, "colab_nao_ativa") };
  const quem = userId === null ? motivo : userId === c.autoraId ? "autora" : "parceira";
  const [novo] = await tx.update(colaboracoesTable).set({ estado: "terminada", terminadaEm: sql`now()` as unknown as Date, terminadaPor: userId, motivoFim: quem })
    .where(and(eq(colaboracoesTable.id, c.id), eq(colaboracoesTable.estado, "ativa"))).returning();
  if (c.postId !== null) await tx.update(postsTable).set({ estado: "encerrado" }).where(and(eq(postsTable.id, c.postId), eq(postsTable.estado, "publicado")));
  const outra = userId === null ? null : userId === c.autoraId ? c.parceiraId : c.autoraId;
  const texto = userId === null ? "A colaboração terminou e a publicação saiu dos dois perfis." : "terminou a colaboração. A publicação saiu dos dois perfis; o que já recebeste fica contigo.";
  if (outra !== null) await notificar(tx, outra, userId, "colab_terminado", c.id, texto);
  else { await notificar(tx, c.autoraId, null, "colab_terminado", c.id, texto); await notificar(tx, c.parceiraId, null, "colab_terminado", c.id, texto); }
  await tx.insert(auditLogTable).values({ adminId: userId ?? c.autoraId, action: ACAO_AUDITORIA.terminada, targetType: "colab", targetId: c.id, details: { post: c.postId, motivo: quem } });
  return { ok: true, colab: novo, repetida: false };
}

/** Chamado na transação que ELIMINA uma publicação (autora ou administração): fecha a colaboração viva (pendente → cancelada; ativa → terminada) antes de o post desaparecer. */
export async function aoEliminarPost(tx: Tx, postId: number, quemApagou: number): Promise<void> {
  const vivas = (await tx.execute(sql`SELECT id, estado FROM colaboracoes WHERE post_id = ${postId} AND estado IN ('pendente', 'ativa') ORDER BY id`)).rows as { id: number; estado: string }[];
  for (const v of vivas) {
    if (v.estado === "ativa") await terminarColaboracao(tx, v.id, null, "post_apagado");
    else {
      const c = await lerBloqueada(tx, v.id);
      if (!c || c.estado !== "pendente") continue;
      await tx.update(colaboracoesTable).set({ estado: "cancelada", respondidoEm: sql`now()` as unknown as Date, terminadaPor: quemApagou, motivoFim: "post_apagado" }).where(eq(colaboracoesTable.id, c.id));
      await notificar(tx, c.parceiraId, quemApagou, "colab_cancelado", c.id, "O convite de colaboração foi cancelado porque a publicação foi eliminada.");
    }
  }
}

/** A moderação retirou ou repôs uma publicação EM COLABORAÇÃO ativa: as DUAS criadoras são avisadas (uma vez cada; sem ator: é a plataforma). */
export const TEXTO_MODERACAO = { retirada: "A publicação em colaboração foi retirada pela moderação.", reposta: "A publicação em colaboração foi reposta." } as const;
export async function avisarModeracao(tx: Tx, postId: number, acao: keyof typeof TEXTO_MODERACAO): Promise<void> {
  const c = await colabAtivaDoPost(tx, postId);
  if (!c) return;
  await tx.insert(notificationsTable).values([c.autoraId, c.parceiraId].map((destinatarioId) => ({ destinatarioId, tipo: "colab_moderacao" as const, atorId: null, alvoId: c.id, mensagem: TEXTO_MODERACAO[acao] })));
}

// ── Dinheiro: o passo «creditar e registar» de uma venda numa colaboração ATIVA ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface VendaColab {
  colab: Colaboracao;
  compradorId: number;
  tipo: "ppv" | "gorjeta";
  postId: number;
  /** O que o comprador pagou (o mesmo número que a rota debitou). */
  valor: number;
  /** A comissão da plataforma sobre o TOTAL, já calculada pela rota (comissaoParaCobranca): texto com 2 casas. */
  comissao: string;
  taxaComissao: number;
  descricao: string;
  /** Só na linha da autora (a chave do comprador é única em `purchases`). */
  chave?: string;
  pedidoHash?: string | null;
}

/**
 * Credita os ganhos da autora e da parceira e grava as duas linhas em `purchases`, na transação da venda (o chamador já bloqueou os utilizadores e a colaboração).
 * Devolve a linha da AUTORA (a que as rotas devolvem e onde fica a chave de idempotência, para o resto do código continuar igual). Nada aqui lê nem altera o saldo do comprador.
 */
export async function registarVendaColab(tx: Tx, v: VendaColab) {
  const valorCent = Math.round(v.valor * 100), comissaoCent = Math.round(Number(v.comissao) * 100);
  const d = dividirVenda(valorCent, comissaoCent, v.colab.percentagem);
  await tx.update(usersTable).set({ ganhos: sql`${usersTable.ganhos} + ${dec(d.autora.liquidoCent)}::numeric` }).where(eq(usersTable.id, v.colab.autoraId));
  await tx.update(usersTable).set({ ganhos: sql`${usersTable.ganhos} + ${dec(d.parceira.liquidoCent)}::numeric` }).where(eq(usersTable.id, v.colab.parceiraId));
  const base = { compradorId: v.compradorId, tipo: v.tipo, taxaComissao: String(v.taxaComissao), conteudoId: v.postId, colabId: v.colab.id } as const;
  const [linhaAutora] = await tx.insert(purchasesTable).values({
    ...base, vendedorId: v.colab.autoraId, valor: dec(d.autora.valorCent), comissao: dec(d.autora.comissaoCent), descricao: v.descricao,
    ...(v.chave ? { chaveIdempotencia: v.chave, pedidoHash: v.pedidoHash ?? null } : {}),
  }).returning();
  const [linhaParceira] = await tx.insert(purchasesTable).values({
    ...base, vendedorId: v.colab.parceiraId, valor: dec(d.parceira.valorCent), comissao: dec(d.parceira.comissaoCent), descricao: `${v.descricao} (colaboração)`, colabParceira: true, colabOrigemId: linhaAutora.id,
  }).returning();
  await tx.insert(auditLogTable).values({
    adminId: v.compradorId, action: ACAO_AUDITORIA.venda, targetType: "colab", targetId: v.colab.id,
    details: {
      post: v.postId, tipo: v.tipo, comprador: v.compradorId, valor: valorCent / 100, comissao: comissaoCent / 100, percentagemParceira: v.colab.percentagem,
      autora: { id: v.colab.autoraId, compra: linhaAutora.id, liquido: d.autora.liquidoCent / 100 }, parceira: { id: v.colab.parceiraId, compra: linhaParceira.id, liquido: d.parceira.liquidoCent / 100 },
    },
  });
  // A parceira recebe o aviso que a autora já recebe (gorjeta) ou, nos desbloqueios, o aviso da venda na colaboração.
  const kz = (c: number) => (c / 100).toLocaleString("pt-PT", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  await tx.insert(notificationsTable).values(v.tipo === "gorjeta"
    ? { destinatarioId: v.colab.parceiraId, tipo: "gorjeta_recebida" as const, atorId: v.compradorId, alvoId: null, mensagem: `enviou-te uma gorjeta de ${kz(d.parceira.liquidoCent)} Kz (a tua parte) numa publicação em colaboração` }
    : { destinatarioId: v.colab.parceiraId, tipo: "colab_venda" as const, atorId: v.compradorId, alvoId: v.colab.id, mensagem: `desbloqueou uma publicação em colaboração. A tua parte: ${kz(d.parceira.liquidoCent)} Kz` });
  return linhaAutora;
}

/** O que o COMPRADOR pagou numa venda (SQL): a linha da autora + a da parceira ligada a ela; nas vendas normais é só `valor`. */
export const valorPagoSql = () => sql<string>`(purchases.valor + coalesce((SELECT sum(p2.valor) FROM purchases p2 WHERE p2.colab_origem_id = purchases.id), 0))::numeric(12,2)`;   // colunas qualificadas à mão: o drizzle omite o nome da tabela nas consultas de uma só tabela e a subconsulta apanharia as suas

/** A compra como o comprador a vê (resposta das gorjetas): numa venda de colaboração, valor e comissão são os TOTAIS (as duas linhas somadas); nas restantes devolve a própria linha. */
export async function compraDoComprador<T extends typeof purchasesTable.$inferSelect>(q: Q, c: T): Promise<T> {
  if (c.colabId === null || c.colabParceira) return c;
  const [r] = (await q.execute(sql`SELECT coalesce(sum(valor), 0)::numeric(12,2)::text AS valor, coalesce(sum(comissao), 0)::numeric(12,2)::text AS comissao FROM purchases WHERE colab_origem_id = ${c.id}`)).rows as { valor: string; comissao: string }[];
  return { ...c, valor: dec(Math.round((Number(c.valor) + Number(r?.valor ?? 0)) * 100)), comissao: dec(Math.round((Number(c.comissao) + Number(r?.comissao ?? 0)) * 100)) };
}

// ── Varredor dos convites vencidos ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Expira os convites vencidos (uma transação por convite; SKIP LOCKED: nunca espera por um convite que alguém está a aceitar). Seguro com várias instâncias. */
export async function varrerConvitesVencidos(limite = 200): Promise<number> {
  const ids = (await db.execute(sql`SELECT id FROM colaboracoes WHERE estado = 'pendente' AND expira_em <= now() ORDER BY id LIMIT ${limite}`)).rows as { id: number }[];
  let n = 0;
  for (const { id } of ids) {
    const feito = await db.transaction(async (tx) => {
      const r = (await tx.execute(sql`SELECT id FROM colaboracoes WHERE id = ${id} AND estado = 'pendente' AND expira_em <= now() FOR UPDATE SKIP LOCKED`)).rows;
      if (r.length === 0) return false;
      return expirarSeVencido(tx, id);
    });
    if (feito) n++;
  }
  return n;
}

let temporizador: NodeJS.Timeout | null = null;
/** Varredor periódico (por omissão 5 min; COLAB_VARREDOR_MS entre 500 ms e 1 h, para os testes). As leituras e as ações também expiram o que encontram vencido: o varredor só fecha o resto. */
export function iniciarVarredorColab(): void {
  if (temporizador) return;
  const n = Number(process.env["COLAB_VARREDOR_MS"]), ms = Number.isFinite(n) && n >= 500 && n <= 3_600_000 ? n : 5 * 60 * 1000;
  temporizador = setInterval(() => { varrerConvitesVencidos().catch((e) => logger.warn(erroSeguro(e), "Varredor de convites de colaboração falhou")); }, ms);
  temporizador.unref();
}
