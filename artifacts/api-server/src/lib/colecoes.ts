import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { valorPagoSql } from "./colab";
import { db, usersTable, userBlocksTable, subscriptionsTable, subscriptionPlansTable, purchasesTable, postsTable } from "@workspace/db";
import { lerVisualizador, postVisivelPara } from "./conteudoMais18";
import { formatarPostsEmLote } from "./feed";
import { eContaAdmin } from "./contasPublicas";
import { urlMedia } from "./storage";
import { onlineParaVisualizador } from "./presenca";
import { canViewPrivateContent } from "../routes/users";

/**
 * «Coleções» (só leitura): as subscrições e as compras (PPV) de QUEM TEM SESSÃO. Nunca aceita id de outro utilizador.
 * Acesso e visibilidade reutilizam as funções que o resto da app usa: `postVisivelPara` (retirado, autora ativa, +18) e `formatarPostsEmLote` (a miniatura só sai com acesso ao post).
 * Um item que já não está disponível (post removido, criadora suspensa ou de administração, bloqueio em qualquer sentido) vem SEM nenhum dado da criadora ou do post e sem media.
 */
export const COLECOES = { PAGINA: 20 } as const;
export type FiltroAssinaturas = "todos" | "ativas" | "expiradas";

export interface CriadoraResumo { username: string; nomeExibicao: string; avatarUrl: string | null; verificado: boolean }
/** Nas assinaturas, a criadora traz ainda o id (para abrir a conversa), a capa pública e o booleano «online» (nunca a hora do último acesso). */
export interface CriadoraAssinatura extends CriadoraResumo { id: number; capaUrl: string | null; online: boolean }

type LinhaCriadora = { id: number; username: string; nomeExibicao: string; avatarUrl: string | null; capaUrl: string | null; verificado: boolean; ativo: boolean; role: string; tipoConta: string; privado: boolean | null; mostrarOnline: boolean; ultimoAcessoEm: Date | null };

const resumo = (u: LinhaCriadora): CriadoraResumo => ({ username: u.username, nomeExibicao: u.nomeExibicao, avatarUrl: urlMedia(u.avatarUrl), verificado: u.verificado });

/** Contas com quem o utilizador tem bloqueio (em qualquer sentido), entre `ids`. */
async function bloqueadasEntre(userId: number, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await db.select({ a: userBlocksTable.blockerId, b: userBlocksTable.blockedId }).from(userBlocksTable)
    .where(or(and(eq(userBlocksTable.blockerId, userId), inArray(userBlocksTable.blockedId, ids)), and(eq(userBlocksTable.blockedId, userId), inArray(userBlocksTable.blockerId, ids))));
  return new Set(rows.map((r) => (r.a === userId ? r.b : r.a)));
}

async function criadorasDisponiveis(userId: number, ids: number[]): Promise<Map<number, LinhaCriadora>> {
  if (ids.length === 0) return new Map();
  const us = await db.select({ id: usersTable.id, username: usersTable.username, nomeExibicao: usersTable.nomeExibicao, avatarUrl: usersTable.avatarUrl, capaUrl: usersTable.capaUrl, verificado: usersTable.verificado, ativo: usersTable.ativo, role: usersTable.role, tipoConta: usersTable.tipoConta, privado: usersTable.privado, mostrarOnline: usersTable.mostrarOnline, ultimoAcessoEm: usersTable.ultimoAcessoEm })
    .from(usersTable).where(inArray(usersTable.id, ids));
  const bloq = await bloqueadasEntre(userId, ids);
  return new Map(us.filter((u) => u.ativo && !eContaAdmin(u) && !bloq.has(u.id)).map((u) => [u.id, u]));
}

/** Capa pública, avatar e «online» (mesma função e regras da presença do perfil: criadora ativa, «mostrar online» ligado, perfil privado acessível, sem bloqueio). */
async function comoAssinatura(userId: number, u: LinhaCriadora): Promise<CriadoraAssinatura> {
  const podeVer = await canViewPrivateContent({ id: u.id, privado: u.privado }, userId);
  return { ...resumo(u), id: u.id, capaUrl: urlMedia(u.capaUrl), online: await onlineParaVisualizador(u, userId, podeVer) };
}

export async function minhasAssinaturas(userId: number, filtro: FiltroAssinaturas, cursor: number | null) {
  const agora = new Date();
  const rows = await db.select().from(subscriptionsTable).where(eq(subscriptionsTable.subscriitorId, userId)).orderBy(desc(subscriptionsTable.id));
  // A mais recente de cada criadora (o histórico antigo não aparece), com o ESTADO EFETIVO: o que já passou da data conta como expirada mesmo antes de o job o registar.
  const vistos = new Set<number>();
  const todas = [];
  for (const s of rows) {
    if (vistos.has(s.criadorId)) continue;
    vistos.add(s.criadorId);
    const fim = s.renovacaoEm;
    const temAcesso = s.estado === "ativa" ? !fim || fim > agora : s.estado === "cancelada" && !!fim && fim > agora;
    todas.push({ s, temAcesso, estado: (temAcesso ? s.estado : "expirada") as "ativa" | "cancelada" | "expirada" });
  }
  const contagens = { todos: todas.length, ativas: todas.filter((x) => x.temAcesso).length, expiradas: todas.filter((x) => !x.temAcesso).length };
  const filtradas = todas.filter((x) => (filtro === "ativas" ? x.temAcesso : filtro === "expiradas" ? !x.temAcesso : true)).filter((x) => cursor === null || x.s.id < cursor);
  const pagina = filtradas.slice(0, COLECOES.PAGINA);
  const proximoCursor = filtradas.length > COLECOES.PAGINA ? pagina[pagina.length - 1].s.id : null;
  const criadoras = await criadorasDisponiveis(userId, [...new Set(pagina.map((x) => x.s.criadorId))]);
  const planos = new Map<number, number>();
  const planoIds = [...new Set(pagina.map((x) => x.s.planoId).filter((x): x is number => x !== null))];
  if (planoIds.length) for (const p of await db.select({ id: subscriptionPlansTable.id, preco: subscriptionPlansTable.preco }).from(subscriptionPlansTable).where(inArray(subscriptionPlansTable.id, planoIds))) planos.set(p.id, parseFloat(String(p.preco)));
  const presenca = new Map<number, CriadoraAssinatura>();
  for (const [id, u] of criadoras) presenca.set(id, await comoAssinatura(userId, u));
  const itens = pagina.map(({ s, temAcesso, estado }) => {
    const c = criadoras.get(s.criadorId);
    const fim = s.renovacaoEm;
    return {
      id: s.id,
      estado,
      gratuita: !fim,
      inicioEm: s.inicioEm.toISOString(),
      renovaEm: estado === "ativa" && fim ? fim.toISOString() : null,
      acessoAte: estado === "cancelada" && fim ? fim.toISOString() : null,
      terminouEm: !temAcesso && fim ? fim.toISOString() : null,
      // Preço mensal do plano da subscrição; null = gratuita (sem data de fim) ou sem plano. Só nas disponíveis.
      precoMensal: c && fim && s.planoId !== null ? (planos.get(s.planoId) ?? null) : null,
      disponivel: !!c,
      criadora: c ? presenca.get(s.criadorId)! : null,
    };
  });
  return { contagens, itens, proximoCursor };
}

export async function meuComprado(userId: number, cursor: number | null) {
  const compras = await db.select({ id: purchasesTable.id, vendedorId: purchasesTable.vendedorId, conteudoId: purchasesTable.conteudoId, valor: valorPagoSql(), criadoEm: purchasesTable.criadoEm })
    .from(purchasesTable)
    .where(and(eq(purchasesTable.compradorId, userId), eq(purchasesTable.tipo, "ppv"), eq(purchasesTable.colabParceira, false), cursor === null ? undefined : lt(purchasesTable.id, cursor)))
    .orderBy(desc(purchasesTable.id)).limit(COLECOES.PAGINA + 1);
  const pagina = compras.slice(0, COLECOES.PAGINA);
  const proximoCursor = compras.length > COLECOES.PAGINA ? pagina[pagina.length - 1].id : null;

  const viz = await lerVisualizador(userId);
  const postIds = [...new Set(pagina.map((c) => c.conteudoId).filter((x): x is number => x !== null))];
  const posts = postIds.length ? await db.select().from(postsTable).where(and(inArray(postsTable.id, postIds), postVisivelPara(viz))) : [];
  const criadoras = await criadorasDisponiveis(userId, [...new Set(pagina.map((c) => c.vendedorId))]);
  // O post tem de ser mesmo da criadora que vendeu (nunca se mostra o post de outra pessoa por um registo incoerente).
  const validos = posts.filter((p) => criadoras.has(p.autorId));
  const formatados = new Map((await formatarPostsEmLote(validos, userId)).map((p) => [p.id, p]));
  const itens = pagina.map((c) => {
    const base = { id: c.id, compradoEm: c.criadoEm.toISOString(), valor: parseFloat(String(c.valor)) };
    const post = c.conteudoId !== null ? formatados.get(c.conteudoId) : undefined;
    const criadora = criadoras.get(c.vendedorId);
    if (!post || !criadora || post.autor?.id !== c.vendedorId) return { ...base, disponivel: false, criadora: null, post: null };
    const m = (post.media ?? []).find((x) => !!x.url && !(x as { bloqueado?: boolean }).bloqueado);
    return {
      ...base, disponivel: true, criadora: resumo(criadora),
      post: { id: post.id, tipo: post.tipo, legenda: post.legenda ? String(post.legenda).slice(0, 140) : null, miniatura: m && m.url ? { url: m.url, tipo: m.tipo === "video" ? "video" : "imagem" } : null },
    };
  });
  return { itens, proximoCursor };
}

/**
 * Resumo para o painel das listas (Assinaturas, Comprado): a contagem e até 3 avatares de criadoras de itens DISPONÍVEIS (as mesmas regras de
 * visibilidade, bloqueio, suspensão e +18 das duas listas, por reutilizarem as mesmas funções). Nunca avatares de indisponíveis, nunca horas.
 */
export async function resumoColecoes(userId: number) {
  const a = await minhasAssinaturas(userId, "todos", null);
  const c = await meuComprado(userId, null);
  const avatares = (urls: Array<string | null | undefined>): string[] => [...new Set(urls.filter((u): u is string => !!u))].slice(0, 3);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(purchasesTable).where(and(eq(purchasesTable.compradorId, userId), eq(purchasesTable.tipo, "ppv"), eq(purchasesTable.colabParceira, false)));
  return {
    assinaturas: { total: a.contagens.todos, avatares: avatares(a.itens.filter((i) => i.disponivel).map((i) => i.criadora?.avatarUrl)) },
    comprado: { total: n, avatares: avatares(c.itens.filter((i) => i.disponivel).map((i) => i.criadora?.avatarUrl)) },
  };
}
