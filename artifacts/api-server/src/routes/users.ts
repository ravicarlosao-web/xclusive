import { onlineParaVisualizador } from "../lib/presenca";
import { usernameReservado, nomeApresentacaoRecusado, MSG_USERNAME_INDISPONIVEL, MSG_NOME_INDISPONIVEL } from "../lib/nomesReservados";
import { linkSeguro, LINK_PERFIL_MAX } from "../lib/linkSeguro";
import { Router } from "express";
import { db, usersTable, userMais18ChoicesTable, followsTable, postsTable, notificationsTable, likesTable, kycSubmissionsTable, creatorTermsAcceptancesTable } from "@workspace/db";
import { eq, and, ne, sql, not, inArray, desc } from "drizzle-orm";
import { z } from "zod/v4";
import { criadoresPublicos, contaVisivel, eContaAdmin } from "../lib/contasPublicas";
import { requireAuth, comparePassword, type AuthRequest } from "../lib/auth";
import { validate } from "../lib/validate";
import { createStorageKey, deletePrivate, getMissingPrivateStorageEnv, isPrivateStorageConfigured, uploadPrivate, urlMedia, urlAvatarOuCapa } from "../lib/storage";
import { lerVisualizador, postVisivelPara } from "../lib/conteudoMais18";
import { desligarSocketsLivesMais18 } from "../lib/socket";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { logger } from "../lib/logger";
import { LEGAL_DOCS, clearRefreshCookie } from "./auth";
import { bloqueiosDeEncerramento, encerrarConta, EncerramentoErro, JANELA_DIAS, MSG_ENCERRADA_JANELA } from "../lib/encerramento";
import { desligarSockets } from "../lib/suspensao";
import { utilizadorAtivo } from "../lib/encerramento";
import { erroSeguro } from "../lib/erroSeguro";
import { bloqueadoEntre } from "../lib/permissaoMensagem";
import { lerPostsDoAutor } from "../lib/feed";
import { postsDoPerfilSql } from "../lib/colab";
import { identificadorBloqueado, MSG_PEDIDO_RECUSADO } from "../lib/banimento";
import { seguirUtilizador } from "../lib/seguir";
import { validarRedes, aplicarAlteracoes, redesPublicas } from "../lib/redesSociais";
import { MAIS18_TEXTO_VERSAO, PREFERENCIAS_MAIS18, IDADE_MINIMA_VER, idadeEmAnos } from "../lib/mais18";

const updateProfileSchema = z.object({
  nomeExibicao: z.string().min(1).max(100).optional(),
  bio: z.string().max(500).optional(),
  // Só http:// e https:// (nunca javascript:, data:, file:…); sem diferenciar maiúsculas
  link: z.union([z.url({ protocol: /^https?$/ }).max(LINK_PERFIL_MAX), z.literal("")]).optional(),
  avatarUrl: z.union([z.url().max(1000), z.literal("")]).optional(),
  capaUrl: z.union([z.url().max(1000), z.literal("")]).optional(),
  // tipoConta é intencionalmente excluído — a mudança pessoal→criador requer KYC
  // via POST /users/me/tornar-criador
  privado: z.boolean().optional(),
  // Quem pode escrever-me: só criadores podem escolher algo diferente de "todos" (ver PATCH /users/me)
  quemPodeEscrever: z.enum(["todos", "seguidores_assinantes", "assinantes"]).optional(),
  // Redes sociais (só criadoras): {rede: link ou @utilizador}; "" ou null remove; o que não vem mantém-se. A validação a sério é no handler (erro por campo).
  redesSociais: z.record(z.string().max(40), z.union([z.string().max(1000), z.null()])).optional(),
});

const kycSubmissionSchema = z.object({
  nomeCompleto: z.string().min(3).max(150),
  dataNascimento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Formato YYYY-MM-DD"),
  tipoDocumento: z.enum(["bi", "passaporte", "carta"]),
  numeroDocumento: z.string().min(3).max(50),
  paisEmissao: z.string().min(1).max(100),
  // As fotos chegam como data URLs capturados pela câmara.
  documentoFoto: z.string().min(1),
  selfieFoto: z.string().min(1),
  livenessFoto: z.string().min(1),
  // Aceite dos Termos para Criadoras (versão vigente). Opcional no schema para a falta ter a mesma resposta que a versão errada (400).
  aceiteCriadora: z.object({ versao: z.string().max(40) }).optional(),
});

const router = Router();

/**
 * Verifica se o viewer tem acesso ao conteúdo de uma conta privada.
 * Retorna true se: conta é pública, viewer é o dono, ou viewer segue a conta.
 * Nota: estaASeguir já calculado na rota de perfil — passa-o directamente.
 * Para rotas que ainda não calcularam, usa checkFollow=true para fazer a query.
 */
export async function canViewPrivateContent(
  user: { id: number; privado: boolean | null },
  viewerId: number | undefined,
  estaASeguirPrecomputed?: boolean,
): Promise<boolean> {
  if (!user.privado) return true;
  if (viewerId === user.id) return true;
  if (estaASeguirPrecomputed !== undefined) return estaASeguirPrecomputed;
  if (!viewerId) return false;
  const [follow] = await db
    .select()
    .from(followsTable)
    .where(and(eq(followsTable.seguidorId, viewerId), eq(followsTable.seguidoId, user.id)));
  return !!follow;
}

// Sugestões de utilizadores para seguir
router.get("/users/suggestions", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId;

  let excludeIds: number[] = userId ? [userId] : [];

  if (userId) {
    const follows = await db.select({ seguidoId: followsTable.seguidoId }).from(followsTable).where(and(eq(followsTable.seguidorId, userId), utilizadorAtivo(followsTable.seguidoId)));
    excludeIds = [userId, ...follows.map(f => f.seguidoId)];
  }

  const query = db.select().from(usersTable).limit(10);
  // REGRA ÚNICA (lib/contasPublicas.ts): só criadoras ativas e fora da administração (nunca fãs, suspensas, encerradas nem admins).
  const users = excludeIds.length > 0
    ? await query.where(and(criadoresPublicos(), not(inArray(usersTable.id, excludeIds))))
    : await query.where(criadoresPublicos());

  // Seguidores ativos de cada sugestão: UMA agregação para todas (antes era uma consulta por utilizador).
  const contagens = users.length > 0
    ? await db.select({ id: followsTable.seguidoId, cnt: sql<number>`count(*)::int` }).from(followsTable)
        .where(and(inArray(followsTable.seguidoId, users.map((u) => u.id)), utilizadorAtivo(followsTable.seguidorId))).groupBy(followsTable.seguidoId)
    : [];
  const porId = new Map(contagens.map((c) => [c.id, c.cnt]));
  const result = users.map((u) => ({
    id: u.id,
    username: u.username,
    nomeExibicao: u.nomeExibicao,
    avatarUrl: urlMedia(u.avatarUrl),
    capaUrl: urlMedia(u.capaUrl),
    verificado: u.verificado,
    tipoConta: u.tipoConta,
    estaASeguir: false,
    segueVoce: false,
    totalSeguidores: porId.get(u.id) || 0,
  }));

  res.json(result);
});

// Top Criadores (mais ativos em publicações e mais curtidos)
router.get(["/users/top-creators", "/creators/top"], requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const viewerId = req.userId;

  try {
    const creators = await db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        nomeExibicao: usersTable.nomeExibicao,
        avatarUrl: usersTable.avatarUrl,
        verificado: usersTable.verificado,
        tipoConta: usersTable.tipoConta,
      })
      .from(usersTable)
      .where(criadoresPublicos())   // REGRA ÚNICA; sem «plano B» com outras contas: se não houver criadoras, a lista fica vazia
      .limit(20);

    const candidateUsers = creators;

    if (candidateUsers.length === 0) {
      res.json([]);
      return;
    }

    const candidateIds = candidateUsers.map(u => u.id);
    // Contagens com o filtro +18 do visualizador (a autora conta sempre os seus)
    const visualizador = await lerVisualizador(viewerId);

    const postsCountRows = await db
      .select({
        autorId: postsTable.autorId,
        totalPosts: sql<number>`count(*)::int`,
      })
      .from(postsTable)
      .where(and(inArray(postsTable.autorId, candidateIds), postVisivelPara(visualizador)))
      .groupBy(postsTable.autorId);

    const postsCountMap = new Map<number, number>();
    for (const r of postsCountRows) {
      postsCountMap.set(r.autorId, r.totalPosts || 0);
    }

    const allUserPosts = await db
      .select({ id: postsTable.id, autorId: postsTable.autorId })
      .from(postsTable)
      .where(and(inArray(postsTable.autorId, candidateIds), postVisivelPara(visualizador)));

    const postIds = allUserPosts.map(p => p.id);
    const postToAuthorMap = new Map<number, number>();
    for (const p of allUserPosts) {
      postToAuthorMap.set(p.id, p.autorId);
    }

    const likesCountMap = new Map<number, number>();
    if (postIds.length > 0) {
      const likesRows = await db
        .select({
          postId: likesTable.alvoId,
          totalLikes: sql<number>`count(*)::int`,
        })
        .from(likesTable)
        .where(and(eq(likesTable.alvoTipo, "post"), inArray(likesTable.alvoId, postIds)))
        .groupBy(likesTable.alvoId);

      for (const l of likesRows) {
        const autorId = postToAuthorMap.get(l.postId);
        if (autorId) {
          likesCountMap.set(autorId, (likesCountMap.get(autorId) || 0) + (l.totalLikes || 0));
        }
      }
    }

    const followersRows = await db
      .select({
        seguidoId: followsTable.seguidoId,
        totalSeguidores: sql<number>`count(*)::int`,
      })
      .from(followsTable)
      .where(inArray(followsTable.seguidoId, candidateIds))
      .groupBy(followsTable.seguidoId);

    const followersMap = new Map<number, number>();
    for (const f of followersRows) {
      followersMap.set(f.seguidoId, f.totalSeguidores || 0);
    }

    const followingSet = new Set<number>();
    if (viewerId) {
      const viewerFollows = await db
        .select({ seguidoId: followsTable.seguidoId })
        .from(followsTable)
        .where(and(eq(followsTable.seguidorId, viewerId), inArray(followsTable.seguidoId, candidateIds)));
      for (const vf of viewerFollows) {
        followingSet.add(vf.seguidoId);
      }
    }

    const ranked = candidateUsers.map(u => {
      const totalPosts = postsCountMap.get(u.id) || 0;
      const totalCurtidas = likesCountMap.get(u.id) || 0;
      const totalSeguidores = followersMap.get(u.id) || 0;
      const estaASeguir = followingSet.has(u.id);
      const score = (totalCurtidas * 2) + (totalPosts * 5);

      return {
        id: u.id,
        username: u.username,
        nomeExibicao: u.nomeExibicao,
        avatarUrl: urlMedia(u.avatarUrl),
        verificado: u.verificado,
        tipoConta: u.tipoConta,
        totalPublicacoes: totalPosts,
        totalCurtidas: totalCurtidas,
        totalSeguidores: totalSeguidores,
        estaASeguir: estaASeguir,
        score,
      };
    });

    ranked.sort((a, b) => b.score - a.score || b.totalCurtidas - a.totalCurtidas || b.totalPublicacoes - a.totalPublicacoes);

    res.json(ranked.slice(0, 5));
  } catch (error) {
    logger.error({ err: error }, "Erro ao obter top criadoras");
    res.status(500).json({ error: "Erro ao carregar top criadores" });
  }
});

// Atualizar perfil
router.patch("/users/me", requireAuth, validate(updateProfileSchema), async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  // tipoConta foi removido intencionalmente — use POST /users/me/tornar-criador
  const { nomeExibicao, bio, link, avatarUrl, capaUrl, privado, quemPodeEscrever, redesSociais } = req.body;

  const updates: Record<string, any> = {};
  if (nomeExibicao !== undefined) {
    // PR 33: só quando o nome MUDA e só para quem não é administrador: sem palavras reservadas nem símbolos de selo (✔ ✓ ☑ ✅). Quem guarda o perfil com o nome que já tinha nunca é recusado.
    const [atual] = await db.select({ nomeExibicao: usersTable.nomeExibicao, role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    const eAdmin = atual?.role === "admin" || atual?.role === "superadmin";
    if (!eAdmin && atual && nomeExibicao.trim() !== atual.nomeExibicao.trim() && nomeApresentacaoRecusado(nomeExibicao)) { res.status(400).json({ error: MSG_NOME_INDISPONIVEL, codigo: "nome_indisponivel" }); return; }
    updates.nomeExibicao = nomeExibicao;
  }
  if (bio !== undefined) updates.bio = bio;
  if (link !== undefined) updates.link = link;
  // Avatar e capa: só ficheiros do nosso CDN (guardados sem token) ou vazio para remover.
  if (avatarUrl !== undefined) {
    const v = urlAvatarOuCapa(avatarUrl, userId, { gif: true });
    if (v === null) { res.status(400).json({ error: "A foto de perfil tem de ser uma imagem carregada no Xclusive." }); return; }
    updates.avatarUrl = v;
  }
  if (capaUrl !== undefined) {
    const v = urlAvatarOuCapa(capaUrl, userId);
    if (v === null) { res.status(400).json({ error: "A capa tem de ser uma imagem carregada no Xclusive." }); return; }
    updates.capaUrl = v;
  }
  if (privado !== undefined) updates.privado = privado;
  if (quemPodeEscrever !== undefined) {
    // Só criadores têm regra diferente de "todos"; para os restantes é sempre "todos" (e o pedido é recusado)
    if (quemPodeEscrever !== "todos") {
      const [atual] = await db.select({ tipoConta: usersTable.tipoConta }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
      if (atual?.tipoConta !== "criador") {
        res.status(403).json({ error: "Só os criadores podem escolher quem lhes pode enviar mensagens.", codigo: "so_criadores" });
        return;
      }
    }
    updates.quemPodeEscrever = quemPodeEscrever;
  }
  if (redesSociais !== undefined) {
    // Só criadoras guardam redes; tudo é validado e normalizado AQUI (o cliente só ajuda). Erro por campo, nada é gravado se algum falhar.
    const [atual] = await db.select({ tipoConta: usersTable.tipoConta, redesSociais: usersTable.redesSociais }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    if (atual?.tipoConta !== "criador") {
      res.status(403).json({ error: "Só as criadoras podem acrescentar redes sociais ao perfil.", codigo: "so_criadores" });
      return;
    }
    const v = validarRedes(redesSociais);
    if (!v.ok) {
      res.status(400).json({ error: Object.values(v.erros)[0], codigo: "redes_invalidas", erros: v.erros });
      return;
    }
    updates.redesSociais = aplicarAlteracoes(atual.redesSociais, v.alteracoes);
  }
  // Pedido sem nenhum campo a alterar (ex.: clientes antigos que ainda enviam só `tipoConta`, que é ignorado de propósito): não há UPDATE
  // (o Drizzle recusa um `set({})` com «No values to set» e isso dava 500). Devolve-se o perfil como está.
  const [user] = Object.keys(updates).length > 0
    ? await db.update(usersTable).set(updates).where(eq(usersTable.id, userId)).returning()
    : await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user) { res.status(404).json({ error: "Utilizador não encontrado" }); return; }

  const [{ seguidores }] = await db.select({ seguidores: sql<number>`count(*)::int` }).from(followsTable).where(and(eq(followsTable.seguidoId, userId), utilizadorAtivo(followsTable.seguidorId)));
  const [{ seguindo }] = await db.select({ seguindo: sql<number>`count(*)::int` }).from(followsTable).where(and(eq(followsTable.seguidorId, userId), utilizadorAtivo(followsTable.seguidoId)));
  const [{ posts }] = await db.select({ posts: sql<number>`count(*)::int` }).from(postsTable).where(and(postsDoPerfilSql(userId), eq(postsTable.estado, "publicado")));   // PR 23: as próprias E as partilhadas como parceira; só as publicadas

  res.json({
    id: user.id,
    username: user.username,
    nomeExibicao: user.nomeExibicao,
    bio: user.bio,
    avatarUrl: urlMedia(user.avatarUrl),
    capaUrl: urlMedia(user.capaUrl),
    link: linkSeguro(user.link),
    redesSociais: redesPublicas(user),
    tipoConta: user.tipoConta,
    verificado: user.verificado,
    privado: user.privado,
    quemPodeEscrever: user.quemPodeEscrever,
    totalSeguidores: seguidores || 0,
    totalSeguindo: seguindo || 0,
    totalPublicacoes: posts || 0,
    estaASeguir: false,
    segueVoce: false,
    criadoEm: user.criadoEm.toISOString(),
  });
});

// ── Presença: «Mostrar quando estou online» (só a própria criadora) ──────────
const mostrarOnlineSchema = z.object({ mostrar: z.boolean() }).strict();
const limiteMostrarOnline = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30,
  message: { error: "Demasiadas alterações seguidas. Tenta novamente dentro de alguns minutos." },
  standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `user:${(req as AuthRequest).userId}`,
});
router.patch("/users/me/mostrar-online", requireAuth, limiteMostrarOnline, validate(mostrarOnlineSchema), async (req: AuthRequest, res): Promise<void> => {
  try {
    const { mostrar } = req.body as z.infer<typeof mostrarOnlineSchema>;
    const [u] = await db.select({ tipoConta: usersTable.tipoConta }).from(usersTable).where(eq(usersTable.id, req.userId!)).limit(1);
    if (!u || u.tipoConta !== "criador") { res.status(403).json({ error: "Só as criadoras podem escolher se mostram quando estão online.", codigo: "so_criadoras" }); return; }
    await db.update(usersTable).set({ mostrarOnline: mostrar }).where(eq(usersTable.id, req.userId!));
    res.json({ mostrarOnline: mostrar });
  } catch (err) {
    (req as any).log?.error({ err: erroSeguro(err) }, "Erro ao guardar mostrar-online");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ── Preferência de conteúdo +18 ──────────────────────────────────────────────
// PR 1: só guarda a escolha (nada é filtrado ainda). "filtrar" é sempre permitido; "ver" exige idade >= 18
// pela data de nascimento da conta e a confirmação explícita enviada no pedido, sem nenhuma outra verificação.
const preferenciaMais18Schema = z.object({
  valor: z.enum(PREFERENCIAS_MAIS18),
  confirmo: z.boolean().optional(),
});

const limitePreferenciaMais18 = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: "Demasiadas alterações seguidas. Tenta novamente dentro de alguns minutos." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `user:${(req as AuthRequest).userId}`,
});

router.patch("/users/me/preferencia-mais18", requireAuth, limitePreferenciaMais18, validate(preferenciaMais18Schema), async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  const { valor, confirmo } = req.body as z.infer<typeof preferenciaMais18Schema>;

  if (valor === "ver" && confirmo !== true) {
    res.status(400).json({ error: "Para ver conteúdo +18 tens de confirmar que tens 18 anos ou mais.", codigo: "confirmacao_em_falta" });
    return;
  }

  try {
    // Utilizador, preferência, data e histórico NA MESMA transação (se a linha do histórico falhar, nada muda).
    // O IP vai só para a base de dados; nunca para logs.
    const r = await db.transaction(async (tx) => {
      const [u] = await tx
        .select({ dataNascimento: usersTable.dataNascimento, preferenciaMais18: usersTable.preferenciaMais18, preferenciaMais18Em: usersTable.preferenciaMais18Em })
        .from(usersTable).where(eq(usersTable.id, userId)).for("update").limit(1);
      if (!u) return { erro: 404 as const };

      if (valor === "ver") {
        const idade = idadeEmAnos(u.dataNascimento);
        if (idade === null) return { erro: 403 as const, codigo: "idade_nao_verificavel" };
        if (idade < IDADE_MINIMA_VER) return { erro: 403 as const, codigo: "menor_de_idade" };
      }

      // Mesma escolha que já está guardada: nada a gravar (a data original mantém-se).
      if (u.preferenciaMais18 === valor) {
        return { preferenciaMais18: u.preferenciaMais18, preferenciaMais18Em: u.preferenciaMais18Em };
      }

      const agora = new Date();
      await tx.update(usersTable).set({ preferenciaMais18: valor, preferenciaMais18Em: agora }).where(eq(usersTable.id, userId));
      await tx.insert(userMais18ChoicesTable).values({
        userId, valor, textoVersao: MAIS18_TEXTO_VERSAO, escolhidaEm: agora,
        ip: (req.ip ?? "").slice(0, 45) || null,
      });
      return { preferenciaMais18: valor, preferenciaMais18Em: agora };
    });

    if ("erro" in r) {
      if (r.erro === 404) { res.status(404).json({ error: "Utilizador não encontrado." }); return; }
      res.status(403).json({
        error: r.codigo === "menor_de_idade"
          ? "Só quem tem 18 anos ou mais pode escolher ver conteúdo +18."
          : "Não foi possível confirmar a tua idade pela data de nascimento da conta.",
        codigo: r.codigo,
      });
      return;
    }
    // Passou a filtrar: desliga os sockets deste utilizador que estejam em lives +18 (o resto não se toca).
    if (r.preferenciaMais18 === "filtrar") void desligarSocketsLivesMais18(userId);
    res.json({ preferenciaMais18: r.preferenciaMais18, preferenciaMais18Em: r.preferenciaMais18Em?.toISOString() ?? null });
  } catch (err) {
    // NÃO se regista o objeto de erro: o do Drizzle inclui os parâmetros da query (e, com eles, o IP).
    (req as any).log?.error({ erro: err instanceof Error ? err.name : "desconhecido", pgCode: (err as any)?.cause?.code ?? (err as any)?.code }, "Preferência +18: erro interno");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * Limites do envio de KYC (cada pedido válido faz 3 uploads e uma transação). Por utilizador: 6 pedidos / 10 min (um envio normal é 1;
 * repetições legítimas por falha de rede cabem com folga). Por IP: 30 pedidos / 10 min (folga para redes partilhadas/CGNAT, onde muitas pessoas
 * saem pelo mesmo IP). 429 com mensagem legível e cabeçalho Retry-After.
 */
const limiteKycIp = rateLimit({
  windowMs: 10 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  message: { error: "Demasiados envios deste dispositivo ou rede. Espera alguns minutos e tenta novamente.", codigo: "demasiados_pedidos" },
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? ""),
});
const limiteKycUtilizador = rateLimit({
  windowMs: 10 * 60 * 1000, max: 6, standardHeaders: true, legacyHeaders: false,
  message: { error: "Demasiadas tentativas de envio. Espera alguns minutos e tenta novamente.", codigo: "demasiados_pedidos" },
  keyGenerator: (req) => `kyc:${(req as AuthRequest).userId}`,
});
/** Há uma submissão KYC pendente (pedido em análise) desta conta? Aceita a ligação normal ou uma transação. */
async function temPedidoPendente(q: Pick<typeof db, "select">, userId: number): Promise<boolean> {
  const [p] = await q.select({ id: kycSubmissionsTable.id }).from(kycSubmissionsTable)
    .where(and(eq(kycSubmissionsTable.userId, userId), eq(kycSubmissionsTable.status, "pendente"))).limit(1);
  return !!p;
}
/** Envios em curso neste processo: um 2.º pedido do mesmo utilizador enquanto o 1.º corre é recusado logo (sem uploads). Entre processos, vale o bloqueio da linha do utilizador na transação. */
const kycEmCurso = new Set<number>();
/** Tamanho máximo de cada imagem do KYC depois de descodificada. O cliente envia JPEG de ~0,2–0,7 MB (câmara a 1280×720, máx. 1600 px); 2,5 MB dá a esta margem de 3× a 10×. */
const KYC_IMAGEM_MAX_BYTES = 2.5 * 1024 * 1024;
class KycConflitoEnvio extends Error {
  constructor(msg: string, public readonly codigo: string) { super(msg); this.name = "KycConflitoEnvio"; }
}

/**
 * POST /api/users/me/tornar-criador
 * Submete o pedido KYC (kyc_submissions, estado «pendente», com o aceite dos Termos para Criadoras). NÃO muda o tipo de conta: quem pede continua
 * utilizador normal (pessoal) enquanto o pedido está em análise. A ÚNICA passagem pessoal→criador é a APROVAÇÃO pela administração
 * (PATCH /admin/creators/:id/kyc, numa transação com a submissão, a auditoria e a notificação).
 */
router.post("/users/me/tornar-criador", limiteKycIp, requireAuth, limiteKycUtilizador, validate(kycSubmissionSchema), async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;

  // Um envio de cada vez por utilizador (neste processo): o 2.º pedido simultâneo não faz uploads nem submissão.
  if (kycEmCurso.has(userId)) {
    res.status(409).json({ error: "O teu pedido já está a ser processado. Aguarda uns segundos.", codigo: "pedido_em_curso" });
    return;
  }
  kycEmCurso.add(userId);
  const libertar = () => { kycEmCurso.delete(userId); };
  res.once("finish", libertar); res.once("close", libertar);

  // Verificar se já é criador
  const [current] = await db.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado, emailVerificadoEm: usersTable.emailVerificadoEm })
    .from(usersTable)
    .where(eq(usersTable.id, userId));

  if (!current) { res.status(404).json({ error: "Utilizador não encontrado" }); return; }
  if (current.tipoConta === "criador") {
    // Verificada: já é criadora. Não verificada (contas antigas, anteriores ao PR 18, que passaram a criadora no envio): o pedido está em análise.
    res.status(409).json(current.verificado
      ? { error: "A conta já é do tipo criador.", codigo: "ja_criador" }
      : { error: "Já tens um pedido de verificação em análise.", codigo: "pedido_pendente" });
    return;
  }
  // Um pedido em análise (submissão pendente) impede um segundo, mesmo com a conta ainda pessoal.
  if (await temPedidoPendente(db, userId)) {
    res.status(409).json({ error: "Já tens um pedido de verificação em análise.", codigo: "pedido_pendente" });
    return;
  }

  // O email tem de estar verificado ANTES de qualquer upload ou registo (nada é criado). O bloqueio é aqui, no servidor.
  // Falha fechado: sem email enviável ninguém chega a verificar, logo ninguém se torna criador. Criadores já existentes não passam por aqui.
  if (!current.emailVerificadoEm) {
    res.status(403).json({ error: "Verifica o teu email antes de te tornares criador.", codigo: "email_nao_verificado" });
    return;
  }

  const { dataNascimento } = req.body;

  // Verificar idade mínima de 18 anos
  const hoje = new Date();
  const nascimento = new Date(dataNascimento);
  const idadeAnos = hoje.getFullYear() - nascimento.getFullYear()
    - (hoje < new Date(hoje.getFullYear(), nascimento.getMonth(), nascimento.getDate()) ? 1 : 0);
  if (idadeAnos < 18) {
    res.status(400).json({ error: "Tens de ter pelo menos 18 anos para te tornares criador." });
    return;
  }

  // O aceite tem de ser da versão vigente dos Termos para Criadoras. Validado ANTES de qualquer upload: nada é criado.
  if (req.body.aceiteCriadora?.versao !== LEGAL_DOCS.criadoras.versao) {
    res.status(400).json({ error: "Os Termos para Criadoras foram atualizados (ou não foram aceites). Recarrega a página e aceita a versão atual." });
    return;
  }

  // Documento banido: recusa genérica, sem dizer porquê e ANTES de qualquer upload (nada é criado). Sem BAN_HASH_PEPPER a
  // verificação fica desligada (aviso seguro) e o pedido segue.
  try {
    if (await identificadorBloqueado(db, "documento", String(req.body.numeroDocumento ?? ""))) {
      res.status(400).json({ error: MSG_PEDIDO_RECUSADO });
      return;
    }
  } catch (err) {
    req.log?.error(erroSeguro(err), "KYC: falha ao verificar identificadores bloqueados");
    res.status(500).json({ error: "Erro interno." });
    return;
  }

  // Os documentos KYC só vão para a zona privada: sem ela configurada falha (nunca usa a pública).
  if (!isPrivateStorageConfigured()) {
    req.log?.error({ missing: getMissingPrivateStorageEnv() }, "KYC: armazenamento privado não configurado — submissão recusada.");
    res.status(503).json({ error: "O envio de documentos está temporariamente indisponível. Tenta mais tarde." });
    return;
  }

  // Só os erros de validação das imagens têm mensagem própria para o cliente; qualquer outro erro (BD, storage) não.
  class DocumentoKycInvalidoError extends Error {}

  function decodeCapturedImage(value: string, field: string): { buffer: Buffer; contentType: string; extension: string } {
    const match = value.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
      throw new DocumentoKycInvalidoError(`${field} tem um formato de imagem inválido.`);
    }
    const buffer = Buffer.from(match[2].replace(/\s/g, ""), "base64");
    if (buffer.length === 0 || buffer.length > KYC_IMAGEM_MAX_BYTES) {
      throw new DocumentoKycInvalidoError(`${field} excede o tamanho permitido.`);
    }
    // Conteúdo real (primeiros bytes), não só o tipo declarado.
    const detected =
      buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff ? "jpeg"
      : buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "png"
      : buffer.subarray(0, 4).toString("latin1") === "RIFF" && buffer.subarray(8, 12).toString("latin1") === "WEBP" ? "webp"
      : null;
    if (!detected || `image/${detected}` !== match[1]) {
      throw new DocumentoKycInvalidoError(`${field} não é uma imagem válida.`);
    }
    return { buffer, contentType: `image/${detected}`, extension: detected === "jpeg" ? "jpg" : detected };
  }

  const uploadedKeys: string[] = [];
  try {
    const captured = [
      decodeCapturedImage(req.body.documentoFoto, "documentoFoto"),
      decodeCapturedImage(req.body.selfieFoto, "selfieFoto"),
      decodeCapturedImage(req.body.livenessFoto, "livenessFoto"),
    ];
    const keys = captured.map((file) => createStorageKey(`kyc/${userId}`, file.extension));

    for (let index = 0; index < captured.length; index++) {
      const file = captured[index];
      const key = keys[index];
      await uploadPrivate(file.buffer, key, file.contentType);
      uploadedKeys.push(key);
    }

    // IP (req.ip respeita "trust proxy") e User-Agent (cortado a 400): só na base de dados, nunca em logs.
    const aceiteIp = (req.ip ?? "").slice(0, 45) || null;
    const uaHeader = req.headers["user-agent"];
    const aceiteUserAgent = (typeof uaHeader === "string" ? uaHeader : "").slice(0, 400) || null;

    await db.transaction(async (tx) => {
      // Bloqueio da linha do utilizador e nova verificação DENTRO da transação: dois pedidos simultâneos (também entre processos) nunca criam duas submissões.
      const [u] = await tx.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado }).from(usersTable).where(eq(usersTable.id, userId)).for("update").limit(1);
      if (!u) throw new KycConflitoEnvio("Utilizador não encontrado", "nao_encontrado");
      if (u.tipoConta === "criador") throw u.verificado
        ? new KycConflitoEnvio("A conta já é do tipo criador.", "ja_criador")
        : new KycConflitoEnvio("Já tens um pedido de verificação em análise.", "pedido_pendente");
      // Com a linha do utilizador bloqueada: dois envios simultâneos (também entre processos) nunca criam duas submissões pendentes.
      if (await temPedidoPendente(tx, userId)) throw new KycConflitoEnvio("Já tens um pedido de verificação em análise.", "pedido_pendente");
      const [submissao] = await tx.insert(kycSubmissionsTable).values({
        userId,
        nomeCompleto: req.body.nomeCompleto,
        dataNascimento: req.body.dataNascimento,
        tipoDocumento: req.body.tipoDocumento,
        numeroDocumento: req.body.numeroDocumento,
        paisEmissao: req.body.paisEmissao,
        documentoKey: keys[0],
        selfieKey: keys[1],
        livenessKey: keys[2],
      }).returning({ id: kycSubmissionsTable.id });

      // Aceite dos Termos para Criadoras na MESMA transação: se falhar, reverte tudo (o catch apaga os ficheiros enviados).
      await tx.insert(creatorTermsAcceptancesTable).values({
        userId,
        versao: req.body.aceiteCriadora.versao,
        kycSubmissionId: submissao.id,
        ip: aceiteIp,
        userAgent: aceiteUserAgent,
        origem: "tornar-criador",
      });

      // O tipo de conta NÃO muda aqui: o pedido fica na fila da administração (submissão pendente) e a conta continua pessoal até ser aprovada.
    });
  } catch (error) {
    await Promise.allSettled(uploadedKeys.map((key) => deletePrivate(key)));   // nenhum ficheiro órfão: se o pedido falha ou perde a corrida, as imagens enviadas apagam-se
    if (error instanceof KycConflitoEnvio) { res.status(409).json({ error: error.message, codigo: error.codigo }); return; }
    if (!(error instanceof DocumentoKycInvalidoError)) req.log?.error({ err: error }, "Erro ao guardar documentos KYC");
    const message = error instanceof DocumentoKycInvalidoError ? error.message : "Não foi possível guardar os documentos.";
    res.status(400).json({ error: message });
    return;
  }

  res.status(202).json({
    ok: true,
    estado: "em_analise",
    tipoConta: "pessoal",
    verificado: false,
    mensagem: "Pedido submetido com sucesso. A tua conta continua como utilizador normal até o pedido ser aprovado — serás notificado quando for decidido.",
  });
});

// ── Encerramento da própria conta ─────────────────────────────────────────────────────────────────────────────
// GET /users/me/encerramento: bloqueios resolúveis (sem revelar denúncias). POST /users/me/encerrar: confirma a password,
// encerra numa transação (lib/encerramento.ts) e termina a sessão. Limite: 5 tentativas por 15 minutos por utilizador.

const limiteEncerrar = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { error: "Demasiadas tentativas. Tenta novamente dentro de alguns minutos." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `user:${(req as AuthRequest).userId}`,
});

const encerrarSchema = z.object({ password: z.string().min(1, "Indica a tua password.").max(128) });

/**
 * GET /users/me/kyc: estado da última verificação de identidade da própria conta (para o passo inicial do KYC).
 * `nunca` | `pendente` | `aprovado` | `rejeitado`. O motivo só vem na recusa; nunca documento, nome nem chaves de ficheiros.
 */
router.get("/users/me/kyc", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    const [k] = await db.select({ status: kycSubmissionsTable.status, motivo: kycSubmissionsTable.motivoRejeicao, revistoEm: kycSubmissionsTable.revistoEm, submetidoEm: kycSubmissionsTable.submetidoEm })
      .from(kycSubmissionsTable).where(eq(kycSubmissionsTable.userId, req.userId!))
      .orderBy(desc(kycSubmissionsTable.submetidoEm), desc(kycSubmissionsTable.id)).limit(1);
    if (!k) { res.json({ estado: "nunca", motivo: null, revistoEm: null, submetidoEm: null }); return; }
    res.json({ estado: k.status, motivo: k.status === "rejeitado" ? k.motivo : null, revistoEm: k.revistoEm?.toISOString() ?? null, submetidoEm: k.submetidoEm.toISOString() });
  } catch (err) {
    req.log?.error(erroSeguro(err), "Erro ao ler o estado do KYC");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/users/me/encerramento", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  try {
    const [u] = await db.select({ id: usersTable.id, saldo: usersTable.saldo, ganhos: usersTable.ganhos, role: usersTable.role }).from(usersTable).where(eq(usersTable.id, req.userId!));
    if (!u) { res.status(404).json({ error: "Utilizador não encontrado" }); return; }
    const bloqueios = await bloqueiosDeEncerramento(db, u);
    res.json({ podeEncerrar: bloqueios.length === 0 && u.role !== "admin" && u.role !== "superadmin", bloqueios, janelaDias: JANELA_DIAS });
  } catch (err) {
    req.log?.error(erroSeguro(err), "Erro ao verificar o encerramento");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.post("/users/me/encerrar", requireAuth, limiteEncerrar, validate(encerrarSchema), async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  try {
    const [u] = await db.select({ passwordHash: usersTable.passwordHash, role: usersTable.role }).from(usersTable).where(eq(usersTable.id, userId));
    if (!u) { res.status(404).json({ error: "Utilizador não encontrado" }); return; }
    if (u.role === "admin" || u.role === "superadmin") { res.status(403).json({ error: "As contas de administrador não se encerram por aqui." }); return; }
    if (!(await comparePassword(req.body.password, u.passwordHash))) {
      res.status(403).json({ error: "Password incorreta.", codigo: "password_incorreta" });
      return;
    }
    const uaHeader = req.headers["user-agent"];
    const r = await encerrarConta({
      userId,
      ip: (req.ip ?? "").slice(0, 45) || null,
      userAgent: (typeof uaHeader === "string" ? uaHeader : "").slice(0, 400) || null,
    });
    desligarSockets(userId);
    clearRefreshCookie(res);
    res.json({ ok: true, apagarApos: r.apagarApos.toISOString(), janelaDias: JANELA_DIAS, mensagem: MSG_ENCERRADA_JANELA() });
  } catch (err) {
    if (err instanceof EncerramentoErro) {
      res.status(err.httpStatus).json({ error: err.message, ...(err.bloqueios ? { codigo: "encerramento_bloqueado", bloqueios: err.bloqueios } : {}) });
      return;
    }
    req.log?.error(erroSeguro(err), "Erro ao encerrar a conta");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Obter perfil por username
router.get("/users/:username", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const { username } = req.params;
  const viewerId = req.userId;

  const raw = Array.isArray(username) ? username[0] : username;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.username, raw.toLowerCase()));
  // Conta suspensa (inclui perfis retirados por denúncia) ou de administração: o perfil deixa de ser servido, igual a uma conta que não existe
  if (!user || !user.ativo || eContaAdmin(user)) { res.status(404).json({ error: "Utilizador não encontrado" }); return; }

  const [{ seguidores }] = await db.select({ seguidores: sql<number>`count(*)::int` }).from(followsTable).where(and(eq(followsTable.seguidoId, user.id), utilizadorAtivo(followsTable.seguidorId)));
  const [{ seguindo }] = await db.select({ seguindo: sql<number>`count(*)::int` }).from(followsTable).where(and(eq(followsTable.seguidorId, user.id), utilizadorAtivo(followsTable.seguidoId)));
  const [{ posts }] = await db.select({ posts: sql<number>`count(*)::int` }).from(postsTable).where(and(postsDoPerfilSql(user.id), postVisivelPara(await lerVisualizador(viewerId))));   // PR 23: inclui as publicações em colaboração

  let estaASeguir = false;
  let segueVoce = false;
  if (viewerId && viewerId !== user.id) {
    const [f] = await db.select().from(followsTable).where(and(eq(followsTable.seguidorId, viewerId), eq(followsTable.seguidoId, user.id)));
    estaASeguir = !!f;
    const [fBack] = await db.select().from(followsTable).where(and(eq(followsTable.seguidorId, user.id), eq(followsTable.seguidoId, viewerId)));
    segueVoce = !!fBack;
  }

  const podeVerConteudo = await canViewPrivateContent(user, viewerId, estaASeguir);

  res.json({
    id: user.id,
    username: user.username,
    nomeExibicao: user.nomeExibicao,
    bio: user.bio,
    avatarUrl: urlMedia(user.avatarUrl),
    capaUrl: urlMedia(user.capaUrl),
    link: linkSeguro(user.link),
    redesSociais: redesPublicas(user),
    tipoConta: user.tipoConta,
    verificado: user.verificado,
    privado: user.privado,
    // Só um booleano (nunca a hora do último acesso). Falso: conta pessoal, suspensa, presença desligada, perfil privado sem acesso ou bloqueio entre as contas.
    online: await onlineParaVisualizador(user, viewerId, podeVerConteudo),
    // Contagens ocultadas para contas privadas a não-seguidores
    totalSeguidores: podeVerConteudo ? (seguidores || 0) : null,
    totalSeguindo: podeVerConteudo ? (seguindo || 0) : null,
    totalPublicacoes: podeVerConteudo ? (posts || 0) : null,
    estaASeguir,
    segueVoce,
    criadoEm: user.criadoEm.toISOString(),
  });
});

// Seguir utilizador
router.post("/users/:username/follow", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  const raw = Array.isArray(req.params.username) ? req.params.username[0] : req.params.username;
  // Conta inexistente, inativa (encerrada, banida, suspensa), admin, a própria ou com bloqueio em qualquer sentido: a mesma resposta (não revela nada) e nada é gravado.
  const r = await seguirUtilizador(userId, { username: raw });
  if (!r.ok) { res.status(400).json({ error: "Inválido" }); return; }
  res.json({ ok: true });
});

// Deixar de seguir
router.delete("/users/:username/follow", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const userId = req.userId!;
  const raw = Array.isArray(req.params.username) ? req.params.username[0] : req.params.username;
  const [target] = await db.select().from(usersTable).where(eq(usersTable.username, raw.toLowerCase()));
  if (!target) { res.status(404).json({ error: "Não encontrado" }); return; }

  await db.delete(followsTable).where(and(eq(followsTable.seguidorId, userId), eq(followsTable.seguidoId, target.id)));
  res.json({ ok: true });
});

// Seguidores
router.get("/users/:username/followers", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const raw = Array.isArray(req.params.username) ? req.params.username[0] : req.params.username;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.username, raw.toLowerCase()));
  if (!user || eContaAdmin(user)) { res.status(404).json({ error: "Não encontrado" }); return; }

  if (!await canViewPrivateContent(user, req.userId)) {
    res.status(403).json({ error: "Esta conta é privada." }); return;
  }

  const followers = await db.select({ u: usersTable }).from(followsTable).innerJoin(usersTable, eq(followsTable.seguidorId, usersTable.id)).where(and(eq(followsTable.seguidoId, user.id), contaVisivel())).limit(50);   // seguidores: os fãs são legítimos (quem segue a criadora), mas nunca contas de administração
  const users = followers.map(f => ({
    id: f.u.id,
    username: f.u.username,
    nomeExibicao: f.u.nomeExibicao,
    avatarUrl: urlMedia(f.u.avatarUrl),
    verificado: f.u.verificado,
    tipoConta: f.u.tipoConta,
    estaASeguir: false,
    segueVoce: false,
    totalSeguidores: 0,
  }));
  res.json({ users, total: users.length, page: 1, hasMore: false });
});

// A seguir
router.get("/users/:username/following", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const raw = Array.isArray(req.params.username) ? req.params.username[0] : req.params.username;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.username, raw.toLowerCase()));
  if (!user || eContaAdmin(user)) { res.status(404).json({ error: "Não encontrado" }); return; }

  if (!await canViewPrivateContent(user, req.userId)) {
    res.status(403).json({ error: "Esta conta é privada." }); return;
  }

  const following = await db.select({ u: usersTable }).from(followsTable).innerJoin(usersTable, eq(followsTable.seguidoId, usersTable.id)).where(and(eq(followsTable.seguidorId, user.id), criadoresPublicos())).limit(50);   // a seguir: REGRA ÚNICA (só criadoras ativas, nunca admins nem fãs)
  const users = following.map(f => ({
    id: f.u.id,
    username: f.u.username,
    nomeExibicao: f.u.nomeExibicao,
    avatarUrl: urlMedia(f.u.avatarUrl),
    verificado: f.u.verificado,
    tipoConta: f.u.tipoConta,
    estaASeguir: false,
    segueVoce: false,
    totalSeguidores: 0,
  }));
  res.json({ users, total: users.length, page: 1, hasMore: false });
});

// Posts do utilizador
router.get("/users/:username/posts", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const raw = Array.isArray(req.params.username) ? req.params.username[0] : req.params.username;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.username, raw.toLowerCase()));
  if (!user || eContaAdmin(user)) { res.status(404).json({ error: "Não encontrado" }); return; }

  if (!await canViewPrivateContent(user, req.userId)) {
    res.status(403).json({ error: "Esta conta é privada." }); return;
  }

  // Paginação opcional (?page=&limit=), com os mesmos limites do /feed; sem ?page= devolve a primeira página.
  const page = Math.min(1000, Math.max(1, parseInt(String(req.query.page || "1")) || 1));
  const limit = Math.min(20, Math.max(1, parseInt(String(req.query.limit || "20")) || 20));
  try {
    res.json(await lerPostsDoAutor({ viewerId: req.userId!, autorId: user.id, page, limit }));
  } catch (err) {
    req.log?.error(erroSeguro(err), "Erro ao carregar as publicações do perfil");
    res.status(500).json({ error: "Erro interno." });
  }
});

export default router;
