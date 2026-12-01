import { Router } from "express";
import { db, destaquesTable, destaqueItensTable, usersTable } from "@workspace/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { eContaAdmin } from "../lib/contasPublicas";
import { erroSeguro } from "../lib/erroSeguro";
import { DESTAQUES, DestaqueErro, contaCriadoraAtiva, destaquesDaCriadora, destaquesParaGestao, itensDoDestaque, limparTitulo, validarPostIds } from "../lib/destaques";
import { canViewPrivateContent } from "./users";

/**
 * Destaques do perfil (coleções de posts que já existem).
 *   Público (com sessão): GET /users/:username/destaques · GET /users/:username/destaques/:id
 *   Da DONA (criadora; 403 a todas as outras, admins incluídos):
 *     GET /creator/destaques · POST /creator/destaques · PATCH /creator/destaques/:id · PUT /creator/destaques/:id/itens · PUT /creator/destaques/ordem · DELETE /creator/destaques/:id
 * O acesso a cada item é o do post original (lib/destaques.ts). Não toca nas rotas de posts, subscrições nem pagamentos.
 */
const router = Router();

function responderErro(req: AuthRequest, res: any, err: unknown, acao: string): void {
  if (err instanceof DestaqueErro) { res.status(err.httpStatus).json({ error: err.message, ...(err.codigo ? { codigo: err.codigo } : {}), ...(err.extra ?? {}) }); return; }
  (req as any).log?.error(erroSeguro(err), `Erro ao ${acao} destaques`);
  res.status(500).json({ error: "Erro interno." });
}

/** Só a criadora (conta de criador ativa, nunca de administração) usa as rotas da dona. */
async function exigirDona(req: AuthRequest, res: any, next: () => void): Promise<void> {
  try {
    if (!(await contaCriadoraAtiva(req.userId!))) { res.status(403).json({ error: "Só as criadoras podem gerir destaques.", codigo: "so_criadoras" }); return; }
    next();
  } catch (err) { responderErro(req, res, err, "verificar"); }
}

function idDe(req: AuthRequest, nome = "id"): number | null {
  const raw = Array.isArray(req.params[nome]) ? req.params[nome][0] : req.params[nome];
  return /^\d{1,9}$/.test(String(raw)) ? parseInt(String(raw), 10) : null;
}

// ── Público ───────────────────────────────────────────────────────────────────

/** A criadora cujo perfil é público para este visualizador (mesmas regras de /users/:username/posts): conta de criadora ativa, não admin; conta privada só para quem a segue. */
async function criadoraVisivel(req: AuthRequest, res: any): Promise<{ id: number } | null> {
  const raw = Array.isArray(req.params.username) ? req.params.username[0] : req.params.username;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.username, raw.toLowerCase()));
  if (!user || !user.ativo || eContaAdmin(user) || user.tipoConta !== "criador") { res.status(404).json({ error: "Não encontrado" }); return null; }
  if (!(await canViewPrivateContent(user, req.userId))) { res.status(403).json({ error: "Esta conta é privada." }); return null; }
  return { id: user.id };
}

router.get("/users/:username/destaques", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    const c = await criadoraVisivel(req, res); if (!c) return;
    res.json({ destaques: await destaquesDaCriadora(c.id, req.userId!) });
  } catch (err) { responderErro(req, res, err, "ler os"); }
});

router.get("/users/:username/destaques/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    const c = await criadoraVisivel(req, res); if (!c) return;
    const id = idDe(req); if (id === null) { res.status(404).json({ error: "Não encontrado" }); return; }
    const [d] = await db.select().from(destaquesTable).where(and(eq(destaquesTable.id, id), eq(destaquesTable.criadoraId, c.id)));
    // Inativo: só a dona o vê. Sem nenhum item visível para este visualizador: não existe para ele.
    if (!d || (!d.ativo && d.criadoraId !== req.userId)) { res.status(404).json({ error: "Não encontrado" }); return; }
    const posts = await itensDoDestaque(d.id, c.id, req.userId!);
    if (posts.length === 0 && d.criadoraId !== req.userId) { res.status(404).json({ error: "Não encontrado" }); return; }
    res.json({ id: d.id, titulo: d.titulo, ativo: d.ativo, total: posts.length, posts });
  } catch (err) { responderErro(req, res, err, "ler o destaque de"); }
});

// ── Da dona ───────────────────────────────────────────────────────────────────

const LIMITES = { maxDestaques: DESTAQUES.MAX_POR_CRIADORA, maxItens: DESTAQUES.MAX_ITENS, tituloMax: DESTAQUES.TITULO_MAX };

router.get("/creator/destaques", requireAuth, exigirDona, async (req: AuthRequest, res): Promise<void> => {
  try { res.setHeader("Cache-Control", "no-store"); res.json({ destaques: await destaquesParaGestao(req.userId!), limites: LIMITES }); } catch (err) { responderErro(req, res, err, "ler os"); }
});

/** Substitui os itens do destaque pela lista (já validada), com a ordem da lista; a capa que deixe de estar entre os itens passa a nula. */
async function gravarItens(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], destaqueId: number, postIds: number[]): Promise<void> {
  await tx.delete(destaqueItensTable).where(eq(destaqueItensTable.destaqueId, destaqueId));
  if (postIds.length > 0) await tx.insert(destaqueItensTable).values(postIds.map((postId, i) => ({ destaqueId, postId, ordem: i })));
  await tx.update(destaquesTable).set({ capaPostId: sql`CASE WHEN ${destaquesTable.capaPostId} = ANY(${postIds.length ? sql`ARRAY[${sql.join(postIds.map((p) => sql`${p}`), sql`, `)}]::int[]` : sql`ARRAY[]::int[]`}) THEN ${destaquesTable.capaPostId} ELSE NULL END`, atualizadoEm: new Date() }).where(eq(destaquesTable.id, destaqueId));
}

router.post("/creator/destaques", requireAuth, exigirDona, async (req: AuthRequest, res): Promise<void> => {
  try {
    const t = limparTitulo(req.body?.titulo); if (!t.ok) throw new DestaqueErro(400, t.erro, "titulo_invalido");
    const novo = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM users WHERE id = ${req.userId!} FOR UPDATE`);   // serializa criações em simultâneo (o limite de 8 não se ultrapassa)
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(destaquesTable).where(eq(destaquesTable.criadoraId, req.userId!));
      if (n >= DESTAQUES.MAX_POR_CRIADORA) throw new DestaqueErro(409, `Já tens ${DESTAQUES.MAX_POR_CRIADORA} destaques, que é o máximo. Apaga um para criar outro.`, "limite_destaques");
      const postIds = req.body?.postIds === undefined ? [] : await validarPostIds(tx, req.userId!, req.body.postIds);
      let capa: number | null = null;
      if (req.body?.capaPostId !== undefined && req.body.capaPostId !== null) {
        if (!Number.isInteger(req.body.capaPostId) || !postIds.includes(req.body.capaPostId)) throw new DestaqueErro(400, "A capa tem de ser uma das publicações do destaque.", "capa_invalida");
        capa = req.body.capaPostId;
      }
      const [d] = await tx.insert(destaquesTable).values({ criadoraId: req.userId!, titulo: t.titulo, ordem: n, capaPostId: capa }).returning();
      if (postIds.length) await tx.insert(destaqueItensTable).values(postIds.map((postId, i) => ({ destaqueId: d.id, postId, ordem: i })));
      return d.id;
    });
    const todos = await destaquesParaGestao(req.userId!);
    res.status(201).json({ destaque: todos.find((d) => d.id === novo), limites: LIMITES });
  } catch (err) { responderErro(req, res, err, "criar"); }
});

async function destaqueDaDona(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: number | null, userId: number) {
  if (id === null) throw new DestaqueErro(404, "Destaque não encontrado.", "nao_encontrado");
  const [d] = await tx.select().from(destaquesTable).where(and(eq(destaquesTable.id, id), eq(destaquesTable.criadoraId, userId))).for("update");
  if (!d) throw new DestaqueErro(404, "Destaque não encontrado.", "nao_encontrado");   // também para o destaque de OUTRA criadora (nada se revela)
  return d;
}

router.patch("/creator/destaques/:id", requireAuth, exigirDona, async (req: AuthRequest, res): Promise<void> => {
  try {
    const id = idDe(req);
    const b = (req.body ?? {}) as { titulo?: unknown; ativo?: unknown; capaPostId?: unknown };
    if (b.titulo === undefined && b.ativo === undefined && b.capaPostId === undefined) throw new DestaqueErro(400, "Nada para alterar.", "sem_alteracoes");
    await db.transaction(async (tx) => {
      const d = await destaqueDaDona(tx, id, req.userId!);
      const set: Record<string, unknown> = { atualizadoEm: new Date() };
      if (b.titulo !== undefined) { const t = limparTitulo(b.titulo); if (!t.ok) throw new DestaqueErro(400, t.erro, "titulo_invalido"); set.titulo = t.titulo; }
      if (b.ativo !== undefined) { if (typeof b.ativo !== "boolean") throw new DestaqueErro(400, "«ativo» tem de ser verdadeiro ou falso.", "ativo_invalido"); set.ativo = b.ativo; }
      if (b.capaPostId !== undefined) {
        if (b.capaPostId === null) set.capaPostId = null;
        else {
          const [it] = typeof b.capaPostId === "number" && Number.isInteger(b.capaPostId)
            ? await tx.select().from(destaqueItensTable).where(and(eq(destaqueItensTable.destaqueId, d.id), eq(destaqueItensTable.postId, b.capaPostId))) : [];
          if (!it) throw new DestaqueErro(400, "A capa tem de ser uma das publicações do destaque.", "capa_invalida");
          set.capaPostId = b.capaPostId;
        }
      }
      await tx.update(destaquesTable).set(set).where(eq(destaquesTable.id, d.id));
    });
    const todos = await destaquesParaGestao(req.userId!);
    res.json({ destaque: todos.find((d) => d.id === id), limites: LIMITES });
  } catch (err) { responderErro(req, res, err, "atualizar"); }
});

router.put("/creator/destaques/:id/itens", requireAuth, exigirDona, async (req: AuthRequest, res): Promise<void> => {
  try {
    const id = idDe(req);
    await db.transaction(async (tx) => {
      const d = await destaqueDaDona(tx, id, req.userId!);
      const ids = await validarPostIds(tx, req.userId!, req.body?.postIds);
      await gravarItens(tx, d.id, ids);
    });
    const todos = await destaquesParaGestao(req.userId!);
    res.json({ destaque: todos.find((d) => d.id === id), limites: LIMITES });
  } catch (err) { responderErro(req, res, err, "atualizar os itens dos"); }
});

router.put("/creator/destaques/ordem", requireAuth, exigirDona, async (req: AuthRequest, res): Promise<void> => {
  try {
    const ids = req.body?.ids;
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM users WHERE id = ${req.userId!} FOR UPDATE`);
      const meus = (await tx.select({ id: destaquesTable.id }).from(destaquesTable).where(eq(destaquesTable.criadoraId, req.userId!))).map((r) => r.id).sort((a, b) => a - b);
      if (!Array.isArray(ids) || ids.some((x) => !Number.isInteger(x)) || new Set(ids).size !== ids.length || JSON.stringify([...ids].sort((a: number, b: number) => a - b)) !== JSON.stringify(meus)) {
        throw new DestaqueErro(400, "A nova ordem tem de ter todos os teus destaques, uma só vez cada.", "ordem_invalida");
      }
      for (let i = 0; i < ids.length; i++) await tx.update(destaquesTable).set({ ordem: i, atualizadoEm: new Date() }).where(eq(destaquesTable.id, ids[i]));
    });
    res.json({ destaques: await destaquesParaGestao(req.userId!), limites: LIMITES });
  } catch (err) { responderErro(req, res, err, "ordenar os"); }
});

router.delete("/creator/destaques/:id", requireAuth, exigirDona, async (req: AuthRequest, res): Promise<void> => {
  try {
    const id = idDe(req);
    await db.transaction(async (tx) => {
      const d = await destaqueDaDona(tx, id, req.userId!);
      await tx.delete(destaquesTable).where(eq(destaquesTable.id, d.id));
      // volta a numerar a ordem dos que ficam (0..n-1)
      const resto = await tx.select({ id: destaquesTable.id }).from(destaquesTable).where(eq(destaquesTable.criadoraId, req.userId!)).orderBy(asc(destaquesTable.ordem), asc(destaquesTable.id));
      for (let i = 0; i < resto.length; i++) await tx.update(destaquesTable).set({ ordem: i }).where(eq(destaquesTable.id, resto[i].id));
    });
    res.json({ ok: true });
  } catch (err) { responderErro(req, res, err, "apagar"); }
});

export default router;
