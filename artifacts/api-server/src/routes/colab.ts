import { Router } from "express";
import type { Response } from "express";
import { z } from "zod/v4";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db, usersTable, postsTable, postMediaTable, colaboracoesTable } from "@workspace/db";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { validate } from "../lib/validate";
import { erroSeguro } from "../lib/erroSeguro";
import { resolveMediaUrl } from "../lib/storage";
import { formatarPostsEmLote } from "../lib/feed";
import {
  COLAB, ColabErro, ERRO_DESLIGADA, MSG_PERCENTAGEM, bloquearAutora, aceitarConvite, cancelarConvite, colabAtivo, criarConvite, erroDeTipoDeAcesso, expirarSeVencido, percentagemValida,
  recusarConvite, resumoCriadora, terminarColaboracao, verificarParceira, type ResultadoTransicao,
} from "../lib/colab";

/**
 * PR 23 — Colab: rotas novas. Todas respondem 403 `funcionalidade_desligada` com o interruptor global (platform_settings.colab_ativo) desligado.
 *   GET  /users/me/colab                       a definição «Receber convites de colaboração»        PUT idem
 *   GET  /colab?papel=&estado=&limite=         as minhas colaborações (convites recebidos, enviados, ativas, rascunhos)
 *   GET  /colab/:id                            o detalhe; a parceira convidada pré-visualiza aqui o conteúdo ANTES de aceitar
 *   POST /colab/:id/aceitar | recusar          a parceira convidada (atómico, imune a duplo clique e a corridas)
 *   POST /colab/:id/cancelar                   a autora, antes da aceitação (a publicação volta a rascunho)
 *   POST /colab/:id/terminar                   qualquer das duas, numa colaboração ativa
 *   POST /posts/:id/publicar                   a autora publica sozinha (100% para si) um rascunho devolvido
 *   POST /posts/:id/colab                      a autora reenvia o convite de um rascunho
 * A criação (convite + publicação retida) faz-se em POST /posts com o campo `colab` (routes/posts.ts).
 */
const router = Router();

function responder(req: AuthRequest, res: Response, err: unknown): void {
  if (err instanceof ColabErro) { res.status(err.httpStatus).json({ error: err.message, ...(err.codigo ? { codigo: err.codigo } : {}), ...(err.extra ?? {}) }); return; }
  req.log?.error(erroSeguro(err), "Colab: erro");
  res.status(500).json({ error: "Erro interno." });
}

const idDe = (v: unknown): number | null => (typeof v === "string" && /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);
const resolverTransicao = (r: ResultadoTransicao) => { if (!r.ok) throw r.erro; return r; };

/** Resumo da publicação para as listas (nunca a média privada). */
async function resumosDePosts(postIds: number[]) {
  const ids = [...new Set(postIds)];
  if (ids.length === 0) return new Map<number, Record<string, unknown>>();
  const [posts, medias] = await Promise.all([
    db.select().from(postsTable).where(inArray(postsTable.id, ids)),
    db.select().from(postMediaTable).where(inArray(postMediaTable.postId, ids)).orderBy(postMediaTable.ordem),
  ]);
  const por = new Map<number, typeof medias>();
  for (const m of medias) { const l = por.get(m.postId) ?? []; l.push(m); por.set(m.postId, l); }
  return new Map(posts.map((p) => {
    const ms = por.get(p.id) ?? [];
    const publica = !p.exclusivo ? ms[0] : undefined;
    return [p.id, {
      id: p.id, legenda: p.legenda ? p.legenda.slice(0, 200) : null, tipo: p.tipo, exclusivo: p.exclusivo, mais18: p.mais18, estado: p.estado,
      precoDesbloqueio: p.precoDesbloqueio ? parseFloat(p.precoDesbloqueio) : null, totalMedia: ms.length,
      miniatura: publica ? { url: resolveMediaUrl(publica.url), tipo: publica.tipo } : null,
    }];
  }));
}

async function itensDeColaboracoes(linhas: (typeof colaboracoesTable.$inferSelect)[], viewerId: number) {
  const us = linhas.length ? await db.select().from(usersTable).where(inArray(usersTable.id, [...new Set(linhas.flatMap((c) => [c.autoraId, c.parceiraId]))])) : [];
  const por = new Map(us.map((u) => [u.id, u]));
  const posts = await resumosDePosts(linhas.map((c) => c.postId).filter((x): x is number => x !== null));
  return linhas.map((c) => ({
    id: c.id, estado: c.estado, papel: c.autoraId === viewerId ? "autora" : "parceira", percentagemParceira: c.percentagem,
    convidadoEm: c.convidadoEm.toISOString(), expiraEm: c.expiraEm.toISOString(),
    aceiteEm: c.aceiteEm ? c.aceiteEm.toISOString() : null, terminadaEm: c.terminadaEm ? c.terminadaEm.toISOString() : null,
    autora: por.get(c.autoraId) ? resumoCriadora(por.get(c.autoraId)!) : null, parceira: por.get(c.parceiraId) ? resumoCriadora(por.get(c.parceiraId)!) : null,
    post: c.postId !== null ? (posts.get(c.postId) ?? null) : null,
  }));
}

/** Guarda das rotas: autenticação (do middleware) + interruptor global. */
async function exigirLigado(res: Response): Promise<boolean> {
  if (await colabAtivo()) return true;
  res.status(403).json({ error: ERRO_DESLIGADA().message, codigo: "funcionalidade_desligada" });
  return false;
}

/** A definição «Receber convites de colaboração». */
router.get("/users/me/colab", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await exigirLigado(res))) return;
    const [u] = await db.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado, aceita: usersTable.colabAceitaConvites }).from(usersTable).where(eq(usersTable.id, req.userId!));
    if (!u || u.tipoConta !== "criador" || !u.verificado) throw new ColabErro("Só as criadoras verificadas têm colaborações.", 403, "so_criadoras_verificadas");
    res.setHeader("Cache-Control", "no-store");
    res.json({ aceitaConvites: u.aceita, limites: { percentagemMin: COLAB.PCT_MIN, percentagemMax: COLAB.PCT_MAX, passo: COLAB.PCT_PASSO, omissao: COLAB.PCT_OMISSAO, validadeDias: COLAB.VALIDADE_DIAS } });
  } catch (err) { responder(req, res, err); }
});

const definicaoSchema = z.object({ aceitaConvites: z.boolean({ error: "Indica se queres receber convites de colaboração." }) }).strict();
router.put("/users/me/colab", requireAuth, validate(definicaoSchema), async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await exigirLigado(res))) return;
    const [u] = await db.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado }).from(usersTable).where(eq(usersTable.id, req.userId!));
    if (!u || u.tipoConta !== "criador" || !u.verificado) throw new ColabErro("Só as criadoras verificadas têm colaborações.", 403, "so_criadoras_verificadas");
    await db.update(usersTable).set({ colabAceitaConvites: req.body.aceitaConvites }).where(eq(usersTable.id, req.userId!));
    res.setHeader("Cache-Control", "no-store");
    res.json({ aceitaConvites: req.body.aceitaConvites });
  } catch (err) { responder(req, res, err); }
});

const PAPEIS = ["autora", "parceira", "todas"] as const;
const ESTADOS = ["pendente", "ativa", "recusada", "expirada", "cancelada", "terminada"] as const;

router.get("/colab", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await exigirLigado(res))) return;
    const userId = req.userId!;
    const papel = String(req.query["papel"] ?? "todas"), estado = req.query["estado"] === undefined ? null : String(req.query["estado"]);
    if (!(PAPEIS as readonly string[]).includes(papel)) throw new ColabErro("Papel inválido.", 400, "papel_invalido");
    if (estado !== null && !(ESTADOS as readonly string[]).includes(estado)) throw new ColabErro("Estado inválido.", 400, "estado_invalido");
    const limite = Math.min(50, Math.max(1, parseInt(String(req.query["limite"] ?? "30"), 10) || 30));
    const minha = papel === "autora" ? eq(colaboracoesTable.autoraId, userId) : papel === "parceira" ? eq(colaboracoesTable.parceiraId, userId) : or(eq(colaboracoesTable.autoraId, userId), eq(colaboracoesTable.parceiraId, userId));
    // Convites vencidos ainda por varrer não se mostram como pendentes (a ação ou o varredor fecham-nos).
    const naoVencido = sql`NOT (${colaboracoesTable.estado} = 'pendente' AND ${colaboracoesTable.expiraEm} <= now())`;
    const linhas = await db.select().from(colaboracoesTable)
      .where(and(minha, naoVencido, estado ? eq(colaboracoesTable.estado, estado) : undefined)).orderBy(desc(colaboracoesTable.id)).limit(limite);
    res.setHeader("Cache-Control", "no-store");
    res.json({ colaboracoes: await itensDeColaboracoes(linhas, userId) });
  } catch (err) { responder(req, res, err); }
});

router.get("/colab/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await exigirLigado(res))) return;
    const userId = req.userId!, id = idDe(req.params["id"]);
    if (id === null) throw new ColabErro("ID inválido.", 400);
    await db.transaction((tx) => expirarSeVencido(tx, id));
    const [c] = await db.select().from(colaboracoesTable).where(eq(colaboracoesTable.id, id));
    if (!c || (c.autoraId !== userId && c.parceiraId !== userId)) throw new ColabErro("Colaboração não encontrada.", 404, "colab_nao_encontrada");
    const [item] = await itensDeColaboracoes([c], userId);
    // PRÉ-VISUALIZAÇÃO: as duas veem o conteúdo completo (a parceira ainda sem aceitar; a média paga também) enquanto a colaboração está pendente ou ativa.
    let post: unknown = null;
    if (c.postId !== null && (c.estado === "pendente" || c.estado === "ativa" || c.autoraId === userId)) {
      const [p] = await db.select().from(postsTable).where(eq(postsTable.id, c.postId));
      if (p) post = (await formatarPostsEmLote([p], userId, { acessoTotal: new Set([p.id]) }))[0];
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...item, previa: c.estado === "pendente", postCompleto: post });
  } catch (err) { responder(req, res, err); }
});

const acao = (nome: "aceitar" | "recusar" | "cancelar" | "terminar") => async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!(await exigirLigado(res))) return;
    const userId = req.userId!, id = idDe(req.params["id"]);
    if (id === null) throw new ColabErro("ID inválido.", 400);
    // A transação devolve o resultado (nunca lança por regra de negócio): a expiração detetada à leitura tem de ficar gravada mesmo quando a ação é recusada.
    const r = await db.transaction((tx) =>
      nome === "aceitar" ? aceitarConvite(tx, id, userId) : nome === "recusar" ? recusarConvite(tx, id, userId) : nome === "cancelar" ? cancelarConvite(tx, id, userId) : terminarColaboracao(tx, id, userId));
    resolverTransicao(r);
    const [item] = await itensDeColaboracoes([(r as Extract<ResultadoTransicao, { ok: true }>).colab], userId);
    res.json({ ...item, repetida: (r as Extract<ResultadoTransicao, { ok: true }>).repetida });
  } catch (err) { responder(req, res, err); }
};
router.post("/colab/:id/aceitar", requireAuth, acao("aceitar"));
router.post("/colab/:id/recusar", requireAuth, acao("recusar"));
router.post("/colab/:id/cancelar", requireAuth, acao("cancelar"));
router.post("/colab/:id/terminar", requireAuth, acao("terminar"));

/** Rascunho (devolvido pela recusa, expiração ou cancelamento) → publicado só pela autora, com 100% para si. */
router.post("/posts/:id/publicar", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await exigirLigado(res))) return;
    const userId = req.userId!, id = idDe(req.params["id"]);
    if (id === null) throw new ColabErro("ID inválido.", 400);
    const publicado = await db.transaction(async (tx) => {
      const [p] = await tx.select().from(postsTable).where(eq(postsTable.id, id)).for("update");
      if (!p || p.autorId !== userId) throw new ColabErro("Publicação não encontrada.", 404, "post_nao_encontrado");
      if (p.estado === "publicado") return { p, repetida: true };
      if (p.estado !== "rascunho") throw new ColabErro("Esta publicação não é um rascunho.", 409, "nao_e_rascunho");
      const [viva] = (await tx.execute(sql`SELECT 1 AS x FROM colaboracoes WHERE post_id = ${id} AND estado IN ('pendente', 'ativa') LIMIT 1`)).rows;
      if (viva) throw new ColabErro("Esta publicação tem um convite em curso.", 409, "convite_em_curso");
      const [a] = await tx.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado }).from(usersTable).where(eq(usersTable.id, userId));
      if (!a || a.tipoConta !== "criador" || !a.verificado) throw new ColabErro("Só as criadoras verificadas podem publicar.", 403, "so_criadoras_verificadas");
      const [novo] = await tx.update(postsTable).set({ estado: "publicado", criadoEm: sql`now()` as unknown as Date }).where(eq(postsTable.id, id)).returning();
      return { p: novo, repetida: false };
    });
    const [post] = await formatarPostsEmLote([publicado.p], userId);
    res.json({ post, repetida: publicado.repetida });
  } catch (err) { responder(req, res, err); }
});

const reenviarSchema = z.object({ parceira: z.string().min(1).max(60), percentagem: z.number().optional() }).strict();
router.post("/posts/:id/colab", requireAuth, validate(reenviarSchema), async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await exigirLigado(res))) return;
    const userId = req.userId!, id = idDe(req.params["id"]);
    if (id === null) throw new ColabErro("ID inválido.", 400);
    const pct = req.body.percentagem ?? COLAB.PCT_OMISSAO;
    if (!percentagemValida(pct)) throw new ColabErro(MSG_PERCENTAGEM, 400, "percentagem_invalida");
    const [pre] = await db.select().from(postsTable).where(eq(postsTable.id, id));
    if (!pre || pre.autorId !== userId) throw new ColabErro("Publicação não encontrada.", 404, "post_nao_encontrado");
    const eTipo = erroDeTipoDeAcesso({ exclusivo: pre.exclusivo, precoDesbloqueio: pre.precoDesbloqueio ? Number(pre.precoDesbloqueio) : undefined });
    if (eTipo) throw eTipo;
    const el = await verificarParceira(db, userId, req.body.parceira);
    if (!el.ok) throw el.erro!;
    const c = await db.transaction(async (tx) => {
      await bloquearAutora(tx, userId);
      const [p] = await tx.select().from(postsTable).where(eq(postsTable.id, id)).for("update");
      if (!p || p.autorId !== userId) throw new ColabErro("Publicação não encontrada.", 404, "post_nao_encontrado");
      if (p.estado !== "rascunho") throw new ColabErro("Só um rascunho devolvido pode voltar a ser enviado em convite.", 409, "nao_e_rascunho");
      const [a] = await tx.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado, ativo: usersTable.ativo }).from(usersTable).where(eq(usersTable.id, userId));
      if (!a || a.tipoConta !== "criador" || !a.verificado || !a.ativo) throw new ColabErro("Só as criadoras verificadas podem colaborar.", 403, "so_criadoras_verificadas");
      const novo = await criarConvite(tx, { postId: id, autoraId: userId, parceiraId: el.parceira!.id, percentagem: pct });
      await tx.update(postsTable).set({ estado: "retido" }).where(eq(postsTable.id, id));
      return novo;
    });
    const [item] = await itensDeColaboracoes([c], userId);
    res.status(201).json(item);
  } catch (err) { responder(req, res, err); }
});

export default router;
