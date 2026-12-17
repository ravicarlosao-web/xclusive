import { Router } from "express";
import { db, postsTable, postMediaTable, likesTable, savedPostsTable, commentsTable, usersTable, followsTable, subscriptionsTable, purchasesTable, notificationsTable } from "@workspace/db";
import { eq, and, sql, desc, inArray } from "drizzle-orm";
import { z } from "zod/v4";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { validate } from "../lib/validate";
import { eliminarPost, eliminarComentario, responderErroEliminacao } from "../lib/provaProtegida";
import { temAcessoExclusivo } from "../lib/exclusiveAccess";
import { resolveMediaUrl, urlMedia, urlMediaPropria } from "../lib/storage";
import { postVisivel, commentVisivel } from "../lib/takedown";
import {
  lerVisualizador, postVisivelPara, bloqueadoMais18, CODIGO_CONTEUDO_MAIS18, MSG_CONTEUDO_MAIS18,
  lerMarcacaoMais18, MSG_MAIS18_INVALIDO,
} from "../lib/conteudoMais18";
import { postsComInfracaoAtiva } from "../lib/infracoesMais18";
import { getCommissionRate, CommissionNotConfiguredError } from "../lib/commission";
import { bloquearUtilizadores, comissaoParaCobranca } from "../lib/bloqueioSaldo";
import { lerFeed, lerFiltro, lerCursor } from "../lib/feed";
import { bloqueadoEntre } from "../lib/permissaoMensagem";
import { erroSeguro } from "../lib/erroSeguro";
import { criarEnquete, validarNovaEnquete, lerEnquetesEmLote, votar, EnqueteErro, MSG_ENQUETE } from "../lib/enquetes";
import {
  COLAB, ColabErro, ERRO_DESLIGADA as ERRO_COLAB_DESLIGADA, bloquearAutora, postAindaPublicado, MSG_PERCENTAGEM, bloquearColabAtiva, colabAtivo, colabAtivaDoPost, criarConvite, eParceiraAtiva, erroDeTipoDeAcesso,
  lerColaboracoesDePosts, percentagemValida, registarVendaColab, resumoCriadora, verificarParceira,
} from "../lib/colab";

const createPostSchema = z.object({
  legenda: z.string().max(2200).optional(),
  localizacao: z.string().max(100).optional(),
  tipo: z.enum(["imagem", "video", "carrossel", "texto"]).optional(),
  media: z
    .array(z.object({ url: z.url(), tipo: z.enum(["imagem", "video"]).optional() }))
    .max(10)
    .optional(),
  exclusivo: z.boolean().optional(),
  precoDesbloqueio: z.number().min(0).max(10_000_000).optional(),
  // Marcação +18: boolean estrito. Pode faltar só num post sem media (texto); com media é obrigatória (verificado no handler).
  mais18: z.boolean({ error: "O campo mais18 é obrigatório e tem de ser verdadeiro ou falso." }).optional(),
  // Enquete (post de texto com pergunta e 2 a 4 opções): validada em lib/enquetes.ts.
  enquete: z.unknown().optional(),
  // PR 23 (Colab): convida outra criadora a dividir esta publicação (fica retida até ela aceitar). Só com platform_settings.colab_ativo ligado; a percentagem é a da PARCEIRA (10 a 90, passos de 5; 50 por omissão).
  colab: z.object({ parceira: z.string().min(1).max(60), percentagem: z.number().optional() }).strict().optional(),
}).refine(
  data => data.tipo === 'texto' ? (data.legenda && data.legenda.trim().length > 0) : true,
  { message: 'Posts de texto precisam de conteúdo na legenda.' }
);

const createCommentSchema = z.object({
  texto: z.string().min(1, "Texto é obrigatório").max(2200),
  comentarioPaiId: z.number().int().positive().optional(),
});

const router = Router();

/** Erros de pagamento lançados dentro de transações. */
class PaymentError extends Error {
  constructor(msg: string, public readonly httpStatus: number) {
    super(msg);
    this.name = "PaymentError";
  }
}

// Feed
router.get("/feed", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  const page = Math.min(1000, Math.max(1, parseInt(String(req.query.page || "1")) || 1));
  const limit = Math.min(20, Math.max(1, parseInt(String(req.query.limit || "12")) || 12));
  // Separador: tudo (por omissão, como antes) | seguindo | para-ti | em-alta. Uma só chamada por separador.
  const filtro = lerFiltro(req.query.filtro);
  if (!filtro) { res.status(400).json({ error: "Filtro inválido." }); return; }
  // Cursor (paginação estável, ver lib/feed.ts): opcional; sem ele o comportamento é o de sempre (page/limit).
  const cursor = lerCursor(req.query.cursor, filtro);
  if (cursor === "invalido") { res.status(400).json({ error: "Cursor inválido." }); return; }
  try {
    res.json(await lerFeed({ userId, filtro, page, limit, cursor }));
  } catch (err) {
    req.log?.error(erroSeguro(err), "Erro ao carregar o feed");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Criar post (apenas criadores)
router.post("/posts", requireAuth, validate(createPostSchema), async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;

  const [author] = await db.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado }).from(usersTable).where(eq(usersTable.id, userId));
  if (!author || author.tipoConta !== 'criador') {
    res.status(403).json({ error: 'Apenas criadores podem publicar conteúdo.' });
    return;
  }
  if (!author.verificado) {
    res.status(403).json({ error: 'A tua conta de criador ainda está pendente de aprovação. Aguarda a revisão do administrador antes de publicares.' });
    return;
  }

  const { legenda, localizacao, tipo, media, exclusivo, precoDesbloqueio } = req.body;

  // PR 23 (Colab): as validações do convite correm ANTES de qualquer escrita (interruptor, percentagem, tipo de acesso, parceira). Sem `colab` nada disto corre.
  const pedidoColab = req.body.colab as { parceira: string; percentagem?: number } | undefined;
  const pctColab = pedidoColab?.percentagem ?? COLAB.PCT_OMISSAO;
  let parceiraColab: Awaited<ReturnType<typeof verificarParceira>>["parceira"];
  const responderColab = (e: unknown): boolean => {
    if (!(e instanceof ColabErro)) return false;
    res.status(e.httpStatus).json({ error: e.message, ...(e.codigo ? { codigo: e.codigo } : {}), ...(e.extra ?? {}) });
    return true;
  };
  if (pedidoColab) {
    try {
      if (!(await colabAtivo())) throw ERRO_COLAB_DESLIGADA();
      if (!percentagemValida(pctColab)) throw new ColabErro(MSG_PERCENTAGEM, 400, "percentagem_invalida");
      const eTipo = erroDeTipoDeAcesso({ exclusivo, precoDesbloqueio, enquete: req.body.enquete !== undefined });
      if (eTipo) throw eTipo;
      const el = await verificarParceira(db, userId, pedidoColab.parceira);
      if (!el.ok) throw el.erro;
      parceiraColab = el.parceira;
    } catch (e) { if (responderColab(e)) return; throw e; }
  }
  // Enquete: sempre texto, gratuita e sem ficheiros; sem pergunta +18 (grava false).
  let novaEnquete: ReturnType<typeof validarNovaEnquete> | null = null;
  if (req.body.enquete !== undefined) {
    if (tipo !== undefined && tipo !== "texto") { res.status(400).json({ error: MSG_ENQUETE.soTexto }); return; }
    if (Array.isArray(media) && media.length > 0) { res.status(400).json({ error: MSG_ENQUETE.semMedia }); return; }
    if (exclusivo === true || (precoDesbloqueio !== undefined && precoDesbloqueio !== 0)) { res.status(400).json({ error: MSG_ENQUETE.gratuita }); return; }
    if (typeof legenda !== "string" || legenda.trim().length === 0) { res.status(400).json({ error: MSG_ENQUETE.pergunta }); return; }
    novaEnquete = validarNovaEnquete(req.body.enquete);
    if (!novaEnquete.ok) { res.status(400).json({ error: novaEnquete.erro }); return; }
  }
  // Com media a marcação +18 é obrigatória (como sempre); num post só de texto pode faltar e fica false.
  const temMedia = Array.isArray(media) && media.length > 0;
  const marcacao = req.body.enquete !== undefined || (req.body.mais18 === undefined && !temMedia) ? { ok: true as const, mais18: false } : lerMarcacaoMais18(req.body.mais18);
  if (!marcacao.ok) { res.status(400).json({ error: MSG_MAIS18_INVALIDO }); return; }

  // Média paga: o upload devolve "private://paid/<autorId>/<ficheiro>"; guardamos só a chave.
  // Posts exclusivos só aceitam ficheiros privados do próprio autor; posts gratuitos nunca.
  const PRIVATE_SCHEME = "private://";
  const ownPrefix = `paid/${userId}/`;
  const mediaToStore: { url: string; tipo?: "imagem" | "video" }[] = [];
  for (const m of (media ?? []) as { url: string; tipo?: "imagem" | "video" }[]) {
    if (m.url.startsWith(PRIVATE_SCHEME)) {
      const key = m.url.slice(PRIVATE_SCHEME.length);
      if (!exclusivo || !key.startsWith(ownPrefix) || key.includes("..") || key.includes("?") || key.includes("#")) {
        res.status(400).json({ error: "Ficheiro privado inválido para este post." });
        return;
      }
      mediaToStore.push({ ...m, url: key });
    } else {
      if (exclusivo) {
        res.status(400).json({ error: "Os ficheiros de um post exclusivo têm de ser enviados como privados. Atualiza a página e tenta novamente." });
        return;
      }
      // Só ficheiros que o próprio autor enviou pelo /upload (nosso CDN, users/<id>/media/<uuid>.<ext>)
      const urlValido = urlMediaPropria(m.url, userId);
      if (!urlValido) {
        res.status(400).json({ error: "Média inválida: só são aceites ficheiros enviados por ti através da plataforma." });
        return;
      }
      mediaToStore.push({ ...m, url: urlValido });
    }
  }

  // Reenvio seguro: se a rede falhou DEPOIS de o servidor criar o post, o cliente repete o pedido (cabeçalho `X-Reenvio: 1`) com os mesmos ficheiros já enviados.
  // Cada ficheiro enviado tem um URL/chave único, por isso um post PRÓPRIO que já usa um deles é a mesma publicação: devolve-a (200) em vez de criar outra.
  // Só com o cabeçalho: sem ele o comportamento é o de sempre (um mesmo ficheiro pode ser usado por mais de um post).
  if (req.header("x-reenvio") === "1" && mediaToStore.length > 0) {
    const [ja] = await db.select({ id: postsTable.id }).from(postMediaTable)
      .innerJoin(postsTable, eq(postsTable.id, postMediaTable.postId))
      .where(and(eq(postsTable.autorId, userId), inArray(postMediaTable.url, mediaToStore.map((m) => m.url)))).limit(1);
    if (ja) {
      const [existente] = await db.select().from(postsTable).where(eq(postsTable.id, ja.id)).limit(1);
      if (existente) { res.status(200).json(await formatPost(existente, userId)); return; }
    }
  }

  let post: typeof postsTable.$inferSelect;
  let colabCriada: Awaited<ReturnType<typeof criarConvite>> | null = null;
  if (pedidoColab && parceiraColab) {
    // Publicação RETIDA + média + convite + notificação à parceira, tudo numa transação: nunca fica uma publicação retida sem convite (nem um convite sem publicação).
    try {
      const r = await db.transaction(async (tx) => {
        await bloquearAutora(tx, userId);   // ANTES de inserir a publicação (ver colab.ts)
        const [p] = await tx.insert(postsTable).values({
          autorId: userId, legenda: legenda || null, localizacao: localizacao || null, tipo: tipo || "imagem", exclusivo: exclusivo || false, mais18: marcacao.mais18,
          precoDesbloqueio: precoDesbloqueio ? String(precoDesbloqueio) : null, estado: "retido",
        }).returning();
        for (let i = 0; i < mediaToStore.length; i++) await tx.insert(postMediaTable).values({ postId: p.id, url: mediaToStore[i].url, tipo: mediaToStore[i].tipo || "imagem", ordem: i });
        const c = await criarConvite(tx, { postId: p.id, autoraId: userId, parceiraId: parceiraColab!.id, percentagem: pctColab });
        return { p, c };
      });
      post = r.p; colabCriada = r.c;
    } catch (e) {
      if (responderColab(e)) return;
      req.log?.error(erroSeguro(e), "Erro ao criar a publicação em colaboração");
      res.status(500).json({ error: "Erro interno." });
      return;
    }
  } else if (novaEnquete && novaEnquete.ok) {
    const valor = novaEnquete.valor;
    try {
      post = await db.transaction(async (tx) => {
        const [p] = await tx.insert(postsTable).values({ autorId: userId, legenda: String(legenda).trim(), localizacao: localizacao || null, tipo: "texto", exclusivo: false, mais18: false }).returning();
        await criarEnquete(tx, p.id, valor);
        return p;
      });
    } catch (err) {
      req.log?.error(erroSeguro(err), "Erro ao criar a enquete");
      res.status(500).json({ error: "Erro interno." });
      return;
    }
  } else {
    [post] = await db.insert(postsTable).values({
      autorId: userId,
      legenda: legenda || null,
      localizacao: localizacao || null,
      tipo: tipo || "imagem",
      exclusivo: exclusivo || false,
      mais18: marcacao.mais18,
      precoDesbloqueio: precoDesbloqueio ? String(precoDesbloqueio) : null,
    }).returning();
  }

  if (!colabCriada) {
    for (let i = 0; i < mediaToStore.length; i++) {
      await db.insert(postMediaTable).values({
        postId: post.id,
        url: mediaToStore[i].url,
        tipo: mediaToStore[i].tipo || "imagem",
        ordem: i,
      });
    }
  }

  const formatted = await formatPost(post, userId);
  // PR 23: a publicação retida devolve o convite (a parceira, a percentagem e a data de expiração) só à autora.
  res.status(201).json(colabCriada && parceiraColab ? {
    ...formatted, estado: post.estado,
    colaboracao: { id: colabCriada.id, estado: colabCriada.estado, parceira: resumoCriadora(parceiraColab), percentagemParceira: colabCriada.percentagem, expiraEm: colabCriada.expiraEm.toISOString() },
  } : formatted);
});

// Editar a marcação +18 de um post PRÓPRIO (só muda mais18; nunca o de outra pessoa).
const editarMais18Schema = z.object({ mais18: z.boolean({ error: "O campo mais18 é obrigatório e tem de ser verdadeiro ou falso." }) }).strict();
router.patch("/posts/:id/mais18", requireAuth, validate(editarMais18Schema), async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "ID inválido." }); return; }
  const [post] = await db.select({ autorId: postsTable.autorId }).from(postsTable).where(eq(postsTable.id, id)).limit(1);
  if (!post) { res.status(404).json({ error: "Post não encontrado." }); return; }
  if (post.autorId !== req.userId) { res.status(403).json({ error: "Só a autora pode alterar a marcação +18 do seu post." }); return; }
  const novo: boolean = req.body.mais18;
  // Desmarcar: não é permitido se o admin registou uma infração ativa neste post. O lock da linha da criadora serializa
  // com o admin (que a bloqueia primeiro): ou a infração já está visível aqui, ou o admin espera por esta transação.
  const r = await db.transaction(async (tx) => {
    if (!novo) {
      await tx.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, req.userId!)).for("update");
      if ((await postsComInfracaoAtiva(tx, [id])).has(id)) return null;
    }
    const [atualizado] = await tx.update(postsTable).set({ mais18: novo }).where(and(eq(postsTable.id, id), eq(postsTable.autorId, req.userId!))).returning({ id: postsTable.id, mais18: postsTable.mais18 });
    return atualizado;
  });
  if (!r) { res.status(403).json({ error: "Este post foi marcado como +18 pela equipa e não pode ser desmarcado por ti.", codigo: "mais18_bloqueado" }); return; }
  res.json(r);
});

// Desbloquear post PPV
router.post("/posts/:id/unlock", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const idTxt = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const userId = req.userId!;
  // Só dígitos (até 9): «abc» dá 400; 0 ou um id que não existe continuam a dar 404 («Post não encontrado»).
  if (!/^\d{1,9}$/.test(String(idTxt))) { res.status(400).json({ error: "ID inválido." }); return; }
  const id = Number(idTxt);

  try {
    // 1. Verificar se o post existe e é exclusivo
    const [post] = await db.select().from(postsTable).where(and(eq(postsTable.id, id), postVisivel())).limit(1);
    if (!post) { res.status(404).json({ error: "Post não encontrado." }); return; }
    // Conteúdo +18 que este utilizador não vê: 404 ANTES de qualquer cobrança.
    if (bloqueadoMais18(await lerVisualizador(userId), post)) { res.status(404).json({ error: "Post não encontrado." }); return; }
    if (!post.exclusivo || !post.precoDesbloqueio) { res.status(400).json({ error: "Este post não precisa de ser desbloqueado por PPV." }); return; }
    if (post.autorId === userId) { res.status(400).json({ error: "Não podes desbloquear o teu próprio post." }); return; }

    // PR 23 (Colab): numa colaboração ATIVA a receita divide-se entre a autora e a parceira; a parceira não compra a sua própria publicação; um bloqueio com a parceira também esconde o post.
    const colab = await colabAtivaDoPost(db, id);
    if (colab) {
      if (colab.parceiraId === userId) { res.status(400).json({ error: "Não podes desbloquear o teu próprio post." }); return; }
      if (await bloqueadoEntre(userId, colab.parceiraId)) { res.status(404).json({ error: "Post não encontrado." }); return; }
    }

    const precoNumber = Number(post.precoDesbloqueio);

    // 2. Transacção atómica de compra
    await db.transaction(async (tx) => {
      // a) Bloquear o comprador e o criador (por id crescente: sem deadlock A→B / B→A)
      const comprador = (await bloquearUtilizadores(tx, [userId, post.autorId, colab?.parceiraId])).get(userId);
      if (!comprador) throw new PaymentError("Utilizador não encontrado.", 404);
      // PR 23: com as linhas dos utilizadores já bloqueadas, confirma que a colaboração continua ATIVA (terminá-la bloqueia a mesma linha): nunca se vende a meio do fim.
      const colabViva = colab ? await bloquearColabAtiva(tx, colab.id) : null;
      if (colab && !colabViva) throw new PaymentError("Post não encontrado.", 404);
      if (!(await postAindaPublicado(tx, id))) throw new PaymentError("Post não encontrado.", 404);

      // b) Verificar se já tem acesso (AGORA DENTRO DO LOCK para evitar race conditions)
      const jaTemAcesso = await temAcessoExclusivo(userId, post);
      if (jaTemAcesso) throw new PaymentError("Já tens acesso a este post.", 400);

      if (Number(comprador.saldo) < precoNumber) throw new PaymentError("Saldo insuficiente. Carrega a tua carteira primeiro.", 402);

      // b) Calcular comissões
      const commissionRate = await getCommissionRate(tx, post.autorId);
      const { valorCriador, comissao } = comissaoParaCobranca(precoNumber, commissionRate);

      // c) Debitar o comprador
      await tx.update(usersTable).set({ saldo: sql`${usersTable.saldo} - ${precoNumber}` }).where(eq(usersTable.id, userId));

      if (colabViva) {
        // d+e) PR 23: creditar a autora e a parceira (o líquido divide-se) e registar as duas linhas, no serviço único da colaboração; o débito e a comissão são os de sempre.
        await registarVendaColab(tx, { colab: colabViva, compradorId: userId, tipo: "ppv", postId: id, valor: precoNumber, comissao, taxaComissao: commissionRate, descricao: `Desbloqueio PPV do post #${id}` });
      } else {
        // d) Creditar o criador
        await tx.update(usersTable).set({ ganhos: sql`${usersTable.ganhos} + ${valorCriador}::numeric` }).where(eq(usersTable.id, post.autorId));

        // e) Registar a compra (PPV)
        await tx.insert(purchasesTable).values({
          compradorId: userId,
          vendedorId: post.autorId,
          tipo: "ppv",
          valor: String(precoNumber),
          comissao,
          taxaComissao: String(commissionRate),
          conteudoId: id,
          descricao: `Desbloqueio PPV do post #${id}`,
        });
      }
    });

    res.status(200).json({ ok: true });
  } catch (err) {
    if (err instanceof CommissionNotConfiguredError) {
      req.log?.error({ motivo: err.motivo }, "Comissão não configurada: pagamento recusado, nada foi cobrado");
      res.status(503).json({ error: err.message });
      return;
    }
    if (err instanceof PaymentError) {
      res.status(err.httpStatus).json({ error: err.message });
      return;
    }
    req.log?.error({ err }, "Erro ao desbloquear conteúdo PPV");
    res.status(500).json({ error: "Erro interno ao processar desbloqueio." });
  }
});

// Obter post
router.get("/posts/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }

  const [post] = await db.select().from(postsTable).where(and(eq(postsTable.id, id), postVisivel()));
  if (!post) { res.status(404).json({ error: "Não encontrado" }); return; }
  if (bloqueadoMais18(await lerVisualizador(req.userId), post)) { res.status(403).json({ error: MSG_CONTEUDO_MAIS18, codigo: CODIGO_CONTEUDO_MAIS18 }); return; }

  res.json(await formatPost(post, req.userId));
});

// Votar numa enquete (um voto por conta, sem alterar; anónimo para os outros; o autor não vota).
const votoSchema = z.object({ opcaoId: z.number().int().positive() }).strict();
router.post("/posts/:id/enquete/voto", requireAuth, validate(votoSchema), async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  try {
    res.json(await votar({ postId: id, userId: req.userId!, opcaoId: req.body.opcaoId }));
  } catch (err) {
    if (err instanceof EnqueteErro) { res.status(err.httpStatus).json({ error: err.message, ...(err.codigo ? { codigo: err.codigo } : {}) }); return; }
    // Nunca se regista quem votou em quê.
    req.log?.error(erroSeguro(err), "Erro ao votar na enquete");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Eliminar post (só o autor; conteúdo retirado ou denunciado não se apaga: lib/provaProtegida.ts)
router.delete("/posts/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "ID inválido" }); return; }
  try {
    await eliminarPost({ postId: id, userId: req.userId!, ator: "autor", ip: (req.ip ?? "").slice(0, 45) || null });
    res.sendStatus(204);
  } catch (err) {
    responderErroEliminacao(err, res, req.log);
  }
});

/**
 * Gostar, guardar e comentar só em posts que o utilizador PODE VER: a mesma visibilidade da leitura (não retirado, autor ativo, regra +18).
 * Post inexistente, retirado, de conta inativa ou +18 que não pode ver → false (a rota responde 404). Retirar o próprio gosto/guardado não passa por aqui.
 */
async function postInteragivel(id: number, userId: number): Promise<boolean> {
  if (!Number.isInteger(id) || id <= 0) return false;
  const [r] = await db.select({ id: postsTable.id }).from(postsTable).where(and(eq(postsTable.id, id), postVisivelPara(await lerVisualizador(userId)))).limit(1);
  return !!r;
}

// Curtir
router.post("/posts/:id/like", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  const userId = req.userId!;
  if (!(await postInteragivel(id, userId))) { res.status(404).json({ error: "Não encontrado" }); return; }
  const [existing] = await db.select().from(likesTable).where(and(eq(likesTable.utilizadorId, userId), eq(likesTable.alvoTipo, "post"), eq(likesTable.alvoId, id)));
  if (!existing) {
    await db.insert(likesTable).values({ utilizadorId: userId, alvoTipo: "post", alvoId: id }).onConflictDoNothing();
    // Notificar o autor do post (se não for o próprio)
    const [post] = await db.select({ autorId: postsTable.autorId }).from(postsTable).where(eq(postsTable.id, id));
    if (post && post.autorId !== userId) {
      await db.insert(notificationsTable).values({
        destinatarioId: post.autorId,
        tipo: "like_post",
        atorId: userId,
        alvoId: id,
      }).onConflictDoNothing();
    }
  }
  res.json({ ok: true });
});

// Remover curtida
router.delete("/posts/:id/like", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  await db.delete(likesTable).where(and(eq(likesTable.utilizadorId, req.userId!), eq(likesTable.alvoTipo, "post"), eq(likesTable.alvoId, id)));
  res.json({ ok: true });
});

// Guardar
router.post("/posts/:id/save", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  const userId = req.userId!;
  if (!(await postInteragivel(id, userId))) { res.status(404).json({ error: "Não encontrado" }); return; }
  const [existing] = await db.select().from(savedPostsTable).where(and(eq(savedPostsTable.utilizadorId, userId), eq(savedPostsTable.postId, id)));
  if (!existing) {
    await db.insert(savedPostsTable).values({ utilizadorId: userId, postId: id }).onConflictDoNothing();
  }
  res.json({ ok: true });
});

// Remover guardado
router.delete("/posts/:id/save", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  await db.delete(savedPostsTable).where(and(eq(savedPostsTable.utilizadorId, req.userId!), eq(savedPostsTable.postId, id)));
  res.json({ ok: true });
});

// Comentários
router.get("/posts/:id/comments", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);

  // Post retirado/suspenso: os comentários também não são servidos
  const [postVisivelRow] = await db.select({ id: postsTable.id, mais18: postsTable.mais18, autorId: postsTable.autorId }).from(postsTable).where(and(eq(postsTable.id, id), postVisivel())).limit(1);
  if (!postVisivelRow) { res.status(404).json({ error: "Não encontrado" }); return; }
  if (bloqueadoMais18(await lerVisualizador(req.userId), postVisivelRow)) { res.status(403).json({ error: MSG_CONTEUDO_MAIS18, codigo: CODIGO_CONTEUDO_MAIS18 }); return; }

  const comments = await db.select({ c: commentsTable, u: usersTable })
    .from(commentsTable)
    .innerJoin(usersTable, eq(commentsTable.autorId, usersTable.id))
    .where(and(eq(commentsTable.postId, id), sql`${commentsTable.comentarioPaiId} IS NULL`, commentVisivel()))
    .orderBy(desc(commentsTable.criadoEm))
    .limit(30);

  const result = comments.map(({ c, u }) => ({
    id: c.id,
    autor: { id: u.id, username: u.username, nomeExibicao: u.nomeExibicao, avatarUrl: urlMedia(u.avatarUrl), verificado: u.verificado, tipoConta: u.tipoConta, estaASeguir: false, segueVoce: false, totalSeguidores: 0 },
    texto: c.texto,
    comentarioPaiId: c.comentarioPaiId,
    respostas: [],
    totalCurtidas: 0,
    curtido: false,
    criadoEm: c.criadoEm.toISOString(),
  }));

  res.json({ comments: result, total: result.length, page: 1, hasMore: false });
});

router.post("/posts/:id/comments", requireAuth, validate(createCommentSchema), async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  const userId = req.userId!;
  const { texto, comentarioPaiId } = req.body;
  if (!(await postInteragivel(id, userId))) { res.status(404).json({ error: "Não encontrado" }); return; }
  // Par bloqueado (em qualquer dos sentidos) com o autor do post: a mesma resposta de um post que não existe; nada é gravado.
  const [post] = await db.select({ autorId: postsTable.autorId }).from(postsTable).where(eq(postsTable.id, id));
  if (post && await bloqueadoEntre(userId, post.autorId)) { res.status(404).json({ error: "Não encontrado" }); return; }

  const [comment] = await db.insert(commentsTable).values({
    postId: id,
    autorId: userId,
    texto,
    comentarioPaiId: comentarioPaiId || null,
  }).returning();

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));

  // Notificar o autor do post (se não for o próprio)
  if (post && post.autorId !== userId) {
    await db.insert(notificationsTable).values({
      destinatarioId: post.autorId,
      tipo: "comentario",
      atorId: userId,
      alvoId: id,
    }).onConflictDoNothing();
  }

  res.status(201).json({
    id: comment.id,
    autor: { id: user.id, username: user.username, nomeExibicao: user.nomeExibicao, avatarUrl: urlMedia(user.avatarUrl), verificado: user.verificado, tipoConta: user.tipoConta, estaASeguir: false, segueVoce: false, totalSeguidores: 0 },
    texto: comment.texto,
    comentarioPaiId: comment.comentarioPaiId,
    respostas: [],
    totalCurtidas: 0,
    curtido: false,
    criadoEm: comment.criadoEm.toISOString(),
  });
});

router.delete("/comments/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = parseInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (isNaN(id)) { res.status(403).json({ error: "Sem permissão" }); return; }
  try {
    await eliminarComentario({ commentId: id, userId: req.userId!, ip: (req.ip ?? "").slice(0, 45) || null });
    res.sendStatus(204);
  } catch (err) {
    responderErroEliminacao(err, res, req.log);
  }
});

async function formatPost(post: any, userId?: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, post.autorId));
  const media = await db.select().from(postMediaTable).where(eq(postMediaTable.postId, post.id)).orderBy(postMediaTable.ordem);
  const [{ likes }] = await db.select({ likes: sql<number>`count(*)::int` }).from(likesTable).where(and(eq(likesTable.alvoTipo, "post"), eq(likesTable.alvoId, post.id)));
  const [{ comments }] = await db.select({ comments: sql<number>`count(*)::int` }).from(commentsTable).where(and(eq(commentsTable.postId, post.id), commentVisivel()));

  let curtido = false;
  let guardado = false;
  if (userId) {
    const [like] = await db.select().from(likesTable).where(and(eq(likesTable.utilizadorId, userId), eq(likesTable.alvoTipo, "post"), eq(likesTable.alvoId, post.id)));
    curtido = !!like;
    const [saved] = await db.select().from(savedPostsTable).where(and(eq(savedPostsTable.utilizadorId, userId), eq(savedPostsTable.postId, post.id)));
    guardado = !!saved;
  }

  const enquete = (await lerEnquetesEmLote([post], userId ?? 0)).get(post.id);
  const colaboracao = (await lerColaboracoesDePosts([post.id], userId)).get(post.id);

  // Conteúdo exclusivo: ocultar media se utilizador não tem acesso
  const acesso = post.exclusivo ? await temAcessoExclusivo(userId, post) : true;
  const mediaSegura = acesso
    ? media.map(m => ({ id: m.id, url: resolveMediaUrl(m.url), tipo: m.tipo, ordem: m.ordem }))
    : media.map(m => ({ id: m.id, url: null, tipo: m.tipo, ordem: m.ordem, bloqueado: true }));

  return {
    id: post.id,
    autor: user ? {
      id: user.id, username: user.username, nomeExibicao: user.nomeExibicao,
      avatarUrl: urlMedia(user.avatarUrl), verificado: user.verificado, tipoConta: user.tipoConta,
      estaASeguir: false, segueVoce: false, totalSeguidores: 0,
    } : null,
    // PR 24: numa publicação exclusiva BLOQUEADA o servidor não envia a legenda (o texto de um post de texto é a própria legenda); `legendaOculta` diz ao site para mostrar o texto de substituição.
    legenda: acesso ? post.legenda : null,
    ...(acesso ? {} : { legendaOculta: true }),
    localizacao: post.localizacao,
    tipo: post.tipo,
    media: mediaSegura,
    exclusivo: post.exclusivo,
    mais18: post.mais18,
    // A criadora não pode desmarcar este post (infração +18 ativa): o PostCard esconde "Tirar +18".
    mais18Bloqueado: post.autorId === userId ? (await postsComInfracaoAtiva(db, [post.id])).has(post.id) : false,
    bloqueado: post.exclusivo && !acesso,
    precoDesbloqueio: post.precoDesbloqueio ? parseFloat(post.precoDesbloqueio) : null,
    totalCurtidas: likes || 0,
    totalComentarios: comments || 0,
    curtido,
    guardado,
    criadoEm: post.criadoEm.toISOString(),
    ...(enquete ? { enquete } : {}),
    ...(colaboracao ? { colaboracao } : {}),
  };
}

export default router;
