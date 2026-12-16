import { Router, type Response } from "express";
import { eq, sql } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { CommissionNotConfiguredError } from "../lib/commission";
import { GorjetaErro } from "../lib/gorjetaMensagem";
import { permissaoMensagem } from "../lib/permissaoMensagem";
import { urlMedia } from "../lib/storage";
import {
  ERRO_DESLIGADA, MENSAGEM_PRIORITARIA, enviarMensagemPrioritaria, erroDePreco, funcionalidadeAtiva,
} from "../lib/mensagemPrioritaria";

/**
 * PR 21 — Mensagens prioritárias (pay-to-read): rotas novas. Com o interruptor global DESLIGADO (platform_settings.mensagens_prioritarias_ativo) todas respondem 403 e nada muda.
 *   GET  /users/me/mensagens-prioritarias         a criadora lê a sua definição
 *   PUT  /users/me/mensagens-prioritarias         a criadora (VERIFICADA) liga/desliga e define o preço
 *   GET  /users/:username/mensagem-prioritaria    leitura pública: o preço só aparece se a funcionalidade global E a da criadora estão ligadas
 *   POST /users/:username/mensagem-prioritaria    o fã paga e envia UMA mensagem de texto (idempotente por `chave`)
 *   GET  /mensagens-prioritarias/pendentes        a criadora vê as prioritárias por responder (a caixa de entrada mostra-as primeiro)
 * O dinheiro é o das gorjetas em conversas: ver lib/mensagemPrioritaria.ts.
 */
const router = Router();

const CHAVE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const limites = () => ({ minimo: MENSAGEM_PRIORITARIA.PRECO_MIN_KZ, maximo: MENSAGEM_PRIORITARIA.PRECO_MAX_KZ, textoMax: MENSAGEM_PRIORITARIA.TEXTO_MAX });

function responderErro(req: AuthRequest, res: Response, err: unknown): void {
  if (err instanceof GorjetaErro) { res.status(err.httpStatus).json({ error: err.message, ...(err.codigo ? { codigo: err.codigo } : {}), ...(err.extra ?? {}) }); return; }
  if (err instanceof CommissionNotConfiguredError) {
    req.log?.error({ motivo: err.motivo }, "Comissão não configurada: mensagem prioritária recusada, nada foi cobrado");
    res.status(503).json({ error: err.message });
    return;
  }
  req.log?.error({ err }, "Mensagens prioritárias: erro");
  res.status(500).json({ error: "Erro interno." });
}

/** A conta é uma criadora verificada e ativa (a única que pode ligar a funcionalidade). */
async function lerCriadoraVerificada(userId: number) {
  const [u] = await db.select({
    tipoConta: usersTable.tipoConta, verificado: usersTable.verificado, ativo: usersTable.ativo, role: usersTable.role,
    ligado: usersTable.mensagensPrioritariasAtivo, preco: usersTable.precoMensagemPrioritaria,
  }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  return u && u.tipoConta === "criador" && u.verificado && u.ativo ? u : null;
}

router.get("/users/me/mensagens-prioritarias", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await funcionalidadeAtiva())) throw ERRO_DESLIGADA();
    const u = await lerCriadoraVerificada(req.userId!);
    if (!u) throw new GorjetaErro("Só as criadoras verificadas podem ter mensagens prioritárias.", 403, "so_criadoras_verificadas");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ativo: u.ligado, preco: u.preco === null ? null : Number(u.preco), ...limites() });
  } catch (err) { responderErro(req, res, err); }
});

router.put("/users/me/mensagens-prioritarias", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await funcionalidadeAtiva())) throw ERRO_DESLIGADA();
    const u = await lerCriadoraVerificada(req.userId!);
    if (!u) throw new GorjetaErro("Só as criadoras verificadas podem ter mensagens prioritárias.", 403, "so_criadoras_verificadas");
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.ativo !== "boolean") { res.status(400).json({ error: "Indica se as mensagens prioritárias ficam ligadas ou desligadas.", codigo: "ativo_invalido" }); return; }
    let preco: number | null = u.preco === null ? null : Number(u.preco);
    if (b.preco !== undefined && b.preco !== null) {
      const e = erroDePreco(b.preco);
      if (e) { res.status(400).json({ error: e, codigo: "preco_invalido", ...limites() }); return; }
      preco = b.preco as number;
    }
    if (b.ativo && preco === null) { res.status(400).json({ error: "Define o preço para ligar as mensagens prioritárias.", codigo: "preco_invalido", ...limites() }); return; }
    await db.update(usersTable).set({ mensagensPrioritariasAtivo: b.ativo, precoMensagemPrioritaria: preco === null ? null : String(preco) }).where(eq(usersTable.id, req.userId!));
    res.setHeader("Cache-Control", "no-store");
    res.json({ ativo: b.ativo, preco, ...limites() });
  } catch (err) { responderErro(req, res, err); }
});

/** Resolve a criadora pelo @username (sem distinguir maiúsculas). */
async function criadoraPorUsername(username: string) {
  const [u] = await db.select({
    id: usersTable.id, tipoConta: usersTable.tipoConta, verificado: usersTable.verificado, ativo: usersTable.ativo, role: usersTable.role,
    ligado: usersTable.mensagensPrioritariasAtivo, preco: usersTable.precoMensagemPrioritaria,
  }).from(usersTable).where(eq(usersTable.username, username.toLowerCase())).limit(1);
  return u ?? null;
}

router.get("/users/:username/mensagem-prioritaria", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await funcionalidadeAtiva())) throw ERRO_DESLIGADA();
    const alvo = await criadoraPorUsername(String(req.params["username"] ?? ""));
    if (!alvo || !alvo.ativo) { res.status(404).json({ error: "Utilizador não encontrado." }); return; }
    res.setHeader("Cache-Control", "no-store");
    const indisponivel = { disponivel: false as const };
    // Sem preço nem pistas quando: não é criadora verificada, a opção está desligada, é a própria, é administração, ou há bloqueio (em qualquer sentido)
    if (alvo.tipoConta !== "criador" || !alvo.verificado || !alvo.ligado || alvo.preco === null || alvo.id === req.userId || ["admin", "superadmin"].includes(alvo.role)) { res.json(indisponivel); return; }
    const conv = (await db.execute(sql`
      SELECT c.id FROM conversations c
      JOIN conversation_participants a ON a.conversation_id = c.id AND a.utilizador_id = ${req.userId!}
      JOIN conversation_participants b ON b.conversation_id = c.id AND b.utilizador_id = ${alvo.id}
      WHERE c.tipo = 'privada' ORDER BY c.id LIMIT 1`)).rows[0] as { id: number } | undefined;
    const perm = await permissaoMensagem(req.userId!, { destinatarioId: alvo.id, conversationId: conv?.id ?? null });
    if (perm.estado === "fui_bloqueado" || perm.estado === "bloqueaste") { res.json(indisponivel); return; }
    const pendente = conv ? (await db.execute(sql`SELECT 1 FROM messages m WHERE m.conversation_id = ${conv.id} AND m.prioritaria AND m.autor_id = ${req.userId!}
      AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.conversation_id = m.conversation_id AND r.autor_id = ${alvo.id} AND r.id > m.id) LIMIT 1`)).rows.length > 0 : false;
    res.json({ disponivel: true, preco: Number(alvo.preco), textoMax: MENSAGEM_PRIORITARIA.TEXTO_MAX, podeEscreverGratis: perm.pode, pendente, ...(conv ? { conversationId: conv.id } : {}) });
  } catch (err) { responderErro(req, res, err); }
});

router.post("/users/:username/mensagem-prioritaria", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await funcionalidadeAtiva())) throw ERRO_DESLIGADA();
    const alvo = await criadoraPorUsername(String(req.params["username"] ?? ""));
    // Criadora inexistente ou inativa: igual (nunca se revela mais); o resto das regras valida-se SOB LOCK dentro da transação
    if (!alvo || !alvo.ativo) { res.status(404).json({ error: "Utilizador não encontrado." }); return; }
    const b = (req.body ?? {}) as Record<string, unknown>;
    const { valor, conteudo, chave } = b;
    if (typeof chave !== "string" || !CHAVE_RE.test(chave)) { res.status(400).json({ error: "Chave de idempotência inválida.", codigo: "chave_invalida" }); return; }
    if (typeof conteudo !== "string") { res.status(400).json({ error: "Escreve a mensagem.", codigo: "texto_invalido" }); return; }
    const texto = conteudo.trim();
    if (!texto) { res.status(400).json({ error: "A mensagem não pode estar vazia.", codigo: "texto_invalido" }); return; }
    if ([...texto].length > MENSAGEM_PRIORITARIA.TEXTO_MAX) { res.status(400).json({ error: `A mensagem pode ter no máximo ${MENSAGEM_PRIORITARIA.TEXTO_MAX} caracteres.`, codigo: "texto_invalido" }); return; }
    if (typeof valor !== "number" || !Number.isFinite(valor) || !Number.isInteger(valor)) { res.status(400).json({ error: "O valor tem de ser um número inteiro de Kz.", codigo: "valor_invalido" }); return; }
    const r = await enviarMensagemPrioritaria({ remetenteId: req.userId!, destinatarioId: alvo.id, texto, valor, chave, ip: req.ip ?? null });
    const [eu] = await db.select().from(usersTable).where(eq(usersTable.id, req.userId!));
    res.status(r.criada ? 201 : 200).json({
      id: r.mensagem.id,
      conversationId: r.conversationId,
      autorId: r.mensagem.autorId,
      autor: { id: eu.id, username: eu.username, nomeExibicao: eu.nomeExibicao, avatarUrl: urlMedia(eu.avatarUrl), verificado: eu.verificado, tipoConta: eu.tipoConta, estaASeguir: false, segueVoce: false, totalSeguidores: 0 },
      tipo: r.mensagem.tipo,
      conteudo: r.mensagem.conteudo,
      mediaUrl: null,
      lido: r.mensagem.lido,
      criadoEm: r.mensagem.criadoEm.toISOString(),
      prioritaria: { valor: r.valor, estado: "pendente" },
    });
  } catch (err) { responderErro(req, res, err); }
});

router.get("/mensagens-prioritarias/pendentes", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    if (!(await funcionalidadeAtiva())) throw ERRO_DESLIGADA();
    const u = await lerCriadoraVerificada(req.userId!);
    if (!u) throw new GorjetaErro("Só as criadoras verificadas podem ter mensagens prioritárias.", 403, "so_criadoras_verificadas");
    const linhas = await db.execute(sql`
      SELECT m.id AS mensagem_id, m.conversation_id, m.valor_prioritaria::float AS valor, (m.valor_prioritaria - p.comissao)::float AS liquido, m.criado_em,
             s.id AS s_id, s.username, s.nome_exibicao, s.avatar_url, s.verificado
      FROM messages m
      JOIN conversation_participants me ON me.conversation_id = m.conversation_id AND me.utilizador_id = ${req.userId!}
      JOIN purchases p ON p.id = m.compra_prioritaria_id
      JOIN users s ON s.id = m.autor_id
      WHERE m.prioritaria AND m.autor_id <> ${req.userId!} AND s.ativo
        AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.conversation_id = m.conversation_id AND r.autor_id = ${req.userId!} AND r.id > m.id)
      ORDER BY m.id DESC LIMIT 100`);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      pendentes: (linhas.rows as Record<string, unknown>[]).map((l) => ({
        mensagemId: Number(l.mensagem_id), conversationId: Number(l.conversation_id), valor: Number(l.valor), liquido: Number(l.liquido), criadoEm: new Date(l.criado_em as Date).toISOString(),
        remetente: { id: Number(l.s_id), username: String(l.username), nomeExibicao: l.nome_exibicao as string | null, avatarUrl: urlMedia((l.avatar_url as string | null) ?? null), verificado: !!l.verificado },
      })),
    });
  } catch (err) { responderErro(req, res, err); }
});

export default router;
