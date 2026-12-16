import { eContaAdmin } from "../lib/contasPublicas";
import { Router, type RequestHandler, type Response } from "express";
import { db, conversationsTable, conversationParticipantsTable, messagesTable, usersTable, messageTipsTable, reportsTable } from "@workspace/db";
import { eq, and, sql, desc, asc, inArray, lt, gt } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { permissaoMensagem, textoRegra, TEXTO_BLOQUEASTE } from "../lib/permissaoMensagem";
import { GORJETA_MENSAGEM, GorjetaErro, enviarGorjetaMensagem, erroDePermissaoGorjeta, formatarKz } from "../lib/gorjetaMensagem";
import { CommissionNotConfiguredError } from "../lib/commission";
import { validate } from "../lib/validate";
import { criarDenuncia, denunciaMensagemSchema, limiteUtilizador, tratarErro } from "./reports";
import { prepararProvaMensagem, apagarCopiasDeProva } from "../lib/denunciaMensagem";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { z } from "zod";
import { urlMedia, urlImagemMensagem, verificarImagemMensagem } from "../lib/storage";
import { estadoDasPrioritarias } from "../lib/mensagemPrioritaria";

const sendMessageSchema = z.object({
  tipo: z.enum(["texto", "imagem", "audio", "post_partilhado"]).default("texto"),
  conteudo: z.string().max(4000).optional(),
  // Só para tipo "imagem": URL do nosso CDN de um ficheiro do próprio remetente (validado abaixo).
  mediaUrl: z.string().max(1000).optional(),
});

const router = Router();

const CONVERSATIONS_MAX_LIMIT = 50;
const CONVERSATIONS_DEFAULT_LIMIT = 20;
const ID_MAX = 2147483647;

// Lista de conversas, ordenada pela ÚLTIMA ATIVIDADE (mensagem mais recente; uma conversa ainda sem mensagens conta pela data de criação),
// com desempate pelo id da conversa: a ordem é determinística. Dois modos:
//  - legado (sem `cursor`): `page`/`limit`, devolve um array simples (mantém-se para clientes antigos);
//  - cursor (com `cursor`, vazio na primeira página): `limite` (20 por omissão, máximo 50), devolve { conversas, proximoCursor }. O cursor é a posição
//    (atividade, id) da última conversa devolvida e a página seguinte é «tudo o que vem DEPOIS dessa posição» (keyset): ao contrário do OFFSET, uma
//    mensagem nova a reordenar a lista não repete nem salta conversas. Os filtros de visibilidade são os mesmos nos dois modos.
const CURSOR_ATIVIDADE_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;
function lerCursorConversas(raw: string): { t: string; id: number } | null {
  try {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(raw)) return null;
    const o = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { t?: unknown; id?: unknown };
    if (typeof o.t !== "string" || !CURSOR_ATIVIDADE_RE.test(o.t) || typeof o.id !== "number" || !Number.isInteger(o.id) || o.id < 1 || o.id > ID_MAX) return null;
    const d = new Date(`${o.t.slice(0, 10)}T${o.t.slice(11, 19)}Z`);   // data/hora impossíveis (mês 13…) não chegam à base de dados
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 19).replace("T", " ") !== o.t.slice(0, 19) || d.getUTCFullYear() < 1970) return null;
    return { t: o.t, id: o.id };
  } catch { return null; }
}

router.get("/conversations", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  const modoCursor = req.query.cursor !== undefined;
  let cursor: { t: string; id: number } | null = null;
  let limit: number, offset = 0;
  if (modoCursor) {
    const { cursor: cursorQ, limite: limiteQ } = req.query;
    if (typeof cursorQ !== "string") { res.status(400).json({ error: "Cursor inválido." }); return; }
    if (cursorQ !== "") { cursor = lerCursorConversas(cursorQ); if (!cursor) { res.status(400).json({ error: "Cursor inválido." }); return; } }
    limit = CONVERSATIONS_DEFAULT_LIMIT;
    if (limiteQ !== undefined) {
      if (typeof limiteQ !== "string" || !/^[1-9]\d{0,9}$/.test(limiteQ)) { res.status(400).json({ error: "Limite inválido." }); return; }
      limit = Math.min(CONVERSATIONS_MAX_LIMIT, Number(limiteQ));
    }
  } else {
    const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
    limit = Math.min(CONVERSATIONS_MAX_LIMIT, Math.max(1, parseInt(String(req.query.limit ?? "20"), 10) || 20));
    offset = (page - 1) * limit;
  }
  const atividade = sql`GREATEST(ul.criado_em, c.criado_em)`;
  const depoisDoCursor = cursor ? sql`AND (${atividade}, c.id) < (${cursor.t}::timestamp, ${cursor.id}::int)` : sql``;

  const ordenadas = await db.execute(sql`
    SELECT c.id AS id, c.tipo AS tipo, c.criado_em AS criado_em, ${atividade}::text AS atividade
    FROM conversation_participants cp
    JOIN conversations c ON c.id = cp.conversation_id
    LEFT JOIN LATERAL (SELECT m.criado_em FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) ul ON true
    WHERE cp.utilizador_id = ${userId}
      AND ${semParticipanteInativo(sql`c.id`)}
      AND ${semBloqueadoPorMim(userId, sql`c.id`)}
      ${depoisDoCursor}
    ORDER BY ${atividade} DESC, c.id DESC
    LIMIT ${modoCursor ? limit + 1 : limit} OFFSET ${offset}`);   // +1: sabe-se se há mais sem uma segunda consulta
  const todas = (ordenadas.rows as { id: number; tipo: "privada" | "grupo"; criado_em: Date; atividade: string }[]);
  const haMais = modoCursor && todas.length > limit;
  const convs = haMais ? todas.slice(0, limit) : todas;
  const conversationIds = convs.map((c) => c.id);

  if (conversationIds.length === 0) {
    res.json(modoCursor ? { conversas: [], proximoCursor: null } : []);
    return;
  }

  // Em lote (3 consultas para a página toda, em vez de 4 por conversa)
  const participantes = await db.select({ conversationId: conversationParticipantsTable.conversationId, u: usersTable })
    .from(conversationParticipantsTable)
    .innerJoin(usersTable, eq(conversationParticipantsTable.utilizadorId, usersTable.id))
    .where(inArray(conversationParticipantsTable.conversationId, conversationIds));
  const ultimas = await db.selectDistinctOn([messagesTable.conversationId], { m: messagesTable, valorGorjeta: messageTipsTable.valor }).from(messagesTable)
    .leftJoin(messageTipsTable, eq(messageTipsTable.messageId, messagesTable.id))
    .where(inArray(messagesTable.conversationId, conversationIds))
    .orderBy(messagesTable.conversationId, desc(messagesTable.id));
  // Não lidas = recebidas por mim (as que eu enviei não contam; é o mesmo critério do /conversations/unread-count)
  const naoLidas = await db.select({ conversationId: messagesTable.conversationId, unread: sql<number>`count(*)::int` })
    .from(messagesTable)
    .where(and(inArray(messagesTable.conversationId, conversationIds), eq(messagesTable.lido, false), sql`${messagesTable.autorId} != ${userId}`))
    .groupBy(messagesTable.conversationId);
  const porConversa = <T extends { conversationId: number }>(l: T[]) => { const m = new Map<number, T[]>(); for (const x of l) { const a = m.get(x.conversationId); if (a) a.push(x); else m.set(x.conversationId, [x]); } return m; };
  const partPorConv = porConversa(participantes);
  const ultimaPorConv = new Map(ultimas.map((x) => [x.m.conversationId, x]));
  const naoLidasPorConv = new Map(naoLidas.map((x) => [x.conversationId, x.unread]));
  // PR 21: a prioritária mais recente de cada conversa (só as conversas que a têm ganham o campo `prioritaria`; as outras ficam como sempre). Estado deduzido: respondida = o outro participante escreveu depois.
  const prioritarias = new Map((await db.execute(sql`
    SELECT DISTINCT ON (m.conversation_id) m.conversation_id AS cid, m.id, m.valor_prioritaria::float AS valor, m.criado_em,
      EXISTS (SELECT 1 FROM messages r WHERE r.conversation_id = m.conversation_id AND r.autor_id <> m.autor_id AND r.id > m.id) AS respondida,
      (m.autor_id = ${userId}) AS minha
    FROM messages m WHERE m.prioritaria AND m.conversation_id IN (${sql.join(conversationIds.map((i) => sql`${i}`), sql`, `)})
    ORDER BY m.conversation_id, m.id DESC`)).rows.map((r) => { const x = r as { cid: number; id: number; valor: number; criado_em: Date; respondida: boolean; minha: boolean }; return [x.cid, x] as const; }));

  const result = convs.map((conv) => {
    const convId = conv.id;
    const ultima = ultimaPorConv.get(convId);
    const lastMsg = ultima?.m;
    return {
      id: convId,
      participantes: (partPorConv.get(convId) ?? []).map(({ u }) => ({
        id: u.id, username: u.username, nomeExibicao: u.nomeExibicao,
        avatarUrl: urlMedia(u.avatarUrl), verificado: u.verificado, tipoConta: u.tipoConta,
        estaASeguir: false, segueVoce: false, totalSeguidores: 0,
      })),
      tipo: conv.tipo || "privada",
      ultimaMensagem: lastMsg ? {
        id: lastMsg.id,
        autorId: lastMsg.autorId,
        tipo: lastMsg.tipo,
        conteudo: lastMsg.retiradoEm ? null : lastMsg.conteudo,
        mediaUrl: lastMsg.retiradoEm ? null : urlMedia(lastMsg.mediaUrl),
        lido: lastMsg.lido,
        criadoEm: lastMsg.criadoEm.toISOString(),
        // Gorjeta: só o valor (o front compõe a pré-visualização "Gorjeta de X Kz")
        ...(!lastMsg.retiradoEm && lastMsg.tipo === "gorjeta" && ultima?.valorGorjeta != null ? { gorjeta: { valor: Number(ultima.valorGorjeta) } } : {}),
        ...(lastMsg.retiradoEm ? { retirada: true } : {}),
      } : null,
      totalNaoLidas: naoLidasPorConv.get(convId) ?? 0,
      criadoEm: new Date(conv.criado_em).toISOString(),
      ...(prioritarias.has(convId) ? { prioritaria: (() => { const x = prioritarias.get(convId)!; return { mensagemId: x.id, valor: Number(x.valor), estado: x.respondida ? "respondida" : "pendente", minha: x.minha, criadoEm: new Date(x.criado_em).toISOString() }; })() } : {}),
    };
  });

  if (!modoCursor) { res.json(result); return; }
  const ultima = convs[convs.length - 1];
  res.json({ conversas: result, proximoCursor: haMais ? Buffer.from(JSON.stringify({ t: ultima.atividade, id: ultima.id })).toString("base64url") : null });
});

// Criar conversa (ou devolver a existente)
router.post("/conversations", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  const raw = req.body?.participanteId;
  if (raw === undefined || raw === null || raw === "") { res.status(400).json({ error: "participanteId é obrigatório" }); return; }
  const alvoId = Number(raw);
  if (!Number.isInteger(alvoId) || alvoId <= 0) { res.status(400).json({ error: "participanteId inválido" }); return; }
  if (alvoId === userId) { res.status(400).json({ error: "Não podes iniciar uma conversa contigo próprio." }); return; }

  // Não se abre conversa com uma conta inativa (suspensa ou encerrada).
  const [alvo] = await db.select({ ativo: usersTable.ativo, role: usersTable.role }).from(usersTable).where(eq(usersTable.id, alvoId));
  if (!alvo || !alvo.ativo) { res.status(404).json({ error: "Utilizador não encontrado" }); return; }
  // Conta de administração: só ela abre conversas com utilizadores; ninguém abre uma com ela (igual a uma conta que não existe).
  if (eContaAdmin(alvo)) {
    const [eu] = await db.select({ role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId));
    if (!eContaAdmin(eu)) { res.status(404).json({ error: "Utilizador não encontrado" }); return; }
  }

  // Bloqueio em qualquer sentido: mesma resposta que a conta inativa (não revela o bloqueio).
  const perm = await permissaoMensagem(userId, { destinatarioId: alvoId });
  if (perm.estado === "fui_bloqueado" || perm.estado === "bloqueaste") { res.status(404).json({ error: "Utilizador não encontrado" }); return; }

  const participantesDe = async (conversationId: number) => (await db.select({ u: usersTable })
    .from(conversationParticipantsTable)
    .innerJoin(usersTable, eq(conversationParticipantsTable.utilizadorId, usersTable.id))
    .where(eq(conversationParticipantsTable.conversationId, conversationId)))
    .map(({ u }) => ({ id: u.id, username: u.username, nomeExibicao: u.nomeExibicao, avatarUrl: urlMedia(u.avatarUrl), verificado: u.verificado, tipoConta: u.tipoConta, estaASeguir: false, segueVoce: false, totalSeguidores: 0 }));

  // Conversa já existente com este participante (uma só consulta): devolve-a, mesmo que a regra impeça novos envios (modo leitura).
  const cpAlvo = alias(conversationParticipantsTable, "cp_alvo");
  const [existente] = await db.select({ id: conversationsTable.id, tipo: conversationsTable.tipo, criadoEm: conversationsTable.criadoEm })
    .from(conversationParticipantsTable)
    .innerJoin(cpAlvo, eq(cpAlvo.conversationId, conversationParticipantsTable.conversationId))
    .innerJoin(conversationsTable, eq(conversationsTable.id, conversationParticipantsTable.conversationId))
    .where(and(eq(conversationParticipantsTable.utilizadorId, userId), eq(cpAlvo.utilizadorId, alvoId), eq(conversationsTable.tipo, "privada")))
    .limit(1);
  if (existente) {
    res.json({
      id: existente.id,
      participantes: await participantesDe(existente.id),
      tipo: existente.tipo,
      ultimaMensagem: null,
      totalNaoLidas: 0,
      criadoEm: existente.criadoEm.toISOString(),
    });
    return;
  }

  // Conversa nova: aplica-se a regra de quem pode escrever
  if (perm.estado === "regra") {
    res.status(403).json({ error: textoRegra(perm), codigo: "mensagens_restritas", regra: perm.regra });
    return;
  }

  const conv = await db.transaction(async (tx) => {
    const [c] = await tx.insert(conversationsTable).values({ tipo: "privada" }).returning();
    await tx.insert(conversationParticipantsTable).values([{ conversationId: c.id, utilizadorId: userId }, { conversationId: c.id, utilizadorId: alvoId }]);
    return c;
  });

  res.status(201).json({
    id: conv.id,
    participantes: await participantesDe(conv.id),
    tipo: conv.tipo,
    ultimaMensagem: null,
    totalNaoLidas: 0,
    criadoEm: conv.criadoEm.toISOString(),
  });
});

// Contagem de conversas com mensagens não lidas (enviadas por outros)
router.get("/conversations/unread-count", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;

  // Contar mensagens não lidas enviadas por outros utilizadores, em conversas onde o user participa
  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` })
    .from(messagesTable)
    .innerJoin(conversationParticipantsTable, eq(messagesTable.conversationId, conversationParticipantsTable.conversationId))
    .where(and(
      eq(conversationParticipantsTable.utilizadorId, userId),
      eq(messagesTable.lido, false),
      sql`${messagesTable.autorId} != ${userId}`,
      semParticipanteInativo(messagesTable.conversationId),
      semBloqueadoPorMim(userId, messagesTable.conversationId),
    ));

  res.json({ count: count || 0 });
});

/** Conversa com um participante inativo (conta suspensa ou encerrada): fica invisível e não aceita mensagens. */
async function temParticipanteInativo(conversationId: number): Promise<boolean> {
  const r = await db.select({ id: conversationParticipantsTable.utilizadorId }).from(conversationParticipantsTable)
    .innerJoin(usersTable, eq(conversationParticipantsTable.utilizadorId, usersTable.id))
    .where(and(eq(conversationParticipantsTable.conversationId, conversationId), eq(usersTable.ativo, false)))
    .limit(1);
  return r.length > 0;
}

/** SQL: a conversa (coluna) NÃO tem participantes inativos. */
const semParticipanteInativo = (col: unknown) => sql`NOT EXISTS (SELECT 1 FROM conversation_participants cp2 JOIN users u2 ON u2.id = cp2.utilizador_id WHERE cp2.conversation_id = ${col} AND NOT u2.ativo)`;

/** SQL: a conversa (coluna) NÃO tem um participante que EU bloqueei (o bloqueado continua a ver as conversas). */
const semBloqueadoPorMim = (userId: number, col: unknown) => sql`NOT EXISTS (SELECT 1 FROM user_blocks ub JOIN conversation_participants cp3 ON cp3.utilizador_id = ub.blocked_id WHERE ub.blocker_id = ${userId} AND cp3.conversation_id = ${col})`;

/** Verifica se o utilizador é participante da conversa */
async function verificarParticipante(conversationId: number, userId: number): Promise<boolean> {
  const [p] = await db.select({ id: conversationParticipantsTable.conversationId })
    .from(conversationParticipantsTable)
    .where(and(
      eq(conversationParticipantsTable.conversationId, conversationId),
      eq(conversationParticipantsTable.utilizadorId, userId),
    ))
    .limit(1);
  return !!p;
}

const MENSAGENS_LIMITE_PADRAO = 50;
const MENSAGENS_LIMITE_MAX = 100;

/** Formato público de uma mensagem da conversa (a mesma regra em todas as páginas: retiradas ocultas, gorjeta só com o valor). */
function formatarMensagem(m: typeof messagesTable.$inferSelect, u: typeof usersTable.$inferSelect, valorGorjeta: string | null, estadoPrior?: Map<number, "pendente" | "respondida">) {
  return {
    id: m.id,
    autorId: m.autorId,
    autor: { id: u.id, username: u.username, nomeExibicao: u.nomeExibicao, avatarUrl: urlMedia(u.avatarUrl), verificado: u.verificado, tipoConta: u.tipoConta, estaASeguir: false, segueVoce: false, totalSeguidores: 0 },
    tipo: m.tipo,
    // Mensagem retirada pela moderação: texto, imagem e gorjeta ficam ocultos (a conversa mantém-se)
    conteudo: m.retiradoEm ? null : m.conteudo,
    mediaUrl: m.retiradoEm ? null : urlMedia(m.mediaUrl),
    lido: m.lido,
    criadoEm: m.criadoEm.toISOString(),
    // Gorjeta: só o valor (nunca saldo nem comissão)
    ...(!m.retiradoEm && m.tipo === "gorjeta" && valorGorjeta != null ? { gorjeta: { valor: Number(valorGorjeta) } } : {}),
    ...(m.retiradoEm ? { retirada: true } : {}),
    // PR 21: mensagem prioritária (paga). Só existe nas mensagens marcadas; as outras mantêm o formato de sempre.
    ...(m.prioritaria ? { prioritaria: { valor: Number(m.valorPrioritaria), estado: estadoPrior?.get(m.id) ?? "pendente" } } : {}),
  };
}

/** Estado (pendente/respondida) das prioritárias de uma página de mensagens; sem prioritárias não faz nenhuma consulta. */
const estadosDaPagina = (ms: { m: typeof messagesTable.$inferSelect }[]) => estadoDasPrioritarias(ms.filter(({ m }) => m.prioritaria).map(({ m }) => m.id));

/**
 * Poll da conversa aberta: GET /conversations/:id/messages?depois=<id>[&limite=n] devolve, por ordem CRESCENTE, só as mensagens com id MAIOR que `depois`
 * (índice (conversation_id, id)). Pensado para ser barato: um poll sem novidades faz 1 consulta de acesso (participante e conta inativa juntos, na mesma
 * ordem de decisão 403 → 404 do GET normal) e 1 consulta de mensagens, além das 2 da autenticação; só quando há novidades calcula `podeEnviar`/`restricao`.
 * Nunca segura uma ligação do Pool à espera (sem transação, sem espera longa). O mapeamento é o das outras páginas (retiradas ocultas, gorjeta só com o valor).
 */
async function lerNovas(req: AuthRequest, res: Response, id: number): Promise<void> {
  const userId = req.userId!;
  // Acesso (a mesma decisão do GET normal, numa só consulta): não participante → 403; conta inativa → 404. SÓ depois se valida o cursor.
  const r = await db.execute(sql`SELECT
    EXISTS (SELECT 1 FROM conversation_participants WHERE conversation_id = ${id} AND utilizador_id = ${userId}) AS participa,
    EXISTS (SELECT 1 FROM conversation_participants cp JOIN users u ON u.id = cp.utilizador_id WHERE cp.conversation_id = ${id} AND NOT u.ativo) AS inativo`);
  const acesso = r.rows[0] as { participa: boolean; inativo: boolean } | undefined;
  if (!acesso?.participa) { res.status(403).json({ error: "Sem acesso a esta conversa" }); return; }
  if (acesso.inativo) { res.status(404).json({ error: "Conversa indisponível." }); return; }

  const { depois: depoisQ, antes: antesQ, limite: limiteQ } = req.query;
  if (antesQ !== undefined) { res.status(400).json({ error: "Usa «depois» ou «antes», não os dois." }); return; }
  if (typeof depoisQ !== "string" || !/^[1-9]\d{0,9}$/.test(depoisQ) || Number(depoisQ) > ID_MAX) { res.status(400).json({ error: "Cursor inválido." }); return; }
  const depois = Number(depoisQ);
  let limite = MENSAGENS_LIMITE_PADRAO;
  if (limiteQ !== undefined) {
    if (typeof limiteQ !== "string" || !/^[1-9]\d{0,9}$/.test(limiteQ)) { res.status(400).json({ error: "Limite inválido." }); return; }
    limite = Math.min(MENSAGENS_LIMITE_MAX, Number(limiteQ));
  }

  const linhas = await db.select({ m: messagesTable, u: usersTable, valorGorjeta: messageTipsTable.valor })
    .from(messagesTable)
    .innerJoin(usersTable, eq(messagesTable.autorId, usersTable.id))
    .leftJoin(messageTipsTable, eq(messageTipsTable.messageId, messagesTable.id))
    .where(and(eq(messagesTable.conversationId, id), gt(messagesTable.id, depois)))
    .orderBy(asc(messagesTable.id))
    .limit(limite + 1);
  res.setHeader("Cache-Control", "no-store");
  if (linhas.length === 0) { res.json({ messages: [], page: 1, hasMore: false }); return; }   // o caso comum: nada de novo, nada mais a calcular
  const hasMore = linhas.length > limite;
  const perm = await permissaoMensagem(userId, { conversationId: id });
  const estados = await estadosDaPagina(linhas);
  res.json({
    messages: (hasMore ? linhas.slice(0, limite) : linhas).map(({ m, u, valorGorjeta }) => formatarMensagem(m, u, valorGorjeta, estados)),
    page: 1,
    hasMore,   // há mais novas do que o limite: o cliente volta a pedir logo, a partir da última que recebeu
    podeEnviar: perm.pode,
    restricao: perm.estado === "regra" ? "regra" : perm.estado === "bloqueaste" ? "bloqueaste" : null,
  });
}

// Mensagens de uma conversa: as últimas `limite` (50 por omissão, máximo 100) ou, com `antes=<id>`, as `limite` anteriores a essa mensagem.
// Paginação por cursor = id da mensagem (único e monótono): mensagens novas nunca deslocam as páginas antigas.
router.get("/conversations/:id/messages", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }

  if (req.query.depois !== undefined) { await lerNovas(req, res, id); return; }   // poll da conversa aberta (ver acima)

  // IDOR: verificar que o utilizador é participante desta conversa
  if (!(await verificarParticipante(id, req.userId!))) {
    res.status(403).json({ error: "Sem acesso a esta conversa" });
    return;
  }
  if (await temParticipanteInativo(id)) { res.status(404).json({ error: "Conversa indisponível." }); return; }
  const perm = await permissaoMensagem(req.userId!, { conversationId: id });

  // Parâmetros de paginação (validados SÓ depois de todas as verificações de acesso acima)
  const { antes: antesQ, limite: limiteQ } = req.query;
  let antes: number | null = null;
  if (antesQ !== undefined) {
    if (typeof antesQ !== "string" || !/^[1-9]\d{0,9}$/.test(antesQ) || Number(antesQ) > ID_MAX) { res.status(400).json({ error: "Cursor inválido." }); return; }
    antes = Number(antesQ);
  }
  let limite = MENSAGENS_LIMITE_PADRAO;
  if (limiteQ !== undefined) {
    if (typeof limiteQ !== "string" || !/^[1-9]\d{0,9}$/.test(limiteQ)) { res.status(400).json({ error: "Limite inválido." }); return; }
    limite = Math.min(MENSAGENS_LIMITE_MAX, Number(limiteQ));
  }

  const linhas = await db.select({ m: messagesTable, u: usersTable, valorGorjeta: messageTipsTable.valor })
    .from(messagesTable)
    .innerJoin(usersTable, eq(messagesTable.autorId, usersTable.id))
    .leftJoin(messageTipsTable, eq(messageTipsTable.messageId, messagesTable.id))
    .where(antes === null ? eq(messagesTable.conversationId, id) : and(eq(messagesTable.conversationId, id), lt(messagesTable.id, antes)))
    .orderBy(desc(messagesTable.id))
    .limit(limite + 1);   // +1: sabe-se se há mais sem uma segunda consulta
  const hasMore = linhas.length > limite;
  const pagina = hasMore ? linhas.slice(0, limite) : linhas;
  const estados = await estadosDaPagina(pagina);

  res.json({
    messages: pagina.reverse().map(({ m, u, valorGorjeta }) => formatarMensagem(m, u, valorGorjeta, estados)),
    page: 1,
    hasMore,
    // Cursor para a página anterior (id da mensagem mais antiga devolvida); null quando já não há mais
    proximoCursor: hasMore ? pagina[0].m.id : null,
    // Sem pedido novo: o composer sabe se pode enviar. O bloqueio nunca é revelado a quem foi bloqueado (restricao null).
    podeEnviar: perm.pode,
    restricao: perm.estado === "regra" ? "regra" : perm.estado === "bloqueaste" ? "bloqueaste" : null,
  });
});

// Marcar como lidas as mensagens recebidas numa conversa
router.patch("/conversations/:id/read", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }

  if (!(await verificarParticipante(id, req.userId!))) {
    res.status(403).json({ error: "Sem acesso a esta conversa" });
    return;
  }

  await db.update(messagesTable)
    .set({ lido: true })
    .where(and(
      eq(messagesTable.conversationId, id),
      eq(messagesTable.lido, false),
      sql`${messagesTable.autorId} != ${req.userId!}`,
    ));

  res.json({ ok: true });
});

// Enviar mensagem
/**
 * Reenvio seguro de mensagens: o cliente gera um identificador por mensagem (cabeçalho `Idempotency-Key`, 8–64 letras, números, «-» e «_»).
 * Se o pedido chega duas vezes (a ligação caiu depois de o servidor gravar e o cliente reenvia), a segunda devolve a MESMA mensagem (200) em vez de criar outra.
 * Sem migração: memória do processo, 15 minutos, no máximo 5000 entradas. O cliente confirma também pela conversa (mensagens novas), por isso um reinício do servidor
 * no meio não duplica. Sem o cabeçalho nada muda.
 */
const ENVIOS_RECENTES = new Map<string, { em: number; corpo?: unknown }>();
const VALIDADE_ENVIO_MS = 15 * 60_000;
const MAX_ENVIOS_RECENTES = 5000;
const idempotenciaEnvio: RequestHandler = (req, res, next) => {
  const chave = req.header("idempotency-key");
  if (!chave || !/^[A-Za-z0-9_-]{8,64}$/.test(chave)) { next(); return; }
  const agora = Date.now();
  if (ENVIOS_RECENTES.size >= MAX_ENVIOS_RECENTES) for (const [k, v] of ENVIOS_RECENTES) { if (agora - v.em > VALIDADE_ENVIO_MS || ENVIOS_RECENTES.size >= MAX_ENVIOS_RECENTES) ENVIOS_RECENTES.delete(k); else break; }
  const k = `${(req as AuthRequest).userId}:${req.params.id}:${chave}`;
  const antes = ENVIOS_RECENTES.get(k);
  if (antes && agora - antes.em <= VALIDADE_ENVIO_MS) {
    if (antes.corpo) { res.status(200).json(antes.corpo); return; }
    res.status(409).json({ error: "A mensagem já está a ser enviada.", codigo: "envio_em_curso" }); return;
  }
  const entrada: { em: number; corpo?: unknown } = { em: agora };
  ENVIOS_RECENTES.set(k, entrada);
  const json = res.json.bind(res);
  (res as any).json = (corpo: unknown) => { if (res.statusCode === 201) entrada.corpo = corpo; else ENVIOS_RECENTES.delete(k); return json(corpo); };
  res.on("close", () => { if (!entrada.corpo) ENVIOS_RECENTES.delete(k); });
  next();
};

router.post("/conversations/:id/messages", requireAuth, idempotenciaEnvio, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }

  // IDOR: verificar que o utilizador é participante desta conversa
  if (!(await verificarParticipante(id, req.userId!))) {
    res.status(403).json({ error: "Sem acesso a esta conversa" });
    return;
  }
  if (await temParticipanteInativo(id)) { res.status(404).json({ error: "Conversa indisponível." }); return; }

  // Bloqueio e regra de quem pode escrever (avaliados a cada envio; o histórico não é afetado)
  const perm = await permissaoMensagem(req.userId!, { conversationId: id });
  if (perm.estado === "fui_bloqueado") { res.status(404).json({ error: "Conversa indisponível." }); return; } // igual à conta inativa
  if (perm.estado === "bloqueaste") { res.status(403).json({ error: TEXTO_BLOQUEASTE, codigo: "bloqueaste" }); return; }
  if (perm.estado === "regra") { res.status(403).json({ error: textoRegra(perm), codigo: "mensagens_restritas", regra: perm.regra }); return; }

  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Input inválido", detalhes: parsed.error.flatten().fieldErrors });
    return;
  }
  const { tipo, conteudo, mediaUrl } = parsed.data;
  // Mensagem de texto vazia (em falta, «» ou só espaços/quebras de linha): recusada. A imagem aceita legenda vazia.
  if (tipo === "texto" && !(conteudo ?? "").trim()) { res.status(400).json({ error: "A mensagem não pode estar vazia." }); return; }

  // Imagem: exige mediaUrl; qualquer outro tipo não aceita mediaUrl.
  let mediaGuardada: string | null = null;
  if (tipo === "imagem") {
    if (!mediaUrl) { res.status(400).json({ error: "A imagem é obrigatória." }); return; }
    const canonico = urlImagemMensagem(mediaUrl, req.userId!);
    if (!canonico) { res.status(400).json({ error: "Imagem inválida." }); return; }
    const estado = await verificarImagemMensagem(canonico);
    if (estado === "grande") { res.status(400).json({ error: "A imagem excede o limite de 10 MB." }); return; }
    if (estado !== "ok") { res.status(400).json({ error: "Imagem inválida ou indisponível." }); return; }
    mediaGuardada = canonico;
  } else if (mediaUrl !== undefined) {
    res.status(400).json({ error: "Este tipo de mensagem não aceita imagem." });
    return;
  }

  const [msg] = await db.insert(messagesTable).values({
    conversationId: id,
    autorId: req.userId!,
    tipo,
    conteudo: conteudo ?? null,
    mediaUrl: mediaGuardada,
  }).returning();

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.userId!));

  res.status(201).json({
    id: msg.id,
    autorId: msg.autorId,
    autor: { id: user.id, username: user.username, nomeExibicao: user.nomeExibicao, avatarUrl: urlMedia(user.avatarUrl), verificado: user.verificado, tipoConta: user.tipoConta, estaASeguir: false, segueVoce: false, totalSeguidores: 0 },
    tipo: msg.tipo,
    conteudo: msg.conteudo,
    mediaUrl: urlMedia(msg.mediaUrl),
    lido: msg.lido,
    criadoEm: msg.criadoEm.toISOString(),
  });
});

/**
 * POST /api/conversations/:id/gorjeta  { valor: inteiro (50 a 100 000 Kz), mensagem?: ≤ 255, chave: 16-64 [A-Za-z0-9_-] }
 * Gorjeta a um criador dentro da conversa: debita a carteira do remetente, credita os ganhos do criador menos a comissão e cria uma
 * mensagem tipo 'gorjeta'. Atómica e idempotente (mesma chave = mesma mensagem, 200; outro pedido com a chave = 409). Ver lib/gorjetaMensagem.ts.
 */
router.post("/conversations/:id/gorjeta", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const remetenteId = req.userId!;

  if (!(await verificarParticipante(id, remetenteId))) { res.status(403).json({ error: "Sem acesso a esta conversa" }); return; }
  if (await temParticipanteInativo(id)) { res.status(404).json({ error: "Conversa indisponível." }); return; }

  // Bloqueio, regra, admin, auto-gorjeta e destinatário (os mesmos códigos e textos do envio de mensagens)
  const perm = await permissaoMensagem(remetenteId, { conversationId: id });
  const erroPerm = erroDePermissaoGorjeta(perm, remetenteId);
  if (erroPerm) { res.status(erroPerm.httpStatus).json({ error: erroPerm.message, ...(erroPerm.codigo ? { codigo: erroPerm.codigo } : {}), ...(erroPerm.extra ?? {}) }); return; }

  const b = (req.body ?? {}) as Record<string, unknown>;
  const { valor, mensagem, chave } = b;
  if (typeof valor !== "number" || !Number.isFinite(valor) || !Number.isInteger(valor)) { res.status(400).json({ error: "O valor da gorjeta tem de ser um número inteiro de Kz.", codigo: "valor_invalido" }); return; }
  if (valor < GORJETA_MENSAGEM.MIN_KZ) { res.status(400).json({ error: `O valor mínimo da gorjeta é ${formatarKz(GORJETA_MENSAGEM.MIN_KZ)} Kz.`, codigo: "valor_invalido" }); return; }
  if (valor > GORJETA_MENSAGEM.MAX_KZ) { res.status(400).json({ error: `O valor máximo por gorjeta é ${formatarKz(GORJETA_MENSAGEM.MAX_KZ)} Kz.`, codigo: "valor_invalido" }); return; }
  if (typeof chave !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(chave)) { res.status(400).json({ error: "Chave de idempotência inválida.", codigo: "chave_invalida" }); return; }
  if (mensagem !== undefined && mensagem !== null && typeof mensagem !== "string") { res.status(400).json({ error: "Mensagem inválida." }); return; }
  const texto = typeof mensagem === "string" ? mensagem.trim() : "";
  if (texto.length > GORJETA_MENSAGEM.MENSAGEM_MAX) { res.status(400).json({ error: `A mensagem da gorjeta pode ter no máximo ${GORJETA_MENSAGEM.MENSAGEM_MAX} caracteres.` }); return; }

  try {
    const r = await enviarGorjetaMensagem({ remetenteId, destinatarioId: perm.destinatarioId!, conversationId: id, valor, mensagem: texto || null, chave });
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, remetenteId));
    res.status(r.criada ? 201 : 200).json({
      id: r.mensagem.id,
      autorId: r.mensagem.autorId,
      autor: { id: user.id, username: user.username, nomeExibicao: user.nomeExibicao, avatarUrl: urlMedia(user.avatarUrl), verificado: user.verificado, tipoConta: user.tipoConta, estaASeguir: false, segueVoce: false, totalSeguidores: 0 },
      tipo: r.mensagem.tipo,
      conteudo: r.mensagem.conteudo,
      mediaUrl: null,
      lido: r.mensagem.lido,
      criadoEm: r.mensagem.criadoEm.toISOString(),
      gorjeta: { valor: r.valor },
    });
  } catch (err) {
    if (err instanceof GorjetaErro) { res.status(err.httpStatus).json({ error: err.message, ...(err.codigo ? { codigo: err.codigo } : {}), ...(err.extra ?? {}) }); return; }
    if (err instanceof CommissionNotConfiguredError) {
      req.log?.error({ motivo: err.motivo }, "Comissão não configurada: gorjeta recusada, nada foi cobrado");
      res.status(503).json({ error: err.message });
      return;
    }
    req.log?.error({ err }, "Gorjeta em mensagem: erro");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * POST /api/conversations/:id/denunciar  { mensagemId, motivo, descricao? }
 * Denuncia uma mensagem do OUTRO participante. Só participantes; a mensagem tem de ser da conversa; nunca as tuas. Mesmo limitador (10/h) e
 * mesma unicidade por denunciante que as outras denúncias. Congela a prova: a mensagem, até 20 antes e 20 depois (dos dois lados) e cópias
 * privadas das imagens (provas/<denúncia>/…). Se a cópia falhar a denúncia cria-se na mesma (copiaEstado 'falhou' no snapshot).
 * Motivo 'menor': urgente, alerta os admins e a mensagem é retirada (escondida, nunca apagada) até haver decisão.
 */
router.post("/conversations/:id/denunciar", requireAuth, limiteUtilizador, validate(denunciaMensagemSchema), async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  const reporterId = req.userId!;
  const { mensagemId, motivo, descricao } = req.body as { mensagemId: number; motivo: string; descricao?: string };

  if (!(await verificarParticipante(id, reporterId))) { res.status(403).json({ error: "Sem acesso a esta conversa" }); return; }

  const [m] = await db.select({ id: messagesTable.id, autorId: messagesTable.autorId, retiradoEm: messagesTable.retiradoEm }).from(messagesTable)
    .where(and(eq(messagesTable.id, mensagemId), eq(messagesTable.conversationId, id))).limit(1);
  if (!m) { res.status(404).json({ error: "Mensagem não encontrada." }); return; }
  if (m.autorId === reporterId) { res.status(400).json({ error: "Não podes denunciar o teu próprio conteúdo." }); return; }
  if (m.retiradoEm) { res.status(404).json({ error: "Conteúdo indisponível." }); return; }
  // Verificações baratas ANTES de copiar imagens (a transação repete-as com a linha bloqueada)
  const [jaDenunciou] = await db.select({ id: reportsTable.id }).from(reportsTable)
    .where(and(eq(reportsTable.reporterId, reporterId), eq(reportsTable.targetType, "mensagem"), eq(reportsTable.targetId, m.id))).limit(1);
  if (jaDenunciou) { res.status(409).json({ error: "Já denunciaste este conteúdo." }); return; }

  const [{ id: reportId }] = (await db.execute(sql`SELECT nextval(pg_get_serial_sequence('reports', 'id'))::int AS id`)).rows as { id: number }[];
  const prova = await prepararProvaMensagem({ conversationId: id, mensagemId: m.id, donoId: m.autorId, reportId });
  try {
    const r = await criarDenuncia({
      reporterId, targetType: "mensagem", targetId: m.id, reason: motivo, description: descricao, autoRetirar: true,
      reportId, snapshotPronto: prova.snapshot,
    });
    res.status(201).json({ id: r.id, retiradoTemporariamente: r.retiradoAuto });
  } catch (err) {
    await apagarCopiasDeProva(prova.copias); // a denúncia não foi criada: não ficam cópias órfãs
    tratarErro(err, res, req.log);
  }
});

export default router;
