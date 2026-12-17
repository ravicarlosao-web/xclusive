import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { criadorPublicoSql } from "./contasPublicas";
import {
  db, postsTable, postMediaTable, likesTable, savedPostsTable, commentsTable, usersTable, followsTable,
  subscriptionsTable, purchasesTable,
} from "@workspace/db";
import { subscricaoComAcesso } from "./exclusiveAccess";
import { resolveMediaUrl, urlMedia } from "./storage";
import { commentVisivel } from "./takedown";
import { lerVisualizador, postVisivelPara } from "./conteudoMais18";
import { postsComInfracaoAtiva } from "./infracoesMais18";
import { lerEnquetesEmLote } from "./enquetes";
import { lerColaboracoesDePosts, postsDoPerfilSql } from "./colab";

/** PR 23: publicações cuja PARCEIRA (colaboração ativa) é alguém que o visualizador segue: aparecem em «Seguindo» e «Para ti» (a mesma linha, nunca duplicada). */
const postsDeParceiraSeguida = (seguidos: unknown) =>
  sql`${postsTable.id} IN (SELECT c.post_id FROM colaboracoes c WHERE c.estado = 'ativa' AND c.post_id IS NOT NULL AND c.parceira_id IN (${seguidos}))`;

/**
 * Feed por separadores: Tudo | Seguindo | Para ti | Em alta.
 *
 * Todos aplicam a MESMA condição de visibilidade (`postVisivelPara`: não retirado, autor ativo — sem encerradas, banidas nem
 * suspensas —, preferência +18) e a paginação atual. A página e o total saem numa só consulta (`count(*) over()`).
 * A formatação dos posts é feita EM LOTE (autores, média, gostos, comentários, "curtido", "guardado", acessos exclusivos e
 * infrações numa consulta cada), em vez de ~8 consultas por post: o custo por carregamento deixa de crescer com o nº de posts.
 */

export const FILTROS_FEED = ["tudo", "seguindo", "para-ti", "em-alta"] as const;
export type FiltroFeed = typeof FILTROS_FEED[number];

const JANELA_ALTA_MS = 72 * 60 * 60 * 1000;

export function lerFiltro(v: unknown): FiltroFeed | null {
  if (v === undefined || v === null || v === "") return "tudo";
  return (FILTROS_FEED as readonly string[]).includes(String(v)) ? (String(v) as FiltroFeed) : null;
}

type Linha = typeof postsTable.$inferSelect;

/**
 * CURSOR do feed (paginação estável): identifica a última publicação entregue pela ordem do separador, em vez de «saltar N linhas» (offset).
 * Com o offset, uma publicação nova a meio empurra tudo uma posição e a página seguinte repete a última (ou salta uma). Com o cursor a página seguinte
 * é «tudo o que vem DEPOIS desta publicação, pela mesma ordem»: sem duplicados e sem saltos.
 *   c = criado_em com precisão total (texto do Postgres, com microssegundos: um Date do JS só tem milissegundos e perderia linhas empatadas)
 *   i = id (desempate de publicações com o mesmo instante)   p = pontos 72 h no instante da página anterior (só «em-alta»)   f = separador
 * Opaco para o cliente (base64url). A visibilidade (+18, suspensas, bloqueios, exclusivo) é aplicada de novo em CADA página.
 */
export interface CursorFeed { f: FiltroFeed; c: string; i: number; p?: number }
export const TAMANHO_PAGINA_FEED = 12;

export function codificarCursor(c: CursorFeed): string { return Buffer.from(JSON.stringify(c), "utf8").toString("base64url"); }
export function lerCursor(v: unknown, filtro: FiltroFeed): CursorFeed | null | "invalido" {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > 300) return "invalido";
  try {
    const o = JSON.parse(Buffer.from(v, "base64url").toString("utf8")) as Partial<CursorFeed>;
    if (o.f !== filtro || typeof o.c !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(o.c) || !Number.isSafeInteger(o.i) || (o.i as number) < 1) return "invalido";
    if (filtro === "em-alta" && !(Number.isSafeInteger(o.p) && (o.p as number) >= 0)) return "invalido";
    return { f: filtro, c: o.c, i: o.i as number, ...(filtro === "em-alta" ? { p: o.p as number } : {}) };
  } catch { return "invalido"; }
}

/** Posts ordenados e já filtrados para o separador pedido. Sem cursor: página por offset (com o total, como sempre). Com cursor: só o que vem depois dele (sem total, uma linha a mais para saber se há mais). */
async function paginaDoFeed(o: { userId: number; filtro: FiltroFeed; limit: number; offset: number; cursor: CursorFeed | null }): Promise<{ posts: Linha[]; total: number | null; seguinte: CursorFeed | null; haMais: boolean }> {
  const visualizador = await lerVisualizador(o.userId);
  // REGRA ÚNICA (lib/contasPublicas.ts): o feed só mostra publicações de criadoras públicas (nunca contas admin); as do próprio visualizador ficam sempre.
  const visivel = and(postVisivelPara(visualizador), or(eq(postsTable.autorId, o.userId), criadorPublicoSql(postsTable.autorId)));
  const total = sql<number>`count(*) over()::int`;
  const criadoTxt = sql<string>`${postsTable.criadoEm}::text`;   // instante com microssegundos, para o cursor
  const cur = o.cursor;
  // Depois do cursor, pela ordem (criado_em desc, id desc): (criado_em, id) < (c, i). O cast para timestamp mantém a precisão total.
  const depoisDoCursor = cur ? sql`(${postsTable.criadoEm}, ${postsTable.id}) < (${cur.c}::timestamp, ${cur.i})` : undefined;
  const lote = cur ? o.limit + 1 : o.limit;
  const offset = cur ? 0 : o.offset;
  const fim = (rows: { p: Linha; total: number; c: string; pts?: number }[]) => {
    const total_ = cur ? null : (rows[0]?.total ?? 0);
    const haMais = cur ? rows.length > o.limit : offset + rows.length < (total_ ?? 0);
    const pagina = cur ? rows.slice(0, o.limit) : rows;
    const ultima = pagina[pagina.length - 1];
    const seguinte = haMais && ultima ? { f: o.filtro, c: ultima.c, i: ultima.p.id, ...(o.filtro === "em-alta" ? { p: ultima.pts ?? 0 } : {}) } as CursorFeed : null;
    return { posts: pagina.map((r) => r.p), total: total_, seguinte, haMais };
  };

  if (o.filtro === "tudo") {
    const rows = await db.select({ p: postsTable, total, c: criadoTxt }).from(postsTable).where(and(visivel, depoisDoCursor)).orderBy(desc(postsTable.criadoEm), desc(postsTable.id)).limit(lote).offset(offset);
    return fim(rows);
  }

  const seguidos = db.select({ id: followsTable.seguidoId }).from(followsTable)
    .where(and(eq(followsTable.seguidorId, o.userId), eq(followsTable.estado, "aceite")));

  if (o.filtro === "seguindo") {
    const rows = await db.select({ p: postsTable, total, c: criadoTxt }).from(postsTable)
      .where(and(visivel, or(inArray(postsTable.autorId, seguidos), postsDeParceiraSeguida(seguidos)), depoisDoCursor)).orderBy(desc(postsTable.criadoEm), desc(postsTable.id)).limit(lote).offset(offset);
    return fim(rows);
  }

  // Pontuação das últimas 72 h: gostos + comentários visíveis, por agregação (uma passagem por tabela, sem N+1).
  const desde = new Date(Date.now() - JANELA_ALTA_MS);
  const gostos = db.select({ alvoId: likesTable.alvoId, gn: sql<number>`count(*)::int`.as("gn") }).from(likesTable)
    .where(and(eq(likesTable.alvoTipo, "post"), gt(likesTable.criadoEm, desde))).groupBy(likesTable.alvoId).as("gostos_72h");
  const comentarios = db.select({ postId: commentsTable.postId, cn: sql<number>`count(*)::int`.as("cn") }).from(commentsTable)
    .where(and(gt(commentsTable.criadoEm, desde), commentVisivel())).groupBy(commentsTable.postId).as("coment_72h");
  const pontos = sql<number>`coalesce(${gostos.gn}, 0) + coalesce(${comentarios.cn}, 0)`;
  const base = db.select({ p: postsTable, total, c: criadoTxt, pts: pontos }).from(postsTable)
    .leftJoin(gostos, eq(gostos.alvoId, postsTable.id)).leftJoin(comentarios, eq(comentarios.postId, postsTable.id));

  if (o.filtro === "em-alta") {
    // Ordem: pontos desc, criado_em desc, id desc. Os pontos podem mudar entre páginas (gostos novos): o cliente descarta repetidos por id.
    const depoisEmAlta = cur ? sql`(${pontos} < ${cur.p ?? 0} OR (${pontos} = ${cur.p ?? 0} AND (${postsTable.criadoEm}, ${postsTable.id}) < (${cur.c}::timestamp, ${cur.i})))` : undefined;
    const rows = await base.where(and(visivel, sql`${pontos} > 0`, depoisEmAlta)).orderBy(desc(pontos), desc(postsTable.criadoEm), desc(postsTable.id)).limit(lote).offset(offset);
    return fim(rows);
  }

  // "Para ti": posts de quem sigo e os que estão em alta (mais recentes primeiro). Sem algoritmo novo.
  const rows = await base.where(and(visivel, sql`(${postsTable.autorId} IN (${seguidos}) OR ${postsDeParceiraSeguida(seguidos)} OR ${pontos} > 0)`, depoisDoCursor)).orderBy(desc(postsTable.criadoEm), desc(postsTable.id)).limit(lote).offset(offset);
  return fim(rows);
}

/** Mesma forma que `formatPost` (routes/posts.ts), calculada em lote para a página inteira. */
export async function formatarPostsEmLote(posts: Linha[], userId: number, opcoes: { acessoTotal?: ReadonlySet<number> } = {}) {
  if (posts.length === 0) return [];
  const ids = posts.map((p) => p.id);
  const autorIds = [...new Set(posts.map((p) => p.autorId))];

  const [autores, medias, gostos, comentarios, meusGostos, meusGuardados, enquetes, colaboracoes] = await Promise.all([
    db.select().from(usersTable).where(inArray(usersTable.id, autorIds)),
    db.select().from(postMediaTable).where(inArray(postMediaTable.postId, ids)).orderBy(postMediaTable.ordem),
    db.select({ id: likesTable.alvoId, n: sql<number>`count(*)::int` }).from(likesTable).where(and(eq(likesTable.alvoTipo, "post"), inArray(likesTable.alvoId, ids))).groupBy(likesTable.alvoId),
    db.select({ id: commentsTable.postId, n: sql<number>`count(*)::int` }).from(commentsTable).where(and(inArray(commentsTable.postId, ids), commentVisivel())).groupBy(commentsTable.postId),
    db.select({ id: likesTable.alvoId }).from(likesTable).where(and(eq(likesTable.utilizadorId, userId), eq(likesTable.alvoTipo, "post"), inArray(likesTable.alvoId, ids))),
    db.select({ id: savedPostsTable.postId }).from(savedPostsTable).where(and(eq(savedPostsTable.utilizadorId, userId), inArray(savedPostsTable.postId, ids))),
    // Enquetes (posts de texto): no máximo 2 consultas, em paralelo; a 0 se a página não tiver posts de texto.
    lerEnquetesEmLote(posts, userId),
    // PR 23: informação da colaboração (uma consulta para a página; vazia quando não há colaborações ativas).
    lerColaboracoesDePosts(ids, userId),
  ]);

  // Conteúdo exclusivo: acesso do próprio autor, por subscrição com acesso ou por compra PPV (uma consulta cada, em lote).
  const exclusivos = posts.filter((p) => p.exclusivo && p.autorId !== userId);
  const comSubscricao = new Set<number>();
  const comCompra = new Set<string>();
  const comoParceira = new Set<number>();
  if (exclusivos.length > 0) {
    const subs = await db.select({ criadorId: subscriptionsTable.criadorId }).from(subscriptionsTable)
      .where(and(eq(subscriptionsTable.subscriitorId, userId), inArray(subscriptionsTable.criadorId, [...new Set(exclusivos.map((p) => p.autorId))]), subscricaoComAcesso()));
    for (const s of subs) comSubscricao.add(s.criadorId);
    const compras = await db.select({ conteudoId: purchasesTable.conteudoId, vendedorId: purchasesTable.vendedorId }).from(purchasesTable)
      .where(and(eq(purchasesTable.compradorId, userId), eq(purchasesTable.tipo, "ppv"), inArray(purchasesTable.conteudoId, exclusivos.map((p) => p.id))));
    for (const c of compras) if (c.conteudoId !== null) comCompra.add(`${c.vendedorId}:${c.conteudoId}`);
    // PR 23: a parceira de uma colaboração ativa tem acesso à publicação que partilha.
    for (const e of exclusivos) { const col = colaboracoes.get(e.id); if (col && (col["parceira"] as { id: number }).id === userId) comoParceira.add(e.id); }
  }

  // Infração +18 ativa: só importa nos posts da própria pessoa (esconde "Tirar +18").
  const meus = posts.filter((p) => p.autorId === userId).map((p) => p.id);
  const comInfracao = meus.length > 0 ? await postsComInfracaoAtiva(db, meus) : new Set<number>();

  const autorPor = new Map(autores.map((a) => [a.id, a]));
  const mediaPor = new Map<number, typeof medias>();
  for (const m of medias) { const l = mediaPor.get(m.postId) ?? []; l.push(m); mediaPor.set(m.postId, l); }
  const nGostos = new Map(gostos.map((g) => [g.id, g.n]));
  const nComentarios = new Map(comentarios.map((c) => [c.id, c.n]));
  const curtidos = new Set(meusGostos.map((g) => g.id));
  const guardados = new Set(meusGuardados.map((g) => g.id));

  return posts.map((post) => {
    const user = autorPor.get(post.autorId);
    const acesso = !post.exclusivo || post.autorId === userId || (comSubscricao.has(post.autorId) && !colaboracoes.has(post.id)) || comCompra.has(`${post.autorId}:${post.id}`) || comoParceira.has(post.id) || !!opcoes.acessoTotal?.has(post.id);
    const media = mediaPor.get(post.id) ?? [];
    const mediaSegura = acesso
      ? media.map((m) => ({ id: m.id, url: resolveMediaUrl(m.url), tipo: m.tipo, ordem: m.ordem }))
      : media.map((m) => ({ id: m.id, url: null, tipo: m.tipo, ordem: m.ordem, bloqueado: true }));
    return {
      id: post.id,
      autor: user ? {
        id: user.id, username: user.username, nomeExibicao: user.nomeExibicao,
        avatarUrl: urlMedia(user.avatarUrl), verificado: user.verificado, tipoConta: user.tipoConta,
        estaASeguir: false, segueVoce: false, totalSeguidores: 0,
      } : null,
      legenda: post.legenda,
      localizacao: post.localizacao,
      tipo: post.tipo,
      media: mediaSegura,
      exclusivo: post.exclusivo,
      mais18: post.mais18,
      mais18Bloqueado: post.autorId === userId ? comInfracao.has(post.id) : false,
      bloqueado: post.exclusivo && !acesso,
      precoDesbloqueio: post.precoDesbloqueio ? parseFloat(post.precoDesbloqueio) : null,
      totalCurtidas: nGostos.get(post.id) ?? 0,
      totalComentarios: nComentarios.get(post.id) ?? 0,
      curtido: curtidos.has(post.id),
      guardado: guardados.has(post.id),
      criadoEm: post.criadoEm.toISOString(),
      ...(enquetes.has(post.id) ? { enquete: enquetes.get(post.id) } : {}),
      ...(colaboracoes.has(post.id) ? { colaboracao: colaboracoes.get(post.id) } : {}),
    };
  });
}

/**
 * Feed por separador. Sem `cursor` devolve o mesmo que sempre ({ posts, total, page, hasMore }) mais `nextCursor` (campo novo: os clientes antigos ignoram-no).
 * Com `cursor` devolve só as publicações seguintes ({ posts, page, hasMore, nextCursor }, sem total: contar tudo a cada página seria desperdício).
 */
export async function lerFeed(o: { userId: number; filtro: FiltroFeed; page: number; limit: number; cursor?: CursorFeed | null }) {
  const offset = (o.page - 1) * o.limit;
  const { posts, total, seguinte, haMais } = await paginaDoFeed({ userId: o.userId, filtro: o.filtro, limit: o.limit, offset, cursor: o.cursor ?? null });
  const formatados = await formatarPostsEmLote(posts, o.userId);
  return { posts: formatados, ...(total !== null ? { total } : {}), page: o.cursor ? 1 : o.page, hasMore: haMais, nextCursor: seguinte ? codificarCursor(seguinte) : null };
}

/**
 * Publicações de um perfil, mais recentes primeiro, paginadas. Mesma visibilidade (`postVisivelPara`) e mesma formatação em
 * lote do feed: `curtido` e `guardado` são os do visitante e o nº de consultas não cresce com o nº de posts.
 */
export async function lerPostsDoAutor(o: { viewerId: number; autorId: number; page: number; limit: number }) {
  const offset = (o.page - 1) * o.limit;
  const visualizador = await lerVisualizador(o.viewerId);
  const total = sql<number>`count(*) over()::int`;
  const rows = await db.select({ p: postsTable, total }).from(postsTable)
    .where(and(postsDoPerfilSql(o.autorId), postVisivelPara(visualizador)))
    .orderBy(desc(postsTable.criadoEm), desc(postsTable.id)).limit(o.limit).offset(offset);
  const posts = await formatarPostsEmLote(rows.map((r) => r.p), o.viewerId);
  // Fora do fim da lista a janela vem vazia e o `count(*) over()` não existe: o total só é exato dentro do intervalo.
  const totalReal = rows[0]?.total ?? (offset === 0 ? 0 : await totalDoAutor(o.viewerId, o.autorId, visualizador));
  return { posts, total: totalReal, page: o.page, hasMore: offset + posts.length < totalReal };
}

async function totalDoAutor(_viewerId: number, autorId: number, visualizador: Awaited<ReturnType<typeof lerVisualizador>>): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(postsTable).where(and(postsDoPerfilSql(autorId), postVisivelPara(visualizador)));
  return r?.n ?? 0;
}
