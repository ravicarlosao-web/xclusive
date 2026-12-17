import { db, purchasesTable, subscriptionsTable, colaboracoesTable } from "@workspace/db";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";

/**
 * Condição SQL única de "subscrição com acesso" (usada por posts, stories e estatísticas):
 *  - 'ativa' sem data (conta gratuita, sem fim) ou com renovacao_em > agora;
 *  - 'cancelada' mas dentro do período pago (renovacao_em > agora).
 * 'expirada' nunca dá acesso. A data é verificada aqui, por isso o acesso acaba na hora certa
 * mesmo que o job de expiração ainda não tenha corrido.
 */
export function subscricaoComAcesso(now: Date = new Date()) {
  return or(
    and(eq(subscriptionsTable.estado, "ativa"), or(isNull(subscriptionsTable.renovacaoEm), gt(subscriptionsTable.renovacaoEm, now))),
    and(eq(subscriptionsTable.estado, "cancelada"), gt(subscriptionsTable.renovacaoEm, now)),
  );
}

/** O utilizador tem (ou é o próprio) subscrição com acesso ao conteúdo deste criador? */
export async function temSubscricaoAtiva(
  userId: number | undefined,
  criadorId: number,
  now: Date = new Date(),
): Promise<boolean> {
  if (userId === criadorId) return true;
  if (!userId) return false;
  const [sub] = await db
    .select({ id: subscriptionsTable.id })
    .from(subscriptionsTable)
    .where(and(
      eq(subscriptionsTable.subscriitorId, userId),
      eq(subscriptionsTable.criadorId, criadorId),
      subscricaoComAcesso(now),
    ))
    .limit(1);
  return !!sub;
}

// ── REGRA ÚNICA DE ACESSO A PUBLICAÇÕES EXCLUSIVAS (PR 24) ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// • Gratuita (exclusivo = false): toda a gente com sessão.
// • Exclusiva COM preço de desbloqueio = venda única para toda a gente, subscritores incluídos: só a autora, a parceira de uma colaboração ATIVA e quem COMPROU o desbloqueio.
//   Nenhuma subscrição (gratuita, paga, cancelada dentro do período) abre uma publicação com preço.
// • Exclusiva SEM preço = conteúdo de subscrição: abre com `subscricaoComAcesso` (inclui a gratuita; é intencional). A autora e a parceira também.
// UMA SÓ função decide (`decidirAcesso`); o post individual, o feed, o Explorar, o perfil, os destaques, as colecções e o desbloqueio vão todos por `acessoEmLote` (`temAcessoExclusivo` é o lote de um).

export interface PostParaAcesso { id: number; autorId: number; exclusivo: boolean; precoDesbloqueio: string | number | null }

/** A publicação tem preço de desbloqueio? (a mesma condição do POST /posts/:id/unlock). */
export const temPrecoDeDesbloqueio = (p: Pick<PostParaAcesso, "precoDesbloqueio">): boolean => p.precoDesbloqueio !== null && p.precoDesbloqueio !== undefined && Number(p.precoDesbloqueio) > 0;

export interface FactosDeAcesso { subscricao: boolean; comprou: boolean; parceiraAtiva: boolean }

/** A REGRA (pura): quem decide se `userId` vê o conteúdo da publicação, dados os factos já lidos. */
export function decidirAcesso(userId: number | undefined, post: PostParaAcesso, f: FactosDeAcesso): boolean {
  if (!post.exclusivo) return true;
  if (userId !== undefined && userId === post.autorId) return true;
  if (userId === undefined) return false;
  if (f.parceiraAtiva || f.comprou) return true;
  if (temPrecoDeDesbloqueio(post)) return false;
  return f.subscricao;
}

/** Os ids das publicações (da lista) cujo conteúdo `userId` pode ver. Uma consulta por tipo de facto, qualquer que seja o tamanho da lista. */
export async function acessoEmLote(userId: number | undefined, posts: PostParaAcesso[], now: Date = new Date()): Promise<Set<number>> {
  const com = new Set<number>();
  const porVer = posts.filter((p) => p.exclusivo && userId !== undefined && p.autorId !== userId);
  const subscricoes = new Set<number>(), compras = new Set<string>(), parceira = new Set<number>();
  if (userId !== undefined && porVer.length > 0) {
    const ids = porVer.map((p) => p.id);
    const [subs, comprasLinhas, parcerias] = await Promise.all([
      porVer.some((p) => !temPrecoDeDesbloqueio(p))
        ? db.select({ criadorId: subscriptionsTable.criadorId }).from(subscriptionsTable)
            .where(and(eq(subscriptionsTable.subscriitorId, userId), inArray(subscriptionsTable.criadorId, [...new Set(porVer.map((p) => p.autorId))]), subscricaoComAcesso(now)))
        : Promise.resolve([] as { criadorId: number }[]),
      db.select({ conteudoId: purchasesTable.conteudoId, vendedorId: purchasesTable.vendedorId }).from(purchasesTable)
        .where(and(eq(purchasesTable.compradorId, userId), eq(purchasesTable.tipo, "ppv"), inArray(purchasesTable.conteudoId, ids))),
      db.select({ postId: colaboracoesTable.postId }).from(colaboracoesTable)
        .where(and(inArray(colaboracoesTable.postId, ids), eq(colaboracoesTable.parceiraId, userId), eq(colaboracoesTable.estado, "ativa"))),
    ]);
    for (const s of subs) subscricoes.add(s.criadorId);
    for (const c of comprasLinhas) if (c.conteudoId !== null) compras.add(`${c.vendedorId}:${c.conteudoId}`);
    for (const c of parcerias) if (c.postId !== null) parceira.add(c.postId);
  }
  for (const p of posts) {
    if (decidirAcesso(userId, p, { subscricao: subscricoes.has(p.autorId), comprou: compras.has(`${p.autorId}:${p.id}`), parceiraAtiva: parceira.has(p.id) })) com.add(p.id);
  }
  return com;
}

/** Verifica se um utilizador pode ver o conteúdo de uma publicação (o lote de um: a MESMA regra do feed). */
export async function temAcessoExclusivo(userId: number | undefined, post: PostParaAcesso): Promise<boolean> {
  return (await acessoEmLote(userId, [post])).has(post.id);
}
