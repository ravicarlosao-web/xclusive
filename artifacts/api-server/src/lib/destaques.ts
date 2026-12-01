import { db, destaquesTable, destaqueItensTable, postsTable, usersTable } from "@workspace/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { formatarPostsEmLote } from "./feed";
import { lerVisualizador, postVisivelPara } from "./conteudoMais18";
import { postVisivel } from "./takedown";

/**
 * «Destaques» do perfil público: coleções curadas pela criadora, feitas só de posts que já existem (sem ficheiros novos).
 * ACESSO: cada item respeita EXATAMENTE as regras do post original: a visibilidade (retirado, autor ativo, +18) é postVisivelPara() e o acesso ao conteúdo (exclusivo,
 * subscrição, compra) é o de formatarPostsEmLote() — as MESMAS funções da grelha de Mídia e do feed. A URL de um item bloqueado nunca sai (media.url = null).
 */
export const DESTAQUES = { MAX_POR_CRIADORA: 8, MAX_ITENS: 30, TITULO_MAX: 24 } as const;

export class DestaqueErro extends Error {
  constructor(readonly httpStatus: number, message: string, readonly codigo?: string, readonly extra?: Record<string, unknown>) { super(message); this.name = "DestaqueErro"; }
}

/** Título: texto limpo (sem HTML, sem controlos nem caracteres bidi/invisíveis, espaços normalizados), 1 a 24 caracteres. */
export function limparTitulo(bruto: unknown): { ok: true; titulo: string } | { ok: false; erro: string } {
  if (typeof bruto !== "string") return { ok: false, erro: "Escreve um título para o destaque (1 a 24 caracteres)." };
  const t = bruto
    .replace(/<[^>]*>/g, " ")
    .replace(/[<>]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const n = Array.from(t).length;
  if (n === 0) return { ok: false, erro: "Escreve um título para o destaque (1 a 24 caracteres)." };
  if (n > DESTAQUES.TITULO_MAX) return { ok: false, erro: `O título é demasiado longo: tem ${n} caracteres e o máximo é ${DESTAQUES.TITULO_MAX}.` };
  return { ok: true, titulo: t };
}

export interface CapaPublica { url: string | null; tipo: "imagem" | "video" | null; bloqueada: boolean }
export interface DestaquePublico { id: number; titulo: string; ordem: number; totalItens: number; capa: CapaPublica }

type PostFormatado = Awaited<ReturnType<typeof formatarPostsEmLote>>[number];

/** Capa a mostrar a partir de um post JÁ formatado para o visualizador: bloqueado ou sem URL ⇒ capa bloqueada (nenhuma URL). */
function capaDe(p: PostFormatado | undefined): CapaPublica {
  const m = p?.media?.[0];
  if (!p || p.bloqueado || !m || !m.url) return { url: null, tipo: null, bloqueada: true };
  return { url: m.url, tipo: m.tipo === "video" ? "video" : "imagem", bloqueada: false };
}

/**
 * Destaques de uma criadora como o visualizador os pode ver. Só os ativos (a não ser `incluirInativos`); um destaque cujos itens o visualizador não pode ver NENHUM
 * (retirados, +18 que não escolheu ver…) não aparece. Um destaque só com itens exclusivos sem acesso APARECE, com a capa bloqueada.
 */
export async function destaquesDaCriadora(criadoraId: number, viewerId: number, opcoes: { incluirInativos?: boolean } = {}): Promise<DestaquePublico[]> {
  const ds = await db.select().from(destaquesTable)
    .where(and(eq(destaquesTable.criadoraId, criadoraId), opcoes.incluirInativos ? undefined : eq(destaquesTable.ativo, true)))
    .orderBy(asc(destaquesTable.ordem), asc(destaquesTable.id));
  if (ds.length === 0) return [];
  const visualizador = await lerVisualizador(viewerId);
  const itens = await db.select({ destaqueId: destaqueItensTable.destaqueId, postId: destaqueItensTable.postId, ordem: destaqueItensTable.ordem })
    .from(destaqueItensTable).innerJoin(postsTable, eq(postsTable.id, destaqueItensTable.postId))
    .where(and(inArray(destaqueItensTable.destaqueId, ds.map((d) => d.id)), eq(postsTable.autorId, criadoraId), postVisivelPara(visualizador)))
    .orderBy(asc(destaqueItensTable.destaqueId), asc(destaqueItensTable.ordem), asc(destaqueItensTable.postId));
  const porDestaque = new Map<number, number[]>();
  for (const i of itens) { const l = porDestaque.get(i.destaqueId) ?? []; l.push(i.postId); porDestaque.set(i.destaqueId, l); }
  // A capa escolhida (se estiver entre os itens VISÍVEIS) ou, senão, o primeiro item visível.
  const capaDoDestaque = new Map<number, number>();
  for (const d of ds) {
    const vis = porDestaque.get(d.id) ?? [];
    if (vis.length === 0) continue;
    capaDoDestaque.set(d.id, d.capaPostId !== null && vis.includes(d.capaPostId) ? d.capaPostId : vis[0]);
  }
  const ids = [...new Set(capaDoDestaque.values())];
  const posts = ids.length ? await db.select().from(postsTable).where(and(inArray(postsTable.id, ids), postVisivelPara(visualizador))) : [];
  const formatados = new Map((await formatarPostsEmLote(posts, viewerId)).map((p) => [p.id, p]));
  const out: DestaquePublico[] = [];
  for (const d of ds) {
    const vis = porDestaque.get(d.id) ?? [];
    if (vis.length === 0) continue;
    out.push({ id: d.id, titulo: d.titulo, ordem: d.ordem, totalItens: vis.length, capa: capaDe(formatados.get(capaDoDestaque.get(d.id)!)) });
  }
  return out;
}

/** Os itens de um destaque, já formatados para o visualizador (mesma função e mesmas regras da lista de posts do perfil), pela ordem da criadora. */
export async function itensDoDestaque(destaqueId: number, criadoraId: number, viewerId: number): Promise<PostFormatado[]> {
  const visualizador = await lerVisualizador(viewerId);
  const linhas = await db.select({ p: postsTable, ordem: destaqueItensTable.ordem }).from(destaqueItensTable)
    .innerJoin(postsTable, eq(postsTable.id, destaqueItensTable.postId))
    .where(and(eq(destaqueItensTable.destaqueId, destaqueId), eq(postsTable.autorId, criadoraId), postVisivelPara(visualizador)))
    .orderBy(asc(destaqueItensTable.ordem), asc(destaqueItensTable.postId));
  return formatarPostsEmLote(linhas.map((l) => l.p), viewerId);
}

export interface ItemGestao { postId: number; ordem: number; legenda: string | null; tipo: string; exclusivo: boolean; mais18: boolean; miniatura: { url: string; tipo: "imagem" | "video" } | null }
export interface DestaqueGestao { id: number; titulo: string; ativo: boolean; ordem: number; capaPostId: number | null; itens: ItemGestao[] }

/** Vista da DONA (todos os destaques, ativos ou não, com os itens): a dona tem acesso aos seus posts (formatarPostsEmLote devolve as URLs). */
export async function destaquesParaGestao(criadoraId: number): Promise<DestaqueGestao[]> {
  const ds = await db.select().from(destaquesTable).where(eq(destaquesTable.criadoraId, criadoraId)).orderBy(asc(destaquesTable.ordem), asc(destaquesTable.id));
  if (ds.length === 0) return [];
  const linhas = await db.select({ destaqueId: destaqueItensTable.destaqueId, ordem: destaqueItensTable.ordem, p: postsTable }).from(destaqueItensTable)
    .innerJoin(postsTable, eq(postsTable.id, destaqueItensTable.postId))
    .where(and(inArray(destaqueItensTable.destaqueId, ds.map((d) => d.id)), eq(postsTable.autorId, criadoraId), postVisivel()))
    .orderBy(asc(destaqueItensTable.destaqueId), asc(destaqueItensTable.ordem), asc(destaqueItensTable.postId));
  const unicos = new Map(linhas.map((l) => [l.p.id, l.p]));
  const fmt = new Map((await formatarPostsEmLote([...unicos.values()], criadoraId)).map((p) => [p.id, p]));
  return ds.map((d) => ({
    id: d.id, titulo: d.titulo, ativo: d.ativo, ordem: d.ordem, capaPostId: d.capaPostId,
    itens: linhas.filter((l) => l.destaqueId === d.id).map((l) => {
      const f = fmt.get(l.p.id), m = f?.media?.[0];
      return { postId: l.p.id, ordem: l.ordem, legenda: l.p.legenda, tipo: l.p.tipo, exclusivo: l.p.exclusivo, mais18: l.p.mais18, miniatura: m?.url ? { url: m.url, tipo: (m.tipo === "video" ? "video" : "imagem") as "imagem" | "video" } : null };
    }),
  }));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Valida a lista de posts de um destaque: sem repetidos, no máximo 30, TODOS da própria criadora, publicados e não retirados. Posts de OUTRA criadora ⇒ 403 `post_alheio`;
 * inexistentes ou retirados ⇒ 400 `post_invalido`. Nada é gravado se algum falhar.
 */
export async function validarPostIds(tx: Tx | typeof db, criadoraId: number, bruto: unknown): Promise<number[]> {
  if (!Array.isArray(bruto) || bruto.some((x) => typeof x !== "number" || !Number.isInteger(x) || x <= 0)) throw new DestaqueErro(400, "A lista de publicações é inválida.", "posts_invalidos");
  const ids = bruto as number[];
  if (new Set(ids).size !== ids.length) throw new DestaqueErro(400, "Há publicações repetidas na lista.", "posts_repetidos");
  if (ids.length > DESTAQUES.MAX_ITENS) throw new DestaqueErro(400, `Um destaque pode ter no máximo ${DESTAQUES.MAX_ITENS} publicações.`, "limite_itens");
  if (ids.length === 0) return [];
  const rows = await tx.select({ id: postsTable.id, autorId: postsTable.autorId, retirado: sql<boolean>`${postsTable.retiradoEm} IS NOT NULL` }).from(postsTable).where(inArray(postsTable.id, ids));
  const por = new Map(rows.map((r) => [r.id, r]));
  if (ids.some((id) => por.get(id) && por.get(id)!.autorId !== criadoraId)) throw new DestaqueErro(403, "Só podes juntar publicações tuas.", "post_alheio");
  if (ids.some((id) => !por.has(id) || por.get(id)!.retirado)) throw new DestaqueErro(400, "Alguma publicação não existe ou já foi retirada.", "post_invalido");
  return ids;
}

export async function contaCriadoraAtiva(userId: number): Promise<boolean> {
  const [u] = await db.select({ tipo: usersTable.tipoConta, role: usersTable.role, ativo: usersTable.ativo }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  return !!u && u.ativo && u.tipo === "criador" && u.role !== "admin" && u.role !== "superadmin";
}
