import { LIMITE_APROVACAO_ADMIN } from "../lib/carregamento";
/**
 * Admin API routes — /api/admin/*
 *
 * Todas as rotas lêem/escrevem na base de dados real via Drizzle ORM.
 *
 * Segurança:
 *   - Todas as rotas (exceto /admin/auth/login) exigem requireAdmin (role: admin | superadmin).
 *   - Rate limiting aplicado ao nível do router (100 req/min por IP, 5/15min no login).
 *   - Todas as acções destrutivas escrevem no audit_log.
 */

import { usernameReservado } from "../lib/nomesReservados";
import { Router } from "express";
import { requireAdmin, type AdminRequest } from "../middlewares/requireAdmin.js";
import { signAdminToken, ADMIN_TOKEN_TTL_SEGUNDOS, DUMMY_HASH, hashPassword } from "../lib/auth.js";
import { problemaDaPasswordAdmin, gerarPasswordAdmin } from "../lib/regrasPassword.js";
import { alertarLoginAdmin, resumirDispositivo } from "../lib/alertaLoginAdmin.js";
import { chaveConta, chaveIp, segundosBloqueado, registarFalha, limparFalhasConta } from "../lib/adminLogin.js";
import { totpAtivo, totpObrigatorio, verificarSegundoPasso } from "../lib/adminTotp.js";
import { totpDisponivel, TotpIndisponivelError, TotpCifraError } from "../lib/totpCripto.js";
import { assinarPreAuth, lerPreAuth, preAuthJaUsado, consumirPreAuth, PREAUTH_TTL_SEGUNDOS } from "../lib/totpPreAuth.js";
import { avisarTotp } from "../lib/alertaTotpAdmin.js";
import { registarRotasTotp } from "./adminTotp.js";
import { signMediaUrl, verifyMediaUrl } from "../lib/media.js";
import {
  db,
  auditLogTable,
  usersTable,
  postsTable,
  postMediaTable,
  reportsTable,
  withdrawalRequestsTable,
  platformSettingsTable,
  subscriptionPlansTable,
  purchasesTable,
  followsTable,
  subscriptionsTable,
  kycSubmissionsTable,
  creatorTermsAcceptancesTable,
  accountClosuresTable,
  topupRequestsTable,
  notificationsTable,
  infracoesMais18Table,
  ajustesSaldoTable,
  boasVindasConfigTable,
  boasVindasEnviosTable,
  kursipayPagamentosTable,
  pagamentosExternosTable,
} from "@workspace/db";
import {
  eq,
  and,
  desc,
  asc,
  or,
  ilike,
  sql,
  gte,
  count,
  sum,
  isNotNull,
  isNull,
  inArray,
  notInArray,
} from "drizzle-orm";
import bcrypt from "bcryptjs";
import { getPrivateSignedUrl, getPublicUrl, isPrivateStorageKey, isPaidKey, isPrivateStorageConfigured, resolveMediaUrl, urlMedia, urlParaServidor, PROVA_URL_TTL_SECONDS } from "../lib/storage.js";
import { estadoRetiradaMensagem, excertoParaAdmin, reporMensagem, retiradaAutoDestaDenuncia } from "../lib/denunciaMensagem.js";
import {
  TARGET_TYPES, TARGET_LABEL, alvoSuportado, rotuloAlvo, lerAlvo, retirarAlvo, restaurarAlvo, notificarSistema, TakedownError, type TargetType,
} from "../lib/takedown.js";
import { eliminarPost, responderErroEliminacao } from "../lib/provaProtegida.js";
import { reabrirConta, EncerramentoErro, mensagemContaEncerrada, CODIGO_CONTA_ENCERRADA } from "../lib/encerramento.js";
import { banirConta, BanimentoErro, MSG_CONTA_BANIDA } from "../lib/banimento.js";
import { emailLegal } from "../lib/encerramento.js";
import { casoAtivoDaConta } from "../lib/menores.js";
import { erroSeguro } from "../lib/erroSeguro.js";
import { idDe, paginacaoDe, MSG_PAGINACAO_INVALIDA } from "../lib/params.js";
import { enviarEmail, lerConfigEmail, type MotivoFalha } from "../lib/email.js";
import { suspenderConta, desligarSockets, MSG_CONTA_SUSPENSA, CODIGO_CONTA_SUSPENSA } from "../lib/suspensao.js";
import { marcarMais18PorAdmin, anularInfracao, contarInfracoesAtivas, efeitosAposCommit, isTipoMais18 } from "../lib/infracoesMais18.js";
import { REGISTOS_KEY, registosAbertosDe } from "../lib/registos.js";
import { lerSeguirOficial, SEGUIR_OFICIAL } from "../lib/seguirOficial.js";
import { lerConfigBoasVindas, boasVindasLigadas } from "../lib/boasVindas.js";
import { COMMISSION_KEY, lerTaxaGlobal, taxaValida, taxaComDuasCasas } from "../lib/commission.js";
import { listarColaboracoes, detalheColaboracao, ESTADOS_COLAB_ADMIN } from "../lib/adminColab.js";
import { postVisivel } from "../lib/takedown.js";

// ── Audit log helper ─────────────────────────────────────────────────────────

async function logAudit(
  req: AdminRequest,
  action: string,
  targetType: string | null,
  targetId: number | null,
  details: Record<string, unknown>
): Promise<void> {
  try {
    await db.insert(auditLogTable).values({
      adminId: req.adminId!,
      action,
      targetType: targetType ?? undefined,
      targetId: targetId ?? undefined,
      details,
      ipAddress: req.ip ?? null,
    });
  } catch (err) {
    (req as any).log?.error({ err }, `logAudit falhou: ${action}`);
  }
}

/** Grava o audit DENTRO da transação da ação: se falhar, a ação desfaz-se e o admin recebe erro (nunca há ação sem rasto). */
async function auditNaTransacao(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  req: AdminRequest,
  action: string,
  targetType: string | null,
  targetId: number | null,
  details: Record<string, unknown>,
): Promise<number> {
  const [linha] = await tx.insert(auditLogTable).values({
    adminId: req.adminId!, action, targetType: targetType ?? undefined, targetId: targetId ?? undefined, details, ipAddress: req.ip ?? null,
  }).returning({ id: auditLogTable.id });
  return linha.id;
}

// ── Paginação helper ──────────────────────────────────────────────────────────

function paginate<T>(items: T[], total: number, page: number, limit: number) {
  return {
    data: items,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    hasMore: (page - 1) * limit + items.length < total,
  };
}

// ── Mapeamento ativo boolean → estado string ──────────────────────────────────

function mapEstado(ativo: boolean, encerradaEm?: Date | null, banidaEm?: Date | null): string {
  if (banidaEm) return "banida";
  if (encerradaEm) return "encerrada";
  return ativo ? "ativo" : "suspenso";
}

function mapUser(u: typeof usersTable.$inferSelect) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    nomeExibicao: u.nomeExibicao,
    bio: u.bio ?? null,
    avatarUrl: urlMedia(u.avatarUrl ?? null),
    capaUrl: urlMedia(u.capaUrl ?? null),
    tipoConta: u.tipoConta,
    verificado: u.verificado,
    privado: u.privado,
    role: u.role,
    estado: mapEstado(u.ativo, u.encerradaEm, u.banidaEm),
    saldo: Number(u.saldo),
    ganhos: Number(u.ganhos),
    comissaoPersonalizada: u.comissaoPersonalizada !== null && u.comissaoPersonalizada !== undefined
      ? Number(u.comissaoPersonalizada)
      : null,
    criadoEm: u.criadoEm,
  };
}

const router = Router();

// ── Rate limiting ─────────────────────────────────────────────────────────────

const requestCounts = new Map<string, { count: number; resetAt: number }>();
function rateLimit(req: AdminRequest, res: any, next: any) {
  const ip = req.ip ?? "unknown";
  const now = Date.now();
  const entry = requestCounts.get(ip);
  if (!entry || entry.resetAt < now) {
    requestCounts.set(ip, { count: 1, resetAt: now + 60_000 });
    return next();
  }
  entry.count++;
  if (entry.count > 100) {
    return void res.status(429).json({ error: "Demasiadas requisições. Tente novamente em 1 minuto." });
  }
  next();
}

// ── Signed media proxy ───────────────────────────────────────────────────────

router.get("/admin/media", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const { url, exp, sig } = req.query as Record<string, string>;
  const rawUrl = verifyMediaUrl(url, exp, sig);
  if (!rawUrl) {
    return void res.status(403).json({ error: "URL de media inválido ou expirado." });
  }
  try {
    // O CDN público exige token: assina o URL (se for nosso) antes de ir buscar o ficheiro.
    const upstream = await fetch(urlParaServidor(rawUrl));
    if (!upstream.ok) return void res.status(502).json({ error: "Não foi possível obter o recurso." });
    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
    const contentLength = upstream.headers.get("content-length");
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "no-store");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    const reader = upstream.body?.getReader();
    if (!reader) return void res.status(502).end();
    const pump = async (): Promise<void> => {
      const { done, value } = await reader.read();
      if (done) { res.end(); return; }
      res.write(value);
      return pump();
    };
    await pump();
  } catch {
    if (!res.headersSent) res.status(502).json({ error: "Erro ao obter o recurso." });
  }
});

// ── Login ────────────────────────────────────────────────────────────────────

/** Auditoria do login de admin (só contas de admin existentes: audit_log.admin_id é obrigatório). Nunca leva palavra-passe nem hash. */
async function auditLogin(adminId: number, action: string, ip: string | undefined, details: Record<string, unknown>, alvoId?: number): Promise<number> {
  const [r] = await db.insert(auditLogTable).values({ adminId, action, targetType: "user", targetId: alvoId ?? adminId, details, ipAddress: ip ?? null }).returning({ id: auditLogTable.id });
  return r.id;
}

/** Cria a sessão de admin (token + linha em admin_sessoes) e responde com o utilizador. `mfa`: a sessão passou o 2.º passo. Só chamada com a identidade já provada. */
async function abrirSessaoAdmin(req: any, res: any, user: any, opcoes: { mfa: boolean; via?: "totp" | "recuperacao"; ativacaoNecessaria?: boolean }): Promise<void> {
  const { token, jti } = signAdminToken({ userId: user.id, username: user.username, role: user.role, ...(opcoes.mfa ? { mfa: true } : {}) });
  await db.execute(sql`delete from admin_sessoes where expira_em <= now()`);
  await db.execute(sql`insert into admin_sessoes (jti, user_id, expira_em) values (${jti}, ${user.id}, now() + make_interval(secs => ${ADMIN_TOKEN_TTL_SEGUNDOS}))`);
  await limparFalhasConta(chaveConta(String(user.email).trim().toLowerCase()));
  const dispositivo = resumirDispositivo(req.headers["user-agent"]);
  const auditId = await auditLogin(user.id, "admin_login_ok", req.ip, { role: user.role, dispositivo, ...(opcoes.mfa ? { mfa: true } : {}) });
  res.setHeader("Cache-Control", "no-store");
  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      nomeExibicao: user.nomeExibicao ?? user.username,
      email: user.email,
      role: user.role,
      avatarUrl: urlMedia(user.avatarUrl ?? null),
      trocaPasswordObrigatoria: user.trocaPasswordObrigatoria,   // true: a sessão só serve para trocar a palavra-passe (o painel mostra só o formulário)
    },
    expiresIn: ADMIN_TOKEN_TTL_SEGUNDOS, // segundos: duração absoluta do token de admin (15 min)
    ...(opcoes.ativacaoNecessaria ? { totpAtivacaoNecessaria: true } : {}),
  });
  // A6: alerta por email DEPOIS de responder (nunca bloqueia nem falha o login; a função nunca lança). Só aqui: login com sucesso.
  void alertarLoginAdmin({ adminId: user.id, email: user.email, ip: req.ip, dispositivo, auditId, segundoPasso: opcoes.mfa ? (opcoes.via ?? "totp") : null }).catch(() => {});
}

router.post("/admin/auth/login", async (req, res): Promise<void> => {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
    res.status(400).json({ error: "Email e password são obrigatórios" });
    return;
  }
  const RECUSA = { error: "Credenciais inválidas" };   // a MESMA resposta para conta inexistente, palavra-passe errada e conta bloqueada
  // lower(users.email) = email recebido em minúsculas: funciona com emails guardados com maiúsculas (nunca bloqueia uma conta existente).
  const emailN = String(email).trim().toLowerCase();
  const ip = chaveIp(req.ip), chave = chaveConta(emailN);
  const log = (req as any).log;
  try {
    const bloq = await segundosBloqueado(chave, ip);
    if (bloq.ip > 0) {
      // IP bloqueado (independente da conta: não revela nada sobre contas). Só registo interno: sem escrever na auditoria por pedido.
      log?.warn({ motivo: "ip_bloqueado", segundos: bloq.ip }, "login de admin recusado");
      res.setHeader("Retry-After", String(bloq.ip));
      res.status(429).json({ error: "Demasiadas tentativas de login. Tente novamente mais tarde." });
      return;
    }
    const [user] = await db
      .select()
      .from(usersTable)
      .where(sql`lower(${usersTable.email}) = ${emailN}`)
      .orderBy(usersTable.id)
      .limit(1);
    const eAdmin = !!user && (user.role === "admin" || user.role === "superadmin");

    // Falha de credenciais: conta (mesmo inexistente) e IP; auditoria só se a conta é de admin. O motivo exato fica só no registo interno.
    const falhou = async (motivo: "conta_inexistente" | "sem_papel_admin" | "password_errada" | "conta_bloqueada"): Promise<void> => {
      log?.warn({ motivo }, "login de admin recusado");
      if (motivo === "conta_bloqueada") { res.status(401).json(RECUSA); return; }   // não conta: um bloqueio não se prolonga
      const rc = await registarFalha("conta", chave), ri = await registarFalha("ip", ip);
      if (eAdmin) {
        await auditLogin(user.id, "admin_login_falhou", req.ip, { falhasSeguidas: rc.falhas });
        if (rc.bloqueouAgora) await auditLogin(user.id, "admin_login_bloqueado", req.ip, { escopo: "conta", minutos: rc.minutos, nivel: rc.nivel });
        if (ri.bloqueouAgora) await auditLogin(user.id, "admin_login_bloqueado", req.ip, { escopo: "ip", minutos: ri.minutos, nivel: ri.nivel });
      }
      if (rc.bloqueouAgora || ri.bloqueouAgora) log?.warn({ escopo: rc.bloqueouAgora ? "conta" : "ip", minutos: (rc.bloqueouAgora ? rc : ri).minutos }, "login de admin: bloqueio aplicado");
      res.status(401).json(RECUSA);
    };

    if (!eAdmin) {
      // Conta inexistente ou sem papel de admin: corre o bcrypt na mesma (custo igual) para o tempo não revelar que o email existe.
      await bcrypt.compare(String(password), DUMMY_HASH);
      await falhou(user ? "sem_papel_admin" : "conta_inexistente");
      return;
    }
    if (bloq.conta > 0) {
      // Conta bloqueada: a palavra-passe certa também é recusada. bcrypt na mesma (tempo igual).
      await bcrypt.compare(String(password), DUMMY_HASH);
      await falhou("conta_bloqueada");
      return;
    }
    const passwordOk = await bcrypt.compare(String(password), user.passwordHash);
    if (!passwordOk) { await falhou("password_errada"); return; }
    // Conta suspensa, encerrada ou banida: SÓ depois de a palavra-passe estar certa, e SEM token (mesmas mensagens do login normal).
    if (!user.ativo) {
      if (user.banidaEm) { res.status(403).json({ error: MSG_CONTA_BANIDA, codigo: CODIGO_CONTA_ENCERRADA }); return; }
      if (user.encerradaEm) { res.status(403).json({ error: await mensagemContaEncerrada(db, user.id), codigo: CODIGO_CONTA_ENCERRADA }); return; }
      res.status(403).json({ error: MSG_CONTA_SUSPENSA, codigo: CODIGO_CONTA_SUSPENSA });
      return;
    }
    // A4a: conta com TOTP ativo → NENHUMA sessão ainda: devolve só um pré-token de curta duração (finalidade exclusiva «totp», não serve como sessão em nenhuma rota).
    // As falhas de palavra-passe NÃO se limpam aqui (senão a palavra-passe certa repunha a contagem das falhas de TOTP): limpam-se no fim do 2.º passo.
    if (await totpAtivo(user.id)) {
      if (!totpDisponivel()) { res.status(503).json({ error: "Serviço temporariamente indisponível." }); return; }
      const pre = assinarPreAuth(user.id);
      res.setHeader("Cache-Control", "no-store");
      res.json({ totpNecessario: true, preAuth: pre.token, expiresIn: PREAUTH_TTL_SEGUNDOS });
      return;
    }
    await abrirSessaoAdmin(req, res, user, { mfa: false, ativacaoNecessaria: await totpObrigatorio() });
  } catch (err) {
    // Falha da BD (ou das tabelas de proteção por aplicar): nega (fail-closed), sem detalhes.
    log?.error({ err: err instanceof Error ? err.name : "erro" }, "login de admin: erro interno (a negar)");
    if (!res.headersSent) res.status(503).json({ error: "Serviço temporariamente indisponível." });
  }
});

/**
 * 2.º passo do login (A4a): pré-token + código TOTP OU código de recuperação. Fora do guard (ainda não há sessão). O pré-token é de uso único (consumido ANTES de verificar o código).
 * A mesma resposta genérica para código errado, expirado, repetido, pré-token inválido ou usado. As falhas contam para o bloqueio A3 (conta e IP), tal como as da palavra-passe.
 */
router.post("/admin/auth/login/totp", async (req, res): Promise<void> => {
  const RECUSA = { error: "Código inválido ou expirado." };
  const ip = chaveIp(req.ip), log = (req as any).log;
  const { preAuth, codigo, recuperacao } = req.body ?? {};
  try {
    if (!totpDisponivel()) { res.status(503).json({ error: "Serviço temporariamente indisponível." }); return; }
    const pre = lerPreAuth(preAuth);
    const [user] = pre ? await db.select().from(usersTable).where(eq(usersTable.id, pre.userId)).limit(1) : [];
    const chave = user ? chaveConta(String(user.email).trim().toLowerCase()) : "";
    const bloq = await segundosBloqueado(chave || "-", ip);
    if (bloq.ip > 0) { res.setHeader("Retry-After", String(bloq.ip)); res.status(429).json({ error: "Demasiadas tentativas de login. Tente novamente mais tarde." }); return; }
    const falha = async (motivo: string): Promise<void> => {
      log?.warn({ motivo }, "2.º passo do login de admin recusado");
      const ri = await registarFalha("ip", ip);
      let rc: { bloqueouAgora: boolean; minutos?: number; nivel?: number; falhas: number } | null = null;
      if (user) {
        rc = await registarFalha("conta", chave);
        await auditLogin(user.id, "admin_totp_falhou", req.ip, { falhasSeguidas: rc.falhas, via: recuperacao !== undefined ? "recuperacao" : "totp" });
        if (rc.bloqueouAgora) await auditLogin(user.id, "admin_login_bloqueado", req.ip, { escopo: "conta", minutos: rc.minutos, nivel: rc.nivel, origem: "totp" });
        if (ri.bloqueouAgora) await auditLogin(user.id, "admin_login_bloqueado", req.ip, { escopo: "ip", minutos: ri.minutos, nivel: ri.nivel, origem: "totp" });
      }
      res.status(401).json(RECUSA);
    };
    if (!pre || !user) { await falha("pre_auth_invalido"); return; }
    if (await preAuthJaUsado(pre.jti)) { await falha("pre_auth_usado"); return; }
    if (bloq.conta > 0) { res.status(401).json(RECUSA); return; }   // conta bloqueada: não conta (o bloqueio não se prolonga)
    if (!(await consumirPreAuth(pre))) { await falha("pre_auth_usado"); return; }
    if (!(user.role === "admin" || user.role === "superadmin") || !user.ativo || !(await totpAtivo(user.id))) { res.status(401).json(RECUSA); return; }
    const r = await verificarSegundoPasso(user.id, recuperacao !== undefined ? { recuperacao } : { codigo });
    if (!r.ok) { await falha("codigo_errado"); return; }
    const dispositivo = resumirDispositivo(req.headers["user-agent"]);
    await auditLogin(user.id, "admin_totp_login_ok", req.ip, { via: r.via, dispositivo });
    if (r.via === "recuperacao") {
      await auditLogin(user.id, "admin_totp_recuperacao_usada", req.ip, { restantes: r.restantes ?? null, dispositivo });
      void avisarTotp({ adminId: user.id, email: user.email, evento: "recuperacao_usada", ip: req.ip, dispositivo }).catch(() => {});
    }
    await abrirSessaoAdmin(req, res, user, { mfa: true, via: r.via });
  } catch (err) {
    if (err instanceof TotpIndisponivelError || err instanceof TotpCifraError) log?.error({ codigo: "totp_indisponivel" }, "2.º passo do login de admin: TOTP indisponível (a negar)");
    else log?.error({ err: err instanceof Error ? err.name : "erro" }, "2.º passo do login de admin: erro interno (a negar)");
    if (!res.headersSent) res.status(503).json({ error: "Serviço temporariamente indisponível." });
  }
});

router.use("/admin", rateLimit, requireAdmin);

registarRotasTotp(router, { auditLogin });

// ── Administradores (SÓ superadmin): listar, criar e redefinir a palavra-passe inicial de um admin ──────────────────────────────────────────────
// Tudo passa por requireAdmin (sessão de admin, inatividade, troca obrigatória) e o role vem da BD (req.adminRole). O role criado é SEMPRE «admin»; só se atua sobre
// contas «admin» (nunca superadmin nem a própria). A palavra-passe inicial é escrita pelo superadmin ou gerada pelo sistema; a gerada vai UMA vez na resposta (no-store)
// e nunca é guardada, registada nem recuperável. Nem a palavra-passe nem o hash entram em respostas (exceto essa) nem no audit_log.
const soSuperadmin = (req: AdminRequest, res: any, acao: string): boolean => {
  if (req.adminRole === "superadmin") return true;
  res.status(403).json({ error: `Apenas o superadmin pode ${acao}.` });
  return false;
};

/** Resolve a palavra-passe inicial do pedido: «escrever» (valida as regras) ou «gerar». Devolve a mensagem de erro (400) ou a palavra-passe e se foi gerada. */
function passwordInicialDoPedido(body: any, ctx: { email: string; username: string }): { erro: string; codigo: string } | { password: string; gerada: boolean } {
  const modo = body?.modo;
  if (modo === "gerar") return { password: gerarPasswordAdmin(ctx), gerada: true };
  if (modo === "escrever") {
    const p = body?.password;
    if (typeof p !== "string" || p === "") return { erro: "Indica a palavra-passe inicial.", codigo: "password_em_falta" };
    const problema = problemaDaPasswordAdmin(p, ctx);
    return problema ? { erro: problema, codigo: "password_fraca" } : { password: p, gerada: false };
  }
  return { erro: "Escolhe como definir a palavra-passe inicial: «escrever» ou «gerar».", codigo: "modo_invalido" };
}

router.get("/admin/administradores", async (req: AdminRequest, res): Promise<void> => {
  if (!soSuperadmin(req, res, "ver a lista de administradores")) return;
  try {
    const linhas = await db.select({
      id: usersTable.id, username: usersTable.username, email: usersTable.email, role: usersTable.role, ativo: usersTable.ativo,
      criadoEm: usersTable.criadoEm, trocaPasswordPendente: usersTable.trocaPasswordObrigatoria,
    }).from(usersTable).where(inArray(usersTable.role, ["admin", "superadmin"])).orderBy(usersTable.id);
    await logAudit(req, "administradores_lista_vista", "platform", null, { total: linhas.length });
    res.setHeader("Cache-Control", "no-store");
    res.json({ data: linhas });
  } catch (err) {
    (req as any).log?.error({ err: err instanceof Error ? err.name : "erro" }, "Erro ao listar administradores");
    res.status(500).json({ error: "Erro interno do servidor." });
  }
});

router.post("/admin/administradores", async (req: AdminRequest, res): Promise<void> => {
  if (!soSuperadmin(req, res, "criar administradores")) return;
  const { email, username, role } = req.body ?? {};
  if (role !== undefined && role !== "admin") { res.status(400).json({ error: "Só é possível criar administradores (role «admin»): a criação de superadmin não existe por aqui.", codigo: "role_invalido" }); return; }
  const emailN = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (emailN.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailN)) { res.status(400).json({ error: "Email inválido.", codigo: "email_invalido" }); return; }
  const usernameN = typeof username === "string" ? username.trim().toLowerCase() : "";
  if (usernameN.length < 3 || usernameN.length > 50 || !/^[a-z0-9_]+$/.test(usernameN)) { res.status(400).json({ error: "Nome de utilizador inválido (3 a 50 caracteres: letras, números e _).", codigo: "username_invalido" }); return; }
  try {
    const inicial = passwordInicialDoPedido(req.body, { email: emailN, username: usernameN });
    if ("erro" in inicial) { res.status(400).json({ error: inicial.erro, codigo: inicial.codigo }); return; }
    const [dup] = (await db.execute(sql`select (select count(*) from users where lower(email) = ${emailN})::int as por_email, (select count(*) from users where lower(username) = ${usernameN})::int as por_username`)).rows as { por_email: number; por_username: number }[];
    if (dup.por_email > 0) { res.status(409).json({ error: "Já existe uma conta com este email.", codigo: "email_existente" }); return; }
    if (dup.por_username > 0) { res.status(409).json({ error: "Já existe uma conta com este nome de utilizador.", codigo: "username_existente" }); return; }
    const hash = await hashPassword(inicial.password);
    const novo = await db.transaction(async (tx) => {
      // role fixo «admin»; nasce com a troca obrigatória, sem email verificado e fora do fluxo de registo (sem aceites legais nem Google), como o criar-admin.mjs
      const [u] = await tx.insert(usersTable).values({ username: usernameN, email: emailN, passwordHash: hash, nomeExibicao: usernameN, role: "admin", trocaPasswordObrigatoria: true }).returning({ id: usersTable.id });
      await auditNaTransacao(tx, req, "admin_criado_painel", "user", u.id, { role: "admin", modo: inicial.gerada ? "gerada" : "escrita", trocaObrigatoria: true });
      return u;
    });
    res.setHeader("Cache-Control", "no-store");
    // PR 33: os administradores PODEM usar nomes reservados (é assim que existem «admin», «suporte»…); a resposta avisa.
    const aviso = usernameReservado(usernameN) ? "Atenção: este nome de utilizador está na lista de nomes reservados. Só contas criadas por administradores o podem usar; fica criado." : undefined;
    res.status(201).json({ id: novo.id, username: usernameN, email: emailN, role: "admin", trocaPasswordObrigatoria: true, ...(inicial.gerada ? { passwordGerada: inicial.password } : {}), ...(aviso ? { aviso } : {}) });
  } catch (err: any) {
    if (err?.code === "23505" || err?.cause?.code === "23505") { res.status(409).json({ error: "O email ou o nome de utilizador foram ocupados entretanto.", codigo: "duplicado" }); return; }
    (req as any).log?.error({ err: err instanceof Error ? err.name : "erro" }, "Erro ao criar administrador");
    res.status(500).json({ error: "Erro interno do servidor." });
  }
});

router.post("/admin/administradores/:id/redefinir-password", async (req: AdminRequest, res): Promise<void> => {
  if (!soSuperadmin(req, res, "redefinir a palavra-passe de um administrador")) return;
  const alvoId = idDe(req.params.id);
  if (!alvoId) { res.status(400).json({ error: "Identificador inválido." }); return; }
  try {
    const [alvo] = await db.select({ id: usersTable.id, role: usersTable.role, email: usersTable.email, username: usersTable.username }).from(usersTable).where(eq(usersTable.id, alvoId)).limit(1);
    if (!alvo || (alvo.role !== "admin" && alvo.role !== "superadmin")) { res.status(404).json({ error: "Administrador não encontrado." }); return; }
    if (alvo.id === req.adminId) { res.status(403).json({ error: "A tua própria palavra-passe altera-se em «Alterar palavra-passe».", codigo: "propria_conta" }); return; }
    if (alvo.role !== "admin") { res.status(403).json({ error: "Não se redefine a palavra-passe de um superadmin.", codigo: "alvo_superadmin" }); return; }
    const inicial = passwordInicialDoPedido(req.body, { email: alvo.email.trim().toLowerCase(), username: alvo.username });
    if ("erro" in inicial) { res.status(400).json({ error: inicial.erro, codigo: inicial.codigo }); return; }
    const hash = await hashPassword(inicial.password);
    await db.transaction(async (tx) => {
      // password_alterada_em invalida os tokens e os refresh tokens do admin; as sessões de admin apagam-se; a troca volta a ser obrigatória
      await tx.update(usersTable).set({ passwordHash: hash, passwordAlteradaEm: new Date(), trocaPasswordObrigatoria: true }).where(and(eq(usersTable.id, alvo.id), eq(usersTable.role, "admin")));
      await tx.execute(sql`delete from admin_sessoes where user_id = ${alvo.id}`);
      await auditNaTransacao(tx, req, "admin_senha_redefinida", "user", alvo.id, { modo: inicial.gerada ? "gerada" : "escrita", trocaObrigatoria: true, sessoesInvalidadas: true });
    });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, id: alvo.id, trocaPasswordObrigatoria: true, ...(inicial.gerada ? { passwordGerada: inicial.password } : {}) });
  } catch (err) {
    (req as any).log?.error({ err: err instanceof Error ? err.name : "erro" }, "Erro ao redefinir a palavra-passe de um administrador");
    res.status(500).json({ error: "Erro interno do servidor." });
  }
});

// ── Troca da própria palavra-passe (admin) ───────────────────────────────────
// Exige a atual (falhas contam no bloqueio do login de admin: mesma conta e mesmo IP, sem canal paralelo), recusa nova igual à atual, aplica as regras de
// criar-admin.mjs, guarda só o hash bcrypt (custo 12), limpa a marca de troca obrigatória, invalida TODAS as sessões anteriores (password_alterada_em +
// admin_sessoes) e devolve um token novo para a sessão atual continuar. O 400 (nunca 401) evita que o painel trate a palavra-passe errada como sessão expirada.
router.post("/admin/auth/password", async (req: AdminRequest, res): Promise<void> => {
  const { atual, nova, confirmacao } = req.body ?? {};
  if ([atual, nova, confirmacao].some((x) => typeof x !== "string" || x === "")) {
    res.status(400).json({ error: "Palavra-passe atual, nova e confirmação são obrigatórias." });
    return;
  }
  const ip = chaveIp(req.ip), log = (req as any).log;
  const MSG_ATUAL = { error: "A palavra-passe atual está incorreta.", codigo: "password_atual_incorreta" };
  try {
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.adminId!)).limit(1);
    if (!user) { res.status(401).json({ error: "Sessão terminada. Faz login novamente." }); return; }
    const chave = chaveConta(user.email.trim().toLowerCase());
    const bloq = await segundosBloqueado(chave, ip);
    if (bloq.ip > 0) {
      log?.warn({ motivo: "ip_bloqueado" }, "troca de palavra-passe de admin recusada");
      res.setHeader("Retry-After", String(bloq.ip));
      res.status(429).json({ error: "Demasiadas tentativas. Tente novamente mais tarde." });
      return;
    }
    if (bloq.conta > 0) {   // conta bloqueada: igual a «atual errada», sem contar nem prolongar
      await bcrypt.compare(atual, DUMMY_HASH);
      log?.warn({ motivo: "conta_bloqueada" }, "troca de palavra-passe de admin recusada");
      res.status(400).json(MSG_ATUAL);
      return;
    }
    if (!(await bcrypt.compare(atual, user.passwordHash))) {
      const rc = await registarFalha("conta", chave), ri = await registarFalha("ip", ip);
      await auditLogin(user.id, "admin_senha_atual_errada", req.ip, { falhasSeguidas: rc.falhas });
      if (rc.bloqueouAgora) await auditLogin(user.id, "admin_login_bloqueado", req.ip, { escopo: "conta", minutos: rc.minutos, nivel: rc.nivel, origem: "troca_password" });
      if (ri.bloqueouAgora) await auditLogin(user.id, "admin_login_bloqueado", req.ip, { escopo: "ip", minutos: ri.minutos, nivel: ri.nivel, origem: "troca_password" });
      log?.warn({ motivo: "atual_errada" }, "troca de palavra-passe de admin recusada");
      res.status(400).json(MSG_ATUAL);
      return;
    }
    if (nova !== confirmacao) { res.status(400).json({ error: "A confirmação não coincide com a nova palavra-passe.", codigo: "confirmacao_diferente" }); return; }
    if (nova === atual) { res.status(400).json({ error: "A nova palavra-passe tem de ser diferente da atual.", codigo: "igual_a_atual" }); return; }
    const problema = problemaDaPasswordAdmin(nova, { email: user.email.trim().toLowerCase(), username: user.username });
    if (problema) { res.status(400).json({ error: problema, codigo: "password_fraca" }); return; }

    const hash = await hashPassword(nova);
    const alteradaEm = new Date();
    const { token, jti } = signAdminToken({ userId: user.id, username: user.username, role: user.role, ...((await totpAtivo(user.id)) ? { mfa: true } : {}) }, Math.floor(alteradaEm.getTime() / 1000) + 1);
    await db.transaction(async (tx) => {
      await tx.update(usersTable).set({ passwordHash: hash, passwordAlteradaEm: alteradaEm, trocaPasswordObrigatoria: false }).where(eq(usersTable.id, user.id));
      await tx.execute(sql`delete from admin_sessoes where user_id = ${user.id}`);
      await tx.execute(sql`insert into admin_sessoes (jti, user_id, expira_em) values (${jti}, ${user.id}, now() + make_interval(secs => ${ADMIN_TOKEN_TTL_SEGUNDOS}))`);
      await tx.insert(auditLogTable).values({ adminId: user.id, action: "admin_senha_alterada", targetType: "user", targetId: user.id, details: { outrasSessoesInvalidadas: true, estavaObrigatoria: user.trocaPasswordObrigatoria }, ipAddress: req.ip ?? null });
    });
    await limparFalhasConta(chave);
    res.json({ ok: true, token, expiresIn: ADMIN_TOKEN_TTL_SEGUNDOS });
  } catch (err) {
    log?.error({ err: err instanceof Error ? err.name : "erro" }, "troca de palavra-passe de admin: erro interno");
    if (!res.headersSent) res.status(503).json({ error: "Serviço temporariamente indisponível." });
  }
});

/**
 * Carregamentos CREDITADOS (topup_requests com status «aprovado»; cada pedido conta uma só vez) para o Financeiro e o Dashboard: UMA só leitura, para os dois ecrãs nunca divergirem.
 * PRODUÇÃO vs TESTE: a única marca de sandbox na base é kursipay_pagamentos.ambiente (UNIQUE por pedido, por isso o LEFT JOIN não duplica linhas); um carregamento cujo
 * pagamento kursiPay não é de produção conta em `sandbox`, FORA dos totais. Os outros canais (manual, AppyPay, Sellorapay) não têm ambiente de testes na base e contam como produção.
 * Só lê: não altera nem apaga nada. «Taxas pagas aos fornecedores» = soma dos taxa_fee JÁ GUARDADOS (só produção); sem nenhuma guardada devolve null (nunca se estima).
 */
async function lerCarregamentos(inicioMes: Date) {
  const r = await db.execute(sql`
    select t.payment_method as canal,
           (kp.ambiente is not null and kp.ambiente <> 'production') as sandbox,
           coalesce(sum(t.amount), 0)::text as total,
           coalesce(sum(t.amount) filter (where coalesce(t.processado_em, t.criado_em) >= ${inicioMes.toISOString()}::timestamp), 0)::text as mes,
           count(*)::int as n,
           coalesce(sum(t.taxa_fee), 0)::text as fee,
           count(t.taxa_fee)::int as n_fee
      from topup_requests t
      left join kursipay_pagamentos kp on kp.topup_request_id = t.id
     where t.status = 'aprovado'
     group by 1, 2`);
  const linhas = ((r as any).rows ?? []) as { canal: string; sandbox: boolean; total: string; mes: string; n: number; fee: string; n_fee: number }[];
  const porCanal = { manual: 0, appypay: 0, kursipay: 0, sellorapay: 0 }, porCanalMes = { manual: 0, appypay: 0, kursipay: 0, sellorapay: 0 };
  const sandbox = { total: 0, mes: 0, n: 0 };
  let taxas = 0, nTaxas = 0;
  for (const l of linhas) {
    if (l.sandbox) { sandbox.total += Number(l.total); sandbox.mes += Number(l.mes); sandbox.n += Number(l.n); continue; }
    const k = l.canal === "gpo" || l.canal === "ref" ? "appypay" : (l.canal as keyof typeof porCanal);
    if (!(k in porCanal)) continue;
    porCanal[k] += Number(l.total); porCanalMes[k] += Number(l.mes);
    taxas += Number(l.fee); nTaxas += Number(l.n_fee);
  }
  const arred = (x: number) => Math.round(x * 100) / 100;
  return {
    totalCreditado: Object.values(porCanal).reduce((a, b) => a + b, 0),
    creditadoMes: Object.values(porCanalMes).reduce((a, b) => a + b, 0),
    porCanal, porCanalMes,
    sandbox,
    taxasFornecedores: nTaxas > 0 ? { total: arred(taxas), n: nTaxas } : null,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// DASHBOARD
// ────────────────────────────────────────────────────────────────────────────

router.get("/admin/dashboard/kpis", async (req, res) => {
  try {
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);

    const [
      [{ totalUtilizadores }],
      [{ totalCriadores }],
      [{ novosHoje }],
      [{ postsHoje }],
      [{ denunciasPendentes }],
      [{ denunciasUrgentes, urgenteMaisAntigaEm }],
      [{ levantamentosPendentes }],
      [{ receitaTotal }],
      [{ comissaoMes }],
    ] = await Promise.all([
      db.select({ totalUtilizadores: count() }).from(usersTable)
        .where(notInArray(usersTable.role, ['admin', 'superadmin'])),
      db.select({ totalCriadores: count() }).from(usersTable)
        .where(and(eq(usersTable.tipoConta, "criador"), notInArray(usersTable.role, ['admin', 'superadmin']))),
      db.select({ novosHoje: count() }).from(usersTable)
        .where(and(gte(usersTable.criadoEm, hoje), notInArray(usersTable.role, ['admin', 'superadmin']))),
      // PR 27: só as publicações PUBLICADAS contam (as retidas à espera da parceira, os rascunhos devolvidos e as encerradas não são posts do dia)
      db.select({ postsHoje: count() }).from(postsTable)
        .where(and(gte(postsTable.criadoEm, hoje), eq(postsTable.estado, "publicado"))),
      db.select({ denunciasPendentes: count() }).from(reportsTable)
        .where(eq(reportsTable.status, "pendente")),
      db.select({ denunciasUrgentes: count(), urgenteMaisAntigaEm: sql<Date | null>`min(${reportsTable.criadoEm})` }).from(reportsTable)
        .where(and(eq(reportsTable.status, "pendente"), eq(reportsTable.urgente, true))),
      db.select({ levantamentosPendentes: count() }).from(withdrawalRequestsTable)
        .where(eq(withdrawalRequestsTable.status, "pendente")),
      db.select({ receitaTotal: sum(purchasesTable.valor) }).from(purchasesTable),
      db.select({ comissaoMes: sum(purchasesTable.comissao) }).from(purchasesTable)
        .where(gte(purchasesTable.criadoEm, new Date(hoje.getFullYear(), hoje.getMonth(), 1))),
    ]);

    const receitaTotalNum = Number(receitaTotal ?? 0);
    const comissaoMesNum = Number(comissaoMes ?? 0);

    // Dinheiro das carteiras e dos carregamentos (só leitura): produção, sem o sandbox; o saldo é a soma de users.saldo dos utilizadores (sem contas de administração; sem juntar tabelas, logo sem duplicação).
    const car = await lerCarregamentos(new Date(hoje.getFullYear(), hoje.getMonth(), 1));
    const [{ saldoTotal, ganhosTotal }] = await db.select({ saldoTotal: sum(usersTable.saldo), ganhosTotal: sum(usersTable.ganhos) }).from(usersTable)
      .where(notInArray(usersTable.role, ['admin', 'superadmin']));

    res.json({
      totalUtilizadores: Number(totalUtilizadores),
      totalCriadores: Number(totalCriadores),
      novosHoje: Number(novosHoje),
      receitaTotal: receitaTotalNum,
      comissaoMes: comissaoMesNum,
      carregadoMes: car.creditadoMes,
      carregadoTotal: car.totalCreditado,
      saldoTotalCarteiras: Number(saldoTotal ?? 0),
      ganhosPorLevantar: Number(ganhosTotal ?? 0),
      taxasFornecedores: car.taxasFornecedores?.total ?? null,
      postsHoje: Number(postsHoje),
      denunciasPendentes: Number(denunciasPendentes),
      denunciasUrgentes: Number(denunciasUrgentes),
      // Idade (minutos) da urgente mais antiga por tratar; null se não houver.
      urgenteMaisAntigaMin: urgenteMaisAntigaEm
        ? Math.max(0, Math.floor((Date.now() - new Date(urgenteMaisAntigaEm).getTime()) / 60_000))
        : null,
      levantamentosPendentes: Number(levantamentosPendentes),
    });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter KPIs");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/dashboard/charts", async (req, res) => {
  try {
    // Últimos 30 dias, um ponto POR DIA (mesmo sem registos nesse dia): novos utilizadores e receita das compras por tipo.
    const dias = await db.execute(sql`
      WITH novos AS (
        SELECT DATE(criado_em) AS d, COUNT(*)::int AS n FROM users WHERE criado_em >= (NOW() - INTERVAL '30 days')::date GROUP BY 1
      ), compras AS (
        SELECT DATE(criado_em) AS d,
          SUM(valor) FILTER (WHERE tipo = 'gorjeta') AS gorjetas,
          SUM(valor) FILTER (WHERE tipo = 'subscricao') AS subscricoes,
          SUM(valor) FILTER (WHERE tipo = 'ppv') AS ppv,
          SUM(valor) FILTER (WHERE tipo = 'bilhete_live') AS bilhetes,
          SUM(valor) FILTER (WHERE tipo = 'mensagem_prioritaria') AS prioritarias,
          COUNT(*) FILTER (WHERE tipo = 'mensagem_prioritaria')::int AS "prioritariasN"
        FROM purchases WHERE criado_em >= (NOW() - INTERVAL '30 days')::date GROUP BY 1
      )
      SELECT g::date::text AS data,
        COALESCE(novos.n, 0)::int AS "novosUtilizadores",
        COALESCE(compras.gorjetas, 0)::numeric AS gorjetas,
        COALESCE(compras.subscricoes, 0)::numeric AS subscricoes,
        COALESCE(compras.ppv, 0)::numeric AS ppv,
        COALESCE(compras.bilhetes, 0)::numeric AS bilhetes,
        COALESCE(compras.prioritarias, 0)::numeric AS prioritarias,
        COALESCE(compras."prioritariasN", 0)::int AS "prioritariasN"
      FROM generate_series((NOW() - INTERVAL '30 days')::date, NOW()::date, INTERVAL '1 day') AS g
      LEFT JOIN novos ON novos.d = g::date
      LEFT JOIN compras ON compras.d = g::date
      ORDER BY g ASC
    `);
    const chartDias = ((dias as any).rows ?? []).map((d: any) => ({
      data: d.data,
      novosUtilizadores: d.novosUtilizadores,
      gorjetas: Number(d.gorjetas),
      subscricoes: Number(d.subscricoes),
      ppv: Number(d.ppv),
      bilhetes: Number(d.bilhetes),
      prioritarias: Number(d.prioritarias),   // PR 21: valor (Kz) por dia; PR 27: o painel passa a mostrá-lo
      prioritariasN: Number(d.prioritariasN),   // PR 27: número de mensagens prioritárias por dia
    }));

    // Top 10 criadores por ganhos
    const top10 = await db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        nomeExibicao: usersTable.nomeExibicao,
        ganhos: usersTable.ganhos,
        avatarUrl: usersTable.avatarUrl,
      })
      .from(usersTable)
      .where(eq(usersTable.tipoConta, "criador"))
      .orderBy(desc(usersTable.ganhos))
      .limit(10);

    res.json({
      dias30: chartDias,
      top10Criadores: top10.map(u => ({ ...u, avatarUrl: urlMedia(u.avatarUrl), ganhos: Number(u.ganhos) })),
      distribuicaoPaises: [], // campo não existe na DB actual
    });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter charts");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/dashboard/activity-feed", async (req, res) => {
  try {
    // Últimas entradas do audit_log com info do admin
    const logs = await db
      .select({
        id: auditLogTable.id,
        action: auditLogTable.action,
        targetType: auditLogTable.targetType,
        targetId: auditLogTable.targetId,
        details: auditLogTable.details,
        criadoEm: auditLogTable.criadoEm,
        adminUsername: usersTable.username,
      })
      .from(auditLogTable)
      .leftJoin(usersTable, eq(auditLogTable.adminId, usersTable.id))
      // PR 21: as mensagens prioritárias (ação de um utilizador, em volume) ficam no audit_log mas não enchem o feed de ações da administração
      .where(sql`${auditLogTable.action} <> 'mensagem_prioritaria'`)
      .orderBy(desc(auditLogTable.criadoEm))
      .limit(20);

    // Novos utilizadores recentes (últimas 24h)
    const novosUsers = await db
      .select({ id: usersTable.id, username: usersTable.username, criadoEm: usersTable.criadoEm })
      .from(usersTable)
      .where(gte(usersTable.criadoEm, new Date(Date.now() - 24 * 60 * 60 * 1000)))
      .orderBy(desc(usersTable.criadoEm))
      .limit(5);

    const feedFromAudit = logs.map(l => ({
      id: l.id,
      tipo: l.action,
      mensagem: formatAuditMessage(l.action, l.adminUsername ?? "admin", l.targetType, l.targetId, l.details as any),
      criadoEm: l.criadoEm,
    }));

    const feedFromUsers = novosUsers.map(u => ({
      id: `user-${u.id}`,
      tipo: "novo_registo",
      mensagem: `${u.username} registou-se na plataforma`,
      criadoEm: u.criadoEm,
    }));

    const feed = [...feedFromAudit, ...feedFromUsers]
      .sort((a, b) => new Date(b.criadoEm).getTime() - new Date(a.criadoEm).getTime())
      .slice(0, 15);

    res.json(feed);
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter activity feed");
    res.status(500).json({ error: "Erro interno." });
  }
});

function formatAuditMessage(action: string, admin: string, targetType: string | null, targetId: number | null, details: any): string {
  const target = targetId ? ` #${targetId}` : "";
  switch (action) {
    case "conta_oficial_update": return `${admin} alterou a conta oficial (seguir automático: ${details?.anterior?.ativo ? "ligado" : "desligado"} → ${details?.novo?.ativo ? "ligado" : "desligado"}; conta: ${details?.anterior?.username ?? "—"} → ${details?.novo?.username ?? "—"})`;
    case "pagamentos_recargas_update": return `${admin} ${details?.depois ? "ligou" : "desligou"} o carregamento de saldo (${details?.antes ? "ativo" : "em manutenção"} → ${details?.depois ? "ativo" : "em manutenção"})`;
    case "registos_update": return `${admin} ${details?.novo ? "abriu" : "fechou"} os registos de novas contas`;
    case "user_suspend": return `${admin} suspendeu utilizador${target}`;
    case "user_reactivate": return `${admin} reactivou utilizador${target}`;
    case "user_delete": return `${admin} eliminou utilizador${target}`;
    case "user_role_change": return `${admin} alterou role do utilizador${target}`;
    case "user_edit": return `${admin} editou utilizador${target}`;
    case "kyc_aprovar": return `${admin} aprovou KYC do criador${target}`;
    case "kyc_rejeitar": return `${admin} rejeitou KYC do criador${target}`;
    case "post_delete": return `${admin} eliminou post${target}`;
    case "report_resolve": return `${admin} resolveu denúncia${target}`;
    case "withdrawal_aprovado": return `${admin} aprovou levantamento${target}`;
    case "withdrawal_rejeitado": return `${admin} rejeitou levantamento${target}`;
    case "withdrawal_pago": return `${admin} marcou levantamento${target} como pago`;
    case "withdrawal_retido": return `${admin} reteve o levantamento${target}`;
    case "withdrawal_dados_vistos": return `${admin} consultou os dados de pagamento do levantamento${target}`;
    case "withdrawal_approved": return `${admin} aprovou levantamento${target}`;
    case "withdrawal_rejected": return `${admin} rejeitou levantamento${target}`;
    case "withdrawal_paid": return `${admin} marcou levantamento${target} como pago`;
    case "report_em_analise": return `${admin} pôs a denúncia${target} em análise`;
    case "report_procedente": return `${admin} deu como procedente a denúncia${target}`;
    case "report_improcedente": return `${admin} deu como improcedente a denúncia${target}`;
    case "report_conteudo_visto": return `${admin} consultou o conteúdo denunciado${target}`;
    case "conteudo_retirado": return `${admin} retirou conteúdo${target}`;
    case "menor_caso_aberto": return `${admin} abriu um caso${target}`;
    case "menor_confirmado": return `${admin} confirmou um caso${target}`;
    case "menor_caso_arquivado": return `${admin} arquivou um caso${target}`;
    case "menor_autoridade_registada": return `${admin} registou uma comunicação no caso${target}`;
    case "menor_caso_visto": return `${admin} consultou um caso${target}`;
    case "conteudo_retirado_auto": return `Retirada automática (denúncia de menor)${target}`;
    case "conteudo_restaurado": return `${admin} repôs conteúdo${target}`;
    case "mensagem_reposta": return `${admin} repôs uma mensagem${target}`;
    case "conteudo_ficheiros_apagar_pedido": return `${admin} pediu a eliminação dos ficheiros do conteúdo${target}`;
    case "conteudo_ficheiros_apagados": return `${admin} eliminou os ficheiros do conteúdo${target}`;
    case "eliminacao_recusada": return `Tentativa de eliminar conteúdo protegido recusada${target}`;
    case "conteudo_eliminado_autor": return `O autor eliminou conteúdo${target}`;
    case "settings_update": return `${admin} actualizou definições da plataforma`;
    case "broadcast_send": return `${admin} enviou comunicado: ${details?.titulo ?? ""}`;
    case "balance_adjustment": return `${admin} ajustou saldo do criador${target}`;
    // PR 27: ações das colaborações (feitas pelas criadoras; o «admin» aqui é a conta que agiu)
    case "colab_convite": return `${admin} convidou outra criadora para a colaboração${target}`;
    case "colab_aceite": return `${admin} aceitou o convite da colaboração${target}`;
    case "colab_recusa": return `${admin} recusou o convite da colaboração${target}`;
    case "colab_cancelamento": return `${admin} cancelou o convite da colaboração${target}`;
    case "colab_expirou": return `O convite da colaboração${target} expirou sem resposta`;
    case "colab_terminada": return `${admin} terminou a colaboração${target}`;
    case "colab_venda": return `Venda na colaboração${target}`;
    default: return `${admin} executou ${action}${target}`;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// USERS
// ────────────────────────────────────────────────────────────────────────────

router.get("/admin/users", async (req, res) => {
  try {
    const { page = "1", limit = "10", role, estado, search } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    const pageNum = pg.page, limitNum = pg.limit;
    const offset = (pageNum - 1) * limitNum;

    const conditions: any[] = [];
    if (role) {
      conditions.push(eq(usersTable.role, role));
    } else {
      conditions.push(notInArray(usersTable.role, ['admin', 'superadmin']));
    }
    if (estado === "suspenso") conditions.push(and(eq(usersTable.ativo, false), isNull(usersTable.encerradaEm), isNull(usersTable.banidaEm)));
    if (estado === "encerrada") conditions.push(and(isNotNull(usersTable.encerradaEm), isNull(usersTable.banidaEm)));
    if (estado === "banida") conditions.push(isNotNull(usersTable.banidaEm));
    if (estado === "ativo") conditions.push(eq(usersTable.ativo, true));
    if (search) {
      conditions.push(or(
        ilike(usersTable.username, `%${search}%`),
        ilike(usersTable.email, `%${search}%`),
        ilike(usersTable.nomeExibicao, `%${search}%`),
      ));
    }

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    // A lista traz o email de todos: cada leitura fica no audit_log NA MESMA transação (se o registo falhar, nada é devolvido).
    // Sem saldo nem ganhos (o painel não os usa na lista; estão na ficha individual, também auditada).
    const { rows, total } = await db.transaction(async (tx) => {
      const [linhas, [{ total: n }]] = await Promise.all([
        tx.select().from(usersTable)
          .where(where)
          .orderBy(desc(usersTable.criadoEm))
          .limit(limitNum)
          .offset(offset),
        tx.select({ total: count() }).from(usersTable).where(where),
      ]);
      await auditNaTransacao(tx, req as AdminRequest, "users_lista_vista", "platform", null, {
        filtros: { role: role ?? null, estado: estado ?? null, comPesquisa: Boolean(search) }, pagina: pageNum, limite: limitNum, linhas: linhas.length,
      });
      return { rows: linhas, total: n };
    });

    res.json(paginate(rows.map((u) => { const { saldo: _s, ganhos: _g, ...semDinheiro } = mapUser(u); return semDinheiro; }), Number(total), pageNum, limitNum));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar utilizadores");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Commission routes MUST be registered BEFORE /admin/users/:id, otherwise
// Express matches "commission-overview" as the :id dynamic segment.

/**
 * PATCH /api/admin/users/:id/commission
 * Define ou remove a taxa de comissão personalizada de um criador.
 *
 * Body: { comissaoPersonalizada: number | null }
 *   - number (0-100): define o override para este criador
 *   - null: remove o override (volta à taxa global)
 */
router.patch("/admin/users/:id/commission", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (req.adminRole !== "superadmin") { res.status(403).json({ error: "Apenas o superadmin pode alterar a comissão de um criador." }); return; }
  try {
    const userId = parseInt(String(req.params.id), 10);
    if (isNaN(userId)) { res.status(400).json({ error: "ID inválido." }); return; }

    const { comissaoPersonalizada } = req.body as { comissaoPersonalizada: number | null };

    // Validar: null (remover override) ou NÚMERO entre 0 e 100 (máx. 2 casas decimais)
    if (comissaoPersonalizada !== null) {
      if (!taxaValida(comissaoPersonalizada) || !taxaComDuasCasas(comissaoPersonalizada)) {
        res.status(400).json({ error: "comissaoPersonalizada deve ser null ou um número entre 0 e 100 (no máximo 2 casas decimais)." });
        return;
      }
    }

    // Leitura do valor anterior, atualização e audit na MESMA transação.
    const resultado = await db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: usersTable.id, username: usersTable.username, tipoConta: usersTable.tipoConta, anterior: usersTable.comissaoPersonalizada })
        .from(usersTable).where(eq(usersTable.id, userId)).for("update").limit(1);
      if (!user) return { erro: 404 as const };
      if (user.tipoConta !== "criador") return { erro: 400 as const };

      const anterior = user.anterior !== null && user.anterior !== undefined ? Number(user.anterior) : null;
      await tx.update(usersTable)
        .set({ comissaoPersonalizada: comissaoPersonalizada !== null ? String(comissaoPersonalizada) : null })
        .where(eq(usersTable.id, userId));
      await tx.insert(auditLogTable).values({
        adminId: req.adminId!,
        action: "set_commission_override",
        targetType: "user",
        targetId: userId,
        details: { username: user.username, anterior, novo: comissaoPersonalizada },
        ipAddress: req.ip ?? null,
      });
      return { username: user.username };
    });

    if ("erro" in resultado) {
      if (resultado.erro === 404) res.status(404).json({ error: "Utilizador não encontrado." });
      else res.status(400).json({ error: "A comissão personalizada só se aplica a criadores." });
      return;
    }

    res.json({
      userId,
      username: resultado.username,
      comissaoPersonalizada,
    });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao definir comissão personalizada");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * GET /api/admin/users/commission-overview
 * Lista todos os criadores com a sua taxa efectiva actual.
 */
router.get("/admin/users/commission-overview", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    // Taxa global da base de dados; null = não definida (nada é inventado: as compras respondem 503).
    const globalRate = await lerTaxaGlobal(db);

    const creators = await db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        nomeExibicao: usersTable.nomeExibicao,
        tipoConta: usersTable.tipoConta,
        verificado: usersTable.verificado,
        comissaoPersonalizada: usersTable.comissaoPersonalizada,
      })
      .from(usersTable)
      .where(eq(usersTable.tipoConta, "criador"))
      .orderBy(asc(usersTable.username));

    const result = creators.map((c) => {
      const bruto = c.comissaoPersonalizada;
      const override = bruto !== null && bruto !== undefined ? Number(bruto) : null;
      const overrideValido = override !== null && taxaValida(override);
      // override inválido NÃO cai para a global: o criador fica sem taxa utilizável (compras com 503).
      const taxaEfectiva = override !== null ? (overrideValido ? override : null) : globalRate;
      const fonte = override !== null
        ? (overrideValido ? "personalizada" : "invalida")
        : (globalRate !== null ? "global" : "nao_definida");
      return {
        id: c.id,
        username: c.username,
        nomeExibicao: c.nomeExibicao,
        verificado: c.verificado,
        comissaoPersonalizada: override,
        taxaEfectiva,
        fonte,
        taxaGlobal: globalRate,
      };
    });

    res.json({ taxaGlobal: globalRate, criadores: result });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter commission overview");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/users/:id", async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = idDe(req.params.id); if (id === null) return void res.status(400).json({ error: "ID inválido." });
    // Vista individual com dados pessoais (email): o acesso fica no audit_log NA MESMA transação; se o registo falhar, nada é devolvido.
    const user = await db.transaction(async (tx) => {
      const [u] = await tx.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
      if (!u) return null;
      await auditNaTransacao(tx, req, "user_dados_vistos", "user", id, { vista: "ficha" });
      return u;
    });
    if (!user) return void res.status(404).json({ error: "Utilizador não encontrado" });

    const [[{ totalPosts }], [{ totalSeguidores }], [{ totalSeguindo }]] = await Promise.all([
      db.select({ totalPosts: count() }).from(postsTable).where(and(eq(postsTable.autorId, id), eq(postsTable.estado, "publicado"))),   // PR 27: só as publicadas
      db.select({ totalSeguidores: count() }).from(followsTable).where(eq(followsTable.seguidoId, id)),
      db.select({ totalSeguindo: count() }).from(followsTable).where(eq(followsTable.seguidorId, id)),
    ]);

    // Encerramento pelo próprio: quando, até quando pode ser reaberta (janela de 30 dias) e se ainda pode.
    let encerramento: { encerradaEm: Date; apagarApos: Date; podeReabrir: boolean } | null = null;
    if (user.encerradaEm && !user.banidaEm) {
      const [c] = await db.select({ apagarApos: accountClosuresTable.apagarApos, estado: accountClosuresTable.estado }).from(accountClosuresTable)
        .where(and(eq(accountClosuresTable.userId, id), eq(accountClosuresTable.estado, "pendente"))).limit(1);
      encerramento = c ? { encerradaEm: user.encerradaEm, apagarApos: c.apagarApos, podeReabrir: c.apagarApos.getTime() > Date.now() } : { encerradaEm: user.encerradaEm, apagarApos: user.encerradaEm, podeReabrir: false };
    }

    const casoMenor = await casoAtivoDaConta(db, id);

    res.json({
      ...mapUser(user),
      casoMenor,
      totalPosts: Number(totalPosts),
      totalSeguidores: Number(totalSeguidores),
      totalSeguindo: Number(totalSeguindo),
      encerramento,
    });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter utilizador");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.patch("/admin/users/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = idDe(req.params.id); if (id === null) return void res.status(400).json({ error: "ID inválido." });
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
    if (!user) return void res.status(404).json({ error: "Utilizador não encontrado" });

    // Alterar OUTRO admin/superadmin: só o superadmin (a própria conta continua editável)
    if ((user.role === "admin" || user.role === "superadmin") && user.id !== req.adminId && req.adminRole !== "superadmin") {
      return void res.status(403).json({ error: "Apenas o superadmin pode alterar outra conta de administração." });
    }

    const CAMPOS_PERMITIDOS = ["nomeExibicao", "bio", "verificado"] as const;
    const before: Record<string, unknown> = {};
    const updates: Record<string, unknown> = {};
    for (const campo of CAMPOS_PERMITIDOS) {
      if (req.body[campo] !== undefined) {
        before[campo] = user[campo];
        updates[campo] = req.body[campo];
      }
    }
    if (Object.keys(updates).length === 0) {
      return void res.status(400).json({ error: "Nenhum campo válido para actualizar." });
    }

    const updated = await db.transaction(async (tx) => {
      const [u] = await tx.update(usersTable).set(updates).where(eq(usersTable.id, id)).returning();
      await auditNaTransacao(tx, req, "user_edit", "user", id, { before, after: updates });
      return u;
    });
    res.json(mapUser(updated));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao editar utilizador");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.patch("/admin/users/:id/status", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = idDe(req.params.id); if (id === null) return void res.status(400).json({ error: "ID inválido." });
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
    if (!user) return void res.status(404).json({ error: "Utilizador não encontrado" });

    // Conta banida: definitiva. Nem suspende, nem reativa, nem reabre.
    if (user.banidaEm) {
      return void res.status(409).json({ error: "Esta conta está banida de forma permanente: não se suspende, não se reativa nem se reabre." });
    }

    // Conta encerrada pelo próprio: nem suspende nem reativa; só se reabre (POST /admin/users/:id/reabrir).
    if (user.encerradaEm) {
      return void res.status(409).json({ error: "Esta conta foi encerrada pelo próprio utilizador: não se suspende nem se reativa. Se for para a reabrir, usa «Reabrir conta» (dentro dos 30 dias)." });
    }

    // Suspender ou reativar OUTRO admin/superadmin: só o superadmin
    if ((user.role === "admin" || user.role === "superadmin") && user.id !== req.adminId && req.adminRole !== "superadmin") {
      return void res.status(403).json({ error: "Apenas o superadmin pode suspender ou reativar outra conta de administração." });
    }

    const { estado } = req.body;
    if (!["ativo", "suspenso"].includes(estado)) {
      return void res.status(400).json({ error: "Estado inválido. Use 'ativo' ou 'suspenso'." });
    }
    const novoAtivo = estado === "ativo";
    const estadoAnterior = mapEstado(user.ativo, user.encerradaEm, user.banidaEm);

    if (!novoAtivo) {
      if (user.id === req.adminId) {
        return void res.status(403).json({ error: "Não podes suspender a tua própria conta." });
      }
      // Contas de administração: só o superadmin as suspende (a verificação acima já recusou os admins)
    }

    // Suspender: ativo=false + sessões e refresh tokens revogados (função partilhada), tudo numa transação com o audit.
    // Reativar: só ativo=true (o utilizador tem de fazer login outra vez; as sessões antigas continuam revogadas).
    const updated = await db.transaction(async (tx) => {
      if (novoAtivo) {
        const [u] = await tx.update(usersTable).set({ ativo: true }).where(eq(usersTable.id, id)).returning();
        await tx.insert(auditLogTable).values({
          adminId: req.adminId!, action: "user_reactivate", targetType: "user", targetId: id,
          details: { before: { estado: estadoAnterior }, after: { estado } }, ipAddress: req.ip ?? null,
        });
        return u;
      }
      await suspenderConta(tx, id, { adminId: req.adminId!, ip: req.ip ?? null, origem: "admin" });
      const [u] = await tx.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
      await tx.insert(auditLogTable).values({
        adminId: req.adminId!, action: "user_suspend", targetType: "user", targetId: id,
        details: { before: { estado: estadoAnterior }, after: { estado } }, ipAddress: req.ip ?? null,
      });
      return u;
    });
    if (!novoAtivo) desligarSockets(id);
    res.json(mapUser(updated));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao alterar estado do utilizador");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.patch("/admin/users/:id/role", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = idDe(req.params.id); if (id === null) return void res.status(400).json({ error: "ID inválido." });
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
    if (!user) return void res.status(404).json({ error: "Utilizador não encontrado" });

    const novoRole: string = req.body.role;
    const ROLES_VALIDAS = ["user", "creator", "admin", "superadmin"] as const;
    if (!ROLES_VALIDAS.includes(novoRole as any)) {
      return void res.status(400).json({ error: `Role inválida. Valores permitidos: ${ROLES_VALIDAS.join(", ")}` });
    }
    if ((novoRole === "admin" || novoRole === "superadmin") && req.adminRole !== "superadmin") {
      return void res.status(403).json({ error: "Apenas superadmin pode atribuir roles de administrador" });
    }
    if (user.role === "superadmin" && req.adminRole !== "superadmin") {
      return void res.status(403).json({ error: "Não é possível alterar a role de um superadmin" });
    }
    // Despromover/alterar OUTRO admin: só o superadmin
    if (user.role === "admin" && user.id !== req.adminId && req.adminRole !== "superadmin") {
      return void res.status(403).json({ error: "Apenas o superadmin pode alterar a role de outro administrador." });
    }
    if (user.id === req.adminId && novoRole === "superadmin" && req.adminRole !== "superadmin") {
      return void res.status(403).json({ error: "Não podes promover-te a superadmin" });
    }

    const roleAnterior = user.role;
    const updated = await db.transaction(async (tx) => {
      const [u] = await tx.update(usersTable).set({ role: novoRole }).where(eq(usersTable.id, id)).returning();
      await auditNaTransacao(tx, req, "user_role_change", "user", id, { before: { role: roleAnterior }, after: { role: novoRole } });
      return u;
    });
    res.json(mapUser(updated));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao alterar role");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.delete("/admin/users/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = idDe(req.params.id); if (id === null) return void res.status(400).json({ error: "ID inválido." });
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
    if (!user) return void res.status(404).json({ error: "Utilizador não encontrado" });

    // Mesmas proteções do PATCH de estado: nem a própria conta nem contas de administrador.
    if (user.id === req.adminId) {
      return void res.status(403).json({ error: "Não podes eliminar a tua própria conta." });
    }
    if (user.role === "admin" || user.role === "superadmin") {
      return void res.status(403).json({ error: "Não é possível eliminar uma conta de administrador." });
    }

    // Soft delete — desactiva a conta sem eliminar os dados (mesma suspensão partilhada: revoga sessões e refresh tokens)
    await db.transaction(async (tx) => {
      await suspenderConta(tx, id, { adminId: req.adminId!, ip: req.ip ?? null, origem: "eliminacao" });
      await tx.insert(auditLogTable).values({
        adminId: req.adminId!, action: "user_delete", targetType: "user", targetId: id,
        details: { before: { ativo: user.ativo }, after: { ativo: false } }, ipAddress: req.ip ?? null,
      });
    });
    desligarSockets(id);
    res.json({ success: true });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao eliminar utilizador");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * Bane uma conta de forma permanente. Motivo obrigatório (10 a 500 caracteres). Transação única (lib/banimento.ts):
 * ativo=false + banida_em, sessões/tokens revogados, hashes do email e do documento bloqueados, audit. Sem BAN_HASH_PEPPER
 * recusa com erro claro (503) e não altera nada. Nunca escreve email, documento nem hash em respostas ou logs.
 */
router.post("/admin/users/:id/banir", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  const motivo = typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "";
  if (motivo.length < 10 || motivo.length > 500) {
    return void res.status(400).json({ error: "Indica o motivo do banimento (entre 10 e 500 caracteres)." });
  }
  try {
    await banirConta({ userId: id, adminId: req.adminId!, motivo, ip: (req.ip ?? "").slice(0, 45) || null });
    desligarSockets(id);
    res.json({ success: true });
  } catch (err) {
    if (err instanceof BanimentoErro) return void res.status(err.httpStatus).json({ error: err.message, ...(err.codigo ? { codigo: err.codigo } : {}) });
    (req as any).log?.error(erroSeguro(err), "Erro ao banir conta");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * Reabre uma conta encerrada pelo próprio utilizador, dentro da janela de 30 dias. Motivo obrigatório (10 a 500
 * caracteres), audit na mesma transação. Repõe ativo=true e encerrada_em=null e marca a fila como reaberta; NÃO repõe
 * sessões, subscrições nem lives.
 */
router.post("/admin/users/:id/reabrir", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  const motivo = typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "";
  if (motivo.length < 10 || motivo.length > 500) {
    return void res.status(400).json({ error: "Indica o motivo da reabertura (entre 10 e 500 caracteres)." });
  }
  try {
    await reabrirConta({ userId: id, adminId: req.adminId!, motivo, ip: (req.ip ?? "").slice(0, 45) || null });
    res.json({ success: true });
  } catch (err) {
    if (err instanceof EncerramentoErro) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error(erroSeguro(err), "Erro ao reabrir conta");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * Mensagem de boas-vindas de uma criadora (admin e superadmin): ver e DESATIVAR (com motivo, registado em audit_log). Não há reativação por aqui
 * (a criadora não a reativa sozinha: ver lib/boasVindas.ts). Os envios ainda em espera dessa criadora passam a «ignorada / desativada_admin».
 */
router.get("/admin/creators/:id/boas-vindas", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  try {
    const [c] = await db.select().from(boasVindasConfigTable).where(eq(boasVindasConfigTable.criadoraId, id)).limit(1);
    const contagens = await db.select({ estado: boasVindasEnviosTable.estado, n: sql<number>`count(*)::int` }).from(boasVindasEnviosTable).where(eq(boasVindasEnviosTable.criadoraId, id)).groupBy(boasVindasEnviosTable.estado);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      configurada: !!c && (c.texto !== "" || c.midiaTipo !== "nenhuma"),
      texto: c?.texto ?? "", midiaTipo: c?.midiaTipo ?? "nenhuma", midiaUrl: urlMedia(c?.midiaUrl ?? null),
      ativa: !!c && c.ativa && !c.desativadaAdminEm,
      desativadaPorAdmin: !!c?.desativadaAdminEm, desativadaAdminEm: c?.desativadaAdminEm?.toISOString() ?? null, desativadaAdminMotivo: c?.desativadaAdminMotivo ?? null,
      envios: Object.fromEntries(contagens.map((x) => [x.estado, x.n])),
    });
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao ler a mensagem de boas-vindas");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.post("/admin/creators/:id/boas-vindas/desativar", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  const motivo = typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "";
  if (motivo.length < 10 || motivo.length > 500) return void res.status(400).json({ error: "Indica o motivo da desativação (entre 10 e 500 caracteres).", codigo: "motivo_invalido" });
  try {
    const r = await db.transaction(async (tx) => {
      const [c] = await tx.select().from(boasVindasConfigTable).where(eq(boasVindasConfigTable.criadoraId, id)).for("update").limit(1);
      if (!c) return { erro: 404 as const };
      if (c.desativadaAdminEm) return { erro: 409 as const };
      await tx.update(boasVindasConfigTable).set({ ativa: false, desativadaAdminEm: new Date(), desativadaAdminPor: req.adminId!, desativadaAdminMotivo: motivo, atualizadoEm: new Date() }).where(eq(boasVindasConfigTable.criadoraId, id));
      const parados = await tx.update(boasVindasEnviosTable).set({ estado: "ignorada", motivo: "desativada_admin" }).where(and(eq(boasVindasEnviosTable.criadoraId, id), eq(boasVindasEnviosTable.estado, "pendente"))).returning({ id: boasVindasEnviosTable.id });
      await auditNaTransacao(tx, req, "boas_vindas_desativada", "user", id, { motivo, envios_em_espera_parados: parados.length, tinha_midia: c.midiaTipo !== "nenhuma", estava_ativa: c.ativa });
      return { ok: true as const, parados: parados.length };
    });
    if (!("ok" in r)) return void res.status(r.erro).json({ error: r.erro === 404 ? "Esta criadora não tem mensagem de boas-vindas." : "A mensagem já está desativada pelo administrador.", ...(r.erro === 409 ? { codigo: "ja_desativada" } : {}) });
    res.json({ success: true, enviosEmEsperaParados: r.parados });
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao desativar a mensagem de boas-vindas");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// CREATORS
// ────────────────────────────────────────────────────────────────────────────

router.get("/admin/creators", async (req, res) => {
  try {
    const { page = "1", limit = "10", search } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    const pageNum = pg.page, limitNum = pg.limit;
    const offset = (pageNum - 1) * limitNum;

    const conditions: any[] = [eq(usersTable.tipoConta, "criador")];
    if (search) {
      conditions.push(or(
        ilike(usersTable.username, `%${search}%`),
        ilike(usersTable.nomeExibicao, `%${search}%`),
      ));
    }
    const where = and(...conditions);

    const [rows, [{ total }]] = await Promise.all([
      db.select().from(usersTable).where(where).orderBy(desc(usersTable.ganhos)).limit(limitNum).offset(offset),
      db.select({ total: count() }).from(usersTable).where(where),
    ]);

    // Contar subscritores por criador
    const ids = rows.map(r => r.id);
    const subsCounts = ids.length > 0
      ? await db.execute(sql`
          SELECT criador_id, COUNT(*)::int AS total
          FROM subscriptions
          WHERE criador_id = ANY(${sql.raw(`ARRAY[${ids.join(",")}]`)})
            AND estado = 'ativa'
          GROUP BY criador_id
        `)
      : { rows: [] };

    const subsMap = new Map<number, number>();
    for (const r of (subsCounts as any).rows ?? []) {
      subsMap.set(r.criador_id, r.total);
    }

    res.json(paginate(
      rows.map(u => ({ ...mapUser(u), subscribers: subsMap.get(u.id) ?? 0 })),
      Number(total), pageNum, limitNum
    ));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar criadores");
    res.status(500).json({ error: "Erro interno." });
  }
});

// A fila só leva o caminho do endpoint que gera o URL (60 s na zona privada, proxy assinado nos
// registos antigos): qualquer visualização passa por ele e fica no audit_log.
function kycAccess(submissionId: number, tipo: string, _key: string): string {
  return `/api/admin/kyc/${submissionId}/${tipo}`;
}

router.get("/admin/creators/kyc-queue", requireAdmin, async (req: AdminRequest, res) => {
  try {
    // A fila lista SÓ o que o endpoint de decisão aceita: contas não verificadas e ativas COM uma submissão PENDENTE (sem pedido não há nada para decidir).
    // PR 18: quem pede para ser criadora continua «pessoal» até à aprovação, por isso a fila NÃO depende de tipoConta (as contas antigas, já «criador» não verificado, continuam a aparecer).
    const queue = await db
      .select()
      .from(usersTable)
      .where(and(
        eq(usersTable.verificado, false), eq(usersTable.ativo, true),
        sql`EXISTS (SELECT 1 FROM kyc_submissions k WHERE k.user_id = ${usersTable.id} AND k.status = 'pendente')`,
      ))
      .orderBy(asc(usersTable.criadoEm));

    const userIds = queue.map((user) => user.id);
    // Documentos e data vêm da submissão PENDENTE MAIS RECENTE (a mesma que a decisão escolhe), nunca de uma submissão noutro estado.
    const submissions = userIds.length > 0
      ? await db.select().from(kycSubmissionsTable)
          .where(and(inArray(kycSubmissionsTable.userId, userIds), eq(kycSubmissionsTable.status, "pendente")))
          .orderBy(sql`${kycSubmissionsTable.submetidoEm} DESC`, desc(kycSubmissionsTable.id))
      : [];
    const submissionByUser = new Map<number, (typeof submissions)[number]>();
    for (const submission of submissions) if (!submissionByUser.has(submission.userId)) submissionByUser.set(submission.userId, submission);   // a primeira de cada conta = a mais recente

    // Aceite dos Termos para Criadoras da submissão mostrada (só leitura; sem IP nem User-Agent). Sem linha = conta anterior.
    const submissionIds = [...submissionByUser.values()].map((submission) => submission.id);
    const aceites = submissionIds.length > 0
      ? await db.select({ kycSubmissionId: creatorTermsAcceptancesTable.kycSubmissionId, versao: creatorTermsAcceptancesTable.versao, aceiteEm: creatorTermsAcceptancesTable.aceiteEm })
          .from(creatorTermsAcceptancesTable).where(inArray(creatorTermsAcceptancesTable.kycSubmissionId, submissionIds))
      : [];
    const aceiteBySubmission = new Map(aceites.map((a) => [a.kycSubmissionId, a]));

    res.json(queue.map(u => {
      const submission = submissionByUser.get(u.id);
      const aceite = submission ? aceiteBySubmission.get(submission.id) : undefined;
      return {
        ...mapUser(u),
        termosCriadoras: aceite ? { versao: aceite.versao, aceiteEm: aceite.aceiteEm } : null,
        kycSubmissao: submission ? {
          documentoFrente: kycAccess(submission.id, "documento", submission.documentoKey),
          documentoVerso: null,
          selfie: kycAccess(submission.id, "selfie", submission.selfieKey),
          provaDeMorada: null,
          selfieComDocumento: null,
          videoVerificacao: kycAccess(submission.id, "liveness", submission.livenessKey),
          submissaoEm: submission.submetidoEm,
        } : null,
      };
    }));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter fila KYC");
    res.status(500).json({ error: "Erro interno." });
  }
});

// URL de curta duração (60 s) para ver um documento KYC. Só admin; cada pedido gera um URL novo e fica
// registado no audit_log (sem o URL). Se o registo falhar, o acesso é recusado.
router.get("/admin/kyc/:submissionId/:tipo", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const submissionId = Number(req.params.submissionId);
  const tipo = String(req.params.tipo);
  const column = ({ documento: "documentoKey", selfie: "selfieKey", liveness: "livenessKey" } as const)[tipo as "documento"];
  if (!Number.isInteger(submissionId) || submissionId <= 0 || !column) {
    return void res.status(400).json({ error: "Pedido inválido." });
  }
  try {
    const [submission] = await db.select().from(kycSubmissionsTable).where(eq(kycSubmissionsTable.id, submissionId)).limit(1);
    if (!submission) return void res.status(404).json({ error: "Submissão não encontrada." });

    const key = submission[column];
    const privado = isPrivateStorageKey(key);
    await db.insert(auditLogTable).values({
      adminId: req.adminId!,
      action: "kyc_documento_visto",
      targetType: "user",
      targetId: submission.userId,
      details: { submissionId, tipo, zona: privado ? "privada" : "publica_legada" },
      ipAddress: req.ip ?? null,
    });

    res.setHeader("Cache-Control", "no-store");
    if (privado) {
      const { url, expiresAt } = getPrivateSignedUrl(key, 60);
      return void res.json({ url, expiraEm: expiresAt.toISOString() });
    }
    res.json({ url: signMediaUrl(getPublicUrl(key)), expiraEm: new Date(Date.now() + 15 * 60_000).toISOString() });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao gerar acesso a documento KYC");
    res.status(500).json({ error: "Erro interno." });
  }
});

/** Motivo da recusa de KYC: 10 a 500 caracteres; nunca números de documento (6+ dígitos seguidos) nem emails. */
const MSG_MOTIVO_KYC_INVALIDO = "O motivo não pode conter números de documento nem emails";

class KycConflito extends Error {
  constructor(msg: string, public readonly httpStatus: number) { super(msg); this.name = "KycConflito"; }
}

router.patch("/admin/creators/:id/kyc", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);   // PR 18: o pedido pode ser de uma conta ainda «pessoal»
    if (!user) return void res.status(404).json({ error: "Criador não encontrado" });

    const acao = req.body?.acao ?? (req.body?.status === "aprovado" ? "aprovar" : req.body?.status === "rejeitado" ? "rejeitar" : undefined);
    if (!["aprovar", "rejeitar"].includes(acao)) {
      return void res.status(400).json({ error: "Acção inválida. Use 'aprovar' ou 'rejeitar'." });
    }

    // Motivo opcional no servidor; se vier (na recusa), 10 a 500 caracteres e sem dados sensíveis (rede de segurança).
    const bruto = req.body?.motivo ?? req.body?.reason;
    if (bruto !== undefined && bruto !== null && typeof bruto !== "string") {
      return void res.status(400).json({ error: "Motivo inválido." });
    }
    const motivo = acao === "rejeitar" && typeof bruto === "string" && bruto.trim() ? bruto.trim() : null;
    if (motivo !== null) {
      if (motivo.length < 10 || motivo.length > 500) {
        return void res.status(400).json({ error: "O motivo deve ter entre 10 e 500 caracteres." });
      }
      if (/\d{6,}/.test(motivo) || motivo.includes("@")) {
        return void res.status(400).json({ error: MSG_MOTIVO_KYC_INVALIDO });
      }
    }

    // Transação única: utilizador, submissão, audit e notificação. Se uma falhar, reverte tudo.
    // Só se decide uma submissão PENDENTE (quem já está aprovado ou recusado dá 409) e o bloqueio é sempre pela mesma ordem:
    // 1.º a linha do utilizador, 2.º a submissão pendente. Dois admins em simultâneo: o segundo espera, já não encontra
    // submissão pendente e recebe 409 (nunca ficam a conta e a submissão incoerentes).
    const updated = await db.transaction(async (tx) => {
      const [atual] = await tx.select().from(usersTable).where(eq(usersTable.id, id)).for("update").limit(1);
      if (!atual) throw new KycConflito("Criador não encontrado", 404);
      // Conta banida ou encerrada: a verificação não se decide (antes, aprovar dava 200 e deixava a conta verificada). Suspensa mantém-se.
      if (atual.banidaEm || atual.encerradaEm) throw new KycConflito("Conta banida ou encerrada: a verificação não pode ser decidida.", 409);
      const [submission] = await tx.select({ id: kycSubmissionsTable.id })
        .from(kycSubmissionsTable)
        .where(and(eq(kycSubmissionsTable.userId, id), eq(kycSubmissionsTable.status, "pendente")))
        .orderBy(sql`${kycSubmissionsTable.submetidoEm} DESC`)
        .for("update")
        .limit(1);
      if (!submission) {
        throw new KycConflito(atual.verificado
          ? "Esta conta já está verificada: não há verificação pendente. Para retirar o estatuto de criadora usa «Revogar criadora» (superadmin)."
          : "Não há nenhuma verificação pendente para decidir.", 409);
      }

      const [u] = await tx.update(usersTable)
        // A APROVAÇÃO é o único momento em que a conta passa a criadora (atómico com a submissão, a auditoria e a notificação). Quem passa agora de pessoal a criadora começa com mensagens só
        // de seguidores e assinantes (o criador pode mudar em Definições); contas antigas, já «criador», mantêm o que têm. A recusa deixa a conta pessoal.
        .set(acao === "aprovar"
          ? { verificado: true, tipoConta: "criador" as const, ...(atual.tipoConta !== "criador" ? { quemPodeEscrever: "seguidores_assinantes" } : {}) }
          : { verificado: false, tipoConta: "pessoal" as const })
        .where(eq(usersTable.id, id))
        .returning();

      await tx.update(kycSubmissionsTable)
        .set({
          status: acao === "aprovar" ? "aprovado" : "rejeitado",
          motivoRejeicao: motivo,
          revistoEm: new Date(),
          revistoPor: req.adminId!,
        })
        .where(eq(kycSubmissionsTable.id, submission.id));

      await tx.insert(auditLogTable).values({
        adminId: req.adminId!, action: `kyc_${acao}`, targetType: "user", targetId: id,
        details: { before: { verificado: atual.verificado, tipoConta: atual.tipoConta }, after: { verificado: u.verificado, tipoConta: u.tipoConta }, motivo },
        ipAddress: req.ip ?? null,
      });

      // Resultado para a criadora, na interface (sem dados sensíveis: nada de documento, nome ou números).
      await notificarSistema(tx, id, acao === "aprovar"
        ? "A tua verificação de identidade foi aprovada. Já podes usar a tua conta de criadora."
        : `A tua verificação de identidade não foi aprovada.${motivo ? ` Motivo: ${motivo.replace(/[.\s]+$/, "")}.` : ""} Podes submeter de novo em «Tornar-se Criador».`);
      return u;
    });
    res.json({ success: true, user: mapUser(updated) });
  } catch (err) {
    if (err instanceof KycConflito) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error(erroSeguro(err), "Erro ao processar KYC");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * Revogar o estatuto de criadora a uma conta JÁ aprovada (o KYC só decide submissões pendentes). Só superadmin, motivo obrigatório
 * (10 a 500 caracteres). Não trata o dinheiro: recusa com 409 enquanto houver ganhos, levantamentos em curso (pendente, aprovado ou
 * retido) ou subscrições ativas, e diz quais; o admin resolve-os primeiro. Transação única: utilizador bloqueado, estado, audit e aviso.
 */
router.post("/admin/creators/:id/revogar", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (req.adminRole !== "superadmin") return void res.status(403).json({ error: "Apenas o superadmin pode revogar uma criadora." });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  const motivo = typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "";
  if (motivo.length < 10 || motivo.length > 500) return void res.status(400).json({ error: "Indica o motivo da revogação (entre 10 e 500 caracteres)." });
  try {
    await db.transaction(async (tx) => {
      const [u] = await tx.select().from(usersTable).where(eq(usersTable.id, id)).for("update").limit(1);
      if (!u || u.tipoConta !== "criador") throw new KycConflito("Criador não encontrado", 404);
      if (u.role === "admin" || u.role === "superadmin") throw new KycConflito("Não é possível revogar uma conta de administração.", 403);
      if (!u.verificado) throw new KycConflito("Esta conta não está verificada: a verificação pendente decide-se em «Fila KYC».", 409);

      const [{ emCurso }] = await tx.select({ emCurso: count() }).from(withdrawalRequestsTable)
        .where(and(eq(withdrawalRequestsTable.creatorId, id), inArray(withdrawalRequestsTable.status, ["pendente", "aprovado", "retido"])));
      const [{ ativas }] = await tx.select({ ativas: count() }).from(subscriptionsTable)
        .where(and(eq(subscriptionsTable.criadorId, id), eq(subscriptionsTable.estado, "ativa")));
      const impedimentos: string[] = [];
      if (Number(u.ganhos) > 0) impedimentos.push("ganhos por levantar");
      if (Number(emCurso) > 0) impedimentos.push("levantamentos em curso");
      if (Number(ativas) > 0) impedimentos.push("subscrições ativas");
      if (impedimentos.length > 0) throw new KycConflito(`Não é possível revogar enquanto houver ${impedimentos.join(", ")}. Resolve-os primeiro.`, 409);

      await tx.update(usersTable).set({ verificado: false, tipoConta: "pessoal" }).where(eq(usersTable.id, id));
      await auditNaTransacao(tx, req, "criador_revogado", "user", id, { motivo, before: { tipoConta: u.tipoConta, verificado: u.verificado }, after: { tipoConta: "pessoal", verificado: false } });
      await notificarSistema(tx, id, "O teu estatuto de criadora foi revogado. A tua conta passa a pessoal.");
    });
    res.json({ success: true });
  } catch (err) {
    if (err instanceof KycConflito) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error(erroSeguro(err), "Erro ao revogar criadora");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/creators/:id/plans", async (req, res) => {
  try {
    const id = idDe(req.params.id); if (id === null) return void res.status(400).json({ error: "ID inválido." });
    const plans = await db.select().from(subscriptionPlansTable)
      .where(eq(subscriptionPlansTable.criadorId, id))
      .orderBy(asc(subscriptionPlansTable.preco));

    // Contar subscritores activos por plano
    const planIds = plans.map(p => p.id);
    const subsCount = planIds.length > 0
      ? await db.execute(sql`
          SELECT plano_id, COUNT(*)::int AS total
          FROM subscriptions
          WHERE plano_id = ANY(${sql.raw(`ARRAY[${planIds.join(",")}]`)})
            AND estado = 'ativa'
          GROUP BY plano_id
        `)
      : { rows: [] };

    const subsMap = new Map<number, number>();
    for (const r of (subsCount as any).rows ?? []) {
      subsMap.set(r.plano_id, r.total);
    }

    res.json(plans.map(p => ({
      ...p,
      preco: Number(p.preco),
      totalSubscritores: subsMap.get(p.id) ?? 0,
    })));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar planos do criador");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.patch("/admin/creators/:id/plans/:planId", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const planId = idDe(req.params.planId); if (planId === null) return void res.status(400).json({ error: "ID inválido." });
    const [plan] = await db.select().from(subscriptionPlansTable)
      .where(eq(subscriptionPlansTable.id, planId)).limit(1);
    if (!plan) return void res.status(404).json({ error: "Plano não encontrado" });

    const before = { ...plan };
    const updates: Partial<typeof subscriptionPlansTable.$inferInsert> = {};
    if (req.body.nome !== undefined) updates.nome = String(req.body.nome);
    if (req.body.preco !== undefined) updates.preco = String(Number(req.body.preco));
    if (req.body.beneficios !== undefined) updates.beneficios = String(req.body.beneficios);
    if (req.body.ativo !== undefined) updates.ativo = Boolean(req.body.ativo);

    const updated = await db.transaction(async (tx) => {
      const [u] = await tx.update(subscriptionPlansTable).set(updates)
        .where(eq(subscriptionPlansTable.id, planId)).returning();
      await auditNaTransacao(tx, req, "plan_edit", "plan", planId, { before, after: updates });
      return u;
    });
    res.json({ success: true, ...updated, preco: Number(updated.preco) });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao editar plano");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ── Ajuste manual de saldo (crédito/débito) de QUALQUER conta de utilizador: SÓ superadmin ─────────────────────────────────────────────────────
// POST /admin/users/:id/balance-adjustment (a rota antiga /admin/creators/:id/balance-adjustment continua a funcionar e é o MESMO handler).
// Corpo: { valor (número ≠ 0, ≤ 2 decimais, |valor| ≤ 1 000 000 000; positivo credita, negativo debita), motivo (OBRIGATÓRIO, 10 a 500 caracteres),
//         chave? (identificador do pedido: o mesmo pedido repetido não ajusta duas vezes), saldoEsperado? (o saldo que o painel mostrou na confirmação: se mudou, 409 sem alterar nada) }.
// Tudo na MESMA transação, com a linha da conta bloqueada (FOR UPDATE): saldo, audit_log («balance_adjustment», antes/depois, motivo) e ajustes_saldo. Sem migração.
const MOTIVO_AJUSTE_MIN = 10, MOTIVO_AJUSTE_MAX = 500;
const RE_CHAVE_AJUSTE = /^[A-Za-z0-9_-]{8,64}$/;
async function ajustarSaldoHandler(req: AdminRequest, res: any): Promise<void> {
  try {
    if (!soSuperadmin(req, res, "ajustar o saldo de uma conta")) return;
    const id = idDe(req.params.id);
    if (id === null) return void res.status(400).json({ error: "ID inválido." });
    if (id === req.adminId) return void res.status(403).json({ error: "Não podes ajustar o teu próprio saldo.", codigo: "proprio_saldo" });
    const { valor, motivo, chave, saldoEsperado } = req.body ?? {};
    // Só número: diferente de 0, no máximo 1 000 000 000 em módulo e com no máximo 2 decimais (texto, null, «» e 0 são recusados).
    if (typeof valor !== "number" || !Number.isFinite(valor) || valor === 0 || Math.abs(valor) > 1_000_000_000 || Math.abs(valor * 100 - Math.round(valor * 100)) > 1e-6) {
      return void res.status(400).json({ error: "Valor inválido." });
    }
    const motivoLimpo = typeof motivo === "string" ? motivo.trim() : "";
    if (motivoLimpo.length < MOTIVO_AJUSTE_MIN || motivoLimpo.length > MOTIVO_AJUSTE_MAX) {
      return void res.status(400).json({ error: `Indica o motivo do ajuste (${MOTIVO_AJUSTE_MIN} a ${MOTIVO_AJUSTE_MAX} caracteres).`, codigo: "motivo_invalido" });
    }
    if (chave !== undefined && (typeof chave !== "string" || !RE_CHAVE_AJUSTE.test(chave))) return void res.status(400).json({ error: "Identificador do pedido inválido.", codigo: "chave_invalida" });
    if (saldoEsperado !== undefined && (typeof saldoEsperado !== "number" || !Number.isFinite(saldoEsperado))) return void res.status(400).json({ error: "Saldo esperado inválido." });
    const valorCent = Math.round(valor * 100);

    // A linha da conta bloqueia-se (FOR UPDATE) ANTES de ler o saldo e de calcular o novo valor: um débito/crédito concorrente
    // (gorjeta, compra, carregamento, outro ajuste) espera pelo ajuste em vez de ser sobrescrito por um saldo calculado com um valor antigo.
    const r = await db.transaction(async (tx) => {
      const [user] = await tx.select().from(usersTable).where(eq(usersTable.id, id)).limit(1).for("update");
      if (!user) return { erro: 404 as const };

      // Pedido repetido (duplo clique, nova tentativa depois de um timeout): com a mesma chave NÃO se ajusta outra vez; devolve o resultado do primeiro. Serializado pelo bloqueio da conta.
      if (chave) {
        const [antes] = await tx.select({ details: auditLogTable.details }).from(auditLogTable)
          .where(and(eq(auditLogTable.action, "balance_adjustment"), eq(auditLogTable.adminId, req.adminId!), eq(auditLogTable.targetId, id), sql`${auditLogTable.details}->>'chave' = ${chave}`)).limit(1);
        if (antes) { const d = antes.details as { before?: { saldo?: number }; after?: { saldo?: number } }; return { repetido: true as const, saldoAnterior: Number(d.before?.saldo), novoSaldo: Number(d.after?.saldo) }; }
      }

      const saldoAnterior = Number(user.saldo);
      // O painel mostrou «saldo antes X → depois Y»: se o saldo mudou entretanto, não se ajusta (a confirmação deixaria de ser verdadeira).
      if (saldoEsperado !== undefined && Math.round(saldoEsperado * 100) !== Math.round(saldoAnterior * 100)) return { erro: 409 as const, codigo: "saldo_mudou" as const, saldoAnterior };
      const novoCent = Math.round(saldoAnterior * 100) + valorCent;
      if (novoCent < 0) return { erro: 409 as const, codigo: "saldo_insuficiente" as const, saldoAnterior }; // débito acima do saldo: nada muda (a BD também o recusaria)
      const novoSaldo = novoCent / 100;
      await tx.update(usersTable).set({ saldo: novoSaldo.toFixed(2) }).where(eq(usersTable.id, id));
      // Audit na MESMA transação (com a conta ainda bloqueada): se falhar, o ajuste desfaz-se.
      const auditId = await auditNaTransacao(tx, req, "balance_adjustment", "user", id, {
        before: { saldo: saldoAnterior }, after: { saldo: novoSaldo }, valor, motivo: motivoLimpo, tipoConta: user.tipoConta, chave: chave ?? null,
      });
      // Linha financeira do ajuste (entra no extrato e na reconciliação), na MESMA transação do UPDATE do saldo: sem uma não há a outra.
      await tx.insert(ajustesSaldoTable).values({
        userId: id, campo: "saldo", valor: (valorCent / 100).toFixed(2), saldoAntes: saldoAnterior.toFixed(2), saldoDepois: novoSaldo.toFixed(2),
        motivo: motivoLimpo, adminId: req.adminId!, auditId,
      });
      return { saldoAnterior, novoSaldo };
    });
    if ("erro" in r) {
      if (r.erro === 404) return void res.status(404).json({ error: "Utilizador não encontrado" });
      if (r.codigo === "saldo_mudou") return void res.status(409).json({ error: `O saldo mudou entretanto (agora ${r.saldoAnterior.toLocaleString("pt-PT")} Kz). Confirma de novo.`, codigo: "saldo_mudou", saldoAtual: r.saldoAnterior });
      return void res.status(409).json({ error: "Saldo insuficiente para este débito.", codigo: "saldo_insuficiente" });
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, novoSaldo: r.novoSaldo, saldoAnterior: r.saldoAnterior, ...("repetido" in r ? { repetido: true } : {}) });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao ajustar saldo");
    res.status(500).json({ error: "Erro interno." });
  }
}
router.post("/admin/users/:id/balance-adjustment", requireAdmin, ajustarSaldoHandler);
router.post("/admin/creators/:id/balance-adjustment", requireAdmin, ajustarSaldoHandler);   // alias da rota antiga (agora igual: qualquer conta, superadmin, motivo obrigatório)

/** Histórico dos ajustes manuais de saldo de uma conta (linha financeira própria; mais recentes primeiro). Só leitura. */
router.get("/admin/users/:id/ajustes-saldo", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = idDe(req.params.id);
    if (id === null) return void res.status(400).json({ error: "ID inválido." });
    const linhas = await db.select({
      id: ajustesSaldoTable.id, campo: ajustesSaldoTable.campo, valor: ajustesSaldoTable.valor, saldoAntes: ajustesSaldoTable.saldoAntes,
      saldoDepois: ajustesSaldoTable.saldoDepois, motivo: ajustesSaldoTable.motivo, adminUsername: usersTable.username, criadoEm: ajustesSaldoTable.criadoEm,
    }).from(ajustesSaldoTable).innerJoin(usersTable, eq(usersTable.id, ajustesSaldoTable.adminId))
      .where(eq(ajustesSaldoTable.userId, id)).orderBy(desc(ajustesSaldoTable.criadoEm), desc(ajustesSaldoTable.id)).limit(100);
    res.json({ data: linhas.map((l) => ({ ...l, valor: Number(l.valor), saldoAntes: Number(l.saldoAntes), saldoDepois: Number(l.saldoDepois), criadoEm: l.criadoEm.toISOString() })) });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar ajustes de saldo");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// CONTENT & REPORTS
// ────────────────────────────────────────────────────────────────────────────

router.get("/admin/posts", async (req, res) => {
  try {
    const { page = "1", limit = "10", search, estado } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    const pageNum = pg.page, limitNum = pg.limit;
    const offset = (pageNum - 1) * limitNum;

    const conditions: any[] = [];
    if (search) conditions.push(ilike(postsTable.legenda, `%${search}%`));
    // PR 27: ?estado=publicado|retido|rascunho|encerrado (posts.estado) ou «retirado» (retirada pela moderação: retirado_em preenchido, seja qual for o estado)
    if (estado) {
      if (estado === "retirado") conditions.push(isNotNull(postsTable.retiradoEm));
      else if (["publicado", "retido", "rascunho", "encerrado"].includes(estado)) conditions.push(eq(postsTable.estado, estado));
      else return void res.status(400).json({ error: "Estado inválido." });
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, [{ total }]] = await Promise.all([
      db.select({
        id: postsTable.id,
        autorId: postsTable.autorId,
        autorUsername: usersTable.username,
        autorAvatar: usersTable.avatarUrl,
        legenda: postsTable.legenda,
        tipo: postsTable.tipo,
        exclusivo: postsTable.exclusivo,
        mais18: postsTable.mais18,
        criadoEm: postsTable.criadoEm,
        // PR 27: o estado da publicação e se está VISÍVEL para o público (a mesma condição de postVisivel(): publicado, não retirado e autor ativo)
        estado: postsTable.estado,
        retiradoEm: postsTable.retiradoEm,
        autorAtivo: usersTable.ativo,
        visivel: sql<boolean>`(${postVisivel()})`,
        colabId: sql<number | null>`(SELECT c.id FROM colaboracoes c WHERE c.post_id = posts.id ORDER BY c.id DESC LIMIT 1)`,
        colabEstado: sql<string | null>`(SELECT c.estado FROM colaboracoes c WHERE c.post_id = posts.id ORDER BY c.id DESC LIMIT 1)`,
      })
        .from(postsTable)
        .leftJoin(usersTable, eq(postsTable.autorId, usersTable.id))
        .where(where)
        .orderBy(desc(postsTable.criadoEm))
        .limit(limitNum)
        .offset(offset),
      db.select({ total: count() }).from(postsTable).where(where),
    ]);

    // Capa: primeira media (por ordem) de cada post PÚBLICO, numa só query. Posts exclusivos (media em "paid/")
    // nunca são lidos nem devolvidos: capaUrl/capaTipo = null (a media paga só se vê no diálogo de denúncia).
    const idsPublicos = rows.filter((r) => !r.exclusivo).map((r) => r.id);
    const capas = new Map<number, { url: string; tipo: string }>();
    if (idsPublicos.length > 0) {
      const medias = await db.select({ postId: postMediaTable.postId, url: postMediaTable.url, tipo: postMediaTable.tipo })
        .from(postMediaTable)
        .where(inArray(postMediaTable.postId, idsPublicos))
        .orderBy(asc(postMediaTable.postId), asc(postMediaTable.ordem), asc(postMediaTable.id));
      for (const m of medias) if (!capas.has(m.postId) && !isPaidKey(m.url)) capas.set(m.postId, { url: m.url, tipo: m.tipo });
    }

    res.json(paginate(rows.map((r) => {
      const capa = r.exclusivo ? undefined : capas.get(r.id);
      return {
        ...r,
        autorAvatar: urlMedia(r.autorAvatar),
        capaUrl: capa ? resolveMediaUrl(capa.url) || null : null,
        capaTipo: capa ? capa.tipo : null,
      };
    }), Number(total), pageNum, limitNum));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar posts");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.delete("/admin/posts/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  // Motivo obrigatório (fica no audit_log, na mesma transação da eliminação).
  const motivo = typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "";
  if (motivo.length < 10 || motivo.length > 500) {
    return void res.status(400).json({ error: "Indica o motivo da eliminação (entre 10 e 500 caracteres)." });
  }
  try {
    await eliminarPost({ postId: id, userId: req.adminId!, ator: "admin", motivo, ip: (req.ip ?? "").slice(0, 45) || null });
    res.json({ success: true });
  } catch (err) {
    responderErroEliminacao(err, res, (req as any).log);
  }
});

// ────────────────────────────────────────────────────────────────────────────
// DENÚNCIAS E RETIRADA DE CONTEÚDO (takedown)
// Retirar = esconder (nada é apagado, ficheiros retidos). Decisão + retirada + suspensão + notificações +
// audit_log acontecem na MESMA transação: se qualquer passo falhar, nada fica feito.
// ────────────────────────────────────────────────────────────────────────────

const REPORT_STATUSES = ["pendente", "em_analise", "procedente", "improcedente"] as const;
type ReportStatus = typeof REPORT_STATUSES[number];
/** Máquina de estados rígida: procedente e improcedente são finais. */
const REPORT_TRANSITIONS: Record<ReportStatus, ReportStatus[]> = {
  pendente: ["em_analise", "procedente", "improcedente"],
  em_analise: ["procedente", "improcedente"],
  procedente: [],
  improcedente: [],
};

router.get("/admin/reports", async (req, res) => {
  try {
    const { page = "1", limit = "10", targetType, status, reason, urgente } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    const pageNum = pg.page, limitNum = pg.limit;
    const offset = (pageNum - 1) * limitNum;

    if (status && !REPORT_STATUSES.includes(status as ReportStatus)) {
      return void res.status(400).json({ error: `Estado inválido. Valores permitidos: ${REPORT_STATUSES.join(", ")}` });
    }
    if (targetType && !TARGET_TYPES.includes(targetType as TargetType)) {
      return void res.status(400).json({ error: `Tipo inválido. Valores permitidos: ${TARGET_TYPES.join(", ")}` });
    }

    const conditions: any[] = [];
    if (targetType) conditions.push(eq(reportsTable.targetType, targetType as TargetType));
    if (status) conditions.push(eq(reportsTable.status, status as ReportStatus));
    if (reason) conditions.push(eq(reportsTable.reason, reason));
    if (urgente === "1") conditions.push(eq(reportsTable.urgente, true));
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, [{ total }]] = await Promise.all([
      db.select({
        id: reportsTable.id,
        reporterId: reportsTable.reporterId,
        reporterUsername: usersTable.username,
        anonimo: sql<boolean>`${reportsTable.reporterId} IS NULL`,
        targetType: reportsTable.targetType,
        targetId: reportsTable.targetId,
        targetOwnerId: reportsTable.targetOwnerId,
        reason: reportsTable.reason,
        urgente: reportsTable.urgente,
        description: reportsTable.description,
        adminNotes: reportsTable.adminNotes,
        status: reportsTable.status,
        acaoRetirou: reportsTable.acaoRetirou,
        acaoSuspendeu: reportsTable.acaoSuspendeu,
        resolvedBy: reportsTable.resolvedBy,
        resolvedAt: reportsTable.resolvedAt,
        criadoEm: reportsTable.criadoEm,
        // reporter_contact e reporter_ip só no detalhe / nunca (o IP não sai da BD)
      })
        .from(reportsTable)
        .leftJoin(usersTable, eq(reportsTable.reporterId, usersTable.id))
        .where(where)
        .orderBy(desc(reportsTable.urgente), desc(reportsTable.criadoEm))
        .limit(limitNum)
        .offset(offset),
      db.select({ total: count() }).from(reportsTable).where(where),
    ]);

    res.json(paginate(rows, Number(total), pageNum, limitNum));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar denúncias");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Detalhe: denúncia + conteúdo denunciado (URLs assinados de curta duração para o média privado).
// Cada visualização grava audit_log na MESMA transação: se o registo falhar, o conteúdo não é devolvido.
router.get("/admin/reports/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });

    const out = await db.transaction(async (tx) => {
      const [r] = await tx.select().from(reportsTable).where(eq(reportsTable.id, id)).limit(1);
      if (!r) throw new TakedownError("Denúncia não encontrada", 404);
      const alvo = alvoSuportado(r.targetType) ? await lerAlvo(tx, r.targetType, r.targetId) : null; // denúncia antiga de reel: sem conteúdo
      const [dono] = r.targetOwnerId
        ? await tx.select({ id: usersTable.id, username: usersTable.username, ativo: usersTable.ativo }).from(usersTable).where(eq(usersTable.id, r.targetOwnerId))
        : [];
      const [{ outras }] = await tx.select({ outras: count() }).from(reportsTable)
        .where(and(eq(reportsTable.targetType, r.targetType), eq(reportsTable.targetId, r.targetId)));
      // Mensagem: estado da retirada (quem, quando, porquê) e se pode ser reposta
      const retiradaMsg = r.targetType === "mensagem" ? await estadoRetiradaMensagem(tx, { id: r.id, targetId: r.targetId, status: r.status }) : null;

      await tx.insert(auditLogTable).values({
        adminId: req.adminId!, action: "report_conteudo_visto", targetType: "report", targetId: id,
        details: { alvo: { tipo: r.targetType, id: r.targetId } }, ipAddress: req.ip ?? null,
      });

      // Provas de um caso de menor: cada acesso fica registado também como `menor_caso_visto` (cadeia de custódia).
      if (r.reason === "menor") {
        await tx.insert(auditLogTable).values({
          adminId: req.adminId!, action: "menor_caso_visto", targetType: "report", targetId: id,
          details: { parte: "denuncia" }, ipAddress: req.ip ?? null,
        });
      }
      const casoMenor = r.targetOwnerId && r.reason === "menor" ? await casoAtivoDaConta(tx, r.targetOwnerId) : null;

      const media = (alvo?.media ?? []).map((m) => {
        // Média privado ("paid/..."): URL assinado de 5 minutos (nunca guardado nem registado)
        if (isPaidKey(m.url)) {
          return { tipo: m.tipo, url: isPrivateStorageConfigured() ? getPrivateSignedUrl(m.url, 300).url : null };
        }
        return { tipo: m.tipo, url: urlMedia(m.url) };
      });
      const { reporterIp: _ip, ...rSemIp } = r;
      return {
        ...rSemIp,
        reporterUsername: r.reporterId ? (await tx.select({ u: usersTable.username }).from(usersTable).where(eq(usersTable.id, r.reporterId)))[0]?.u ?? null : null,
        totalDenunciasDoAlvo: Number(outras),
        casoMenor,
        alvo: alvo ? {
          existe: true, removido: alvo.removido, mais18: alvo.mais18 ?? null, resumo: alvo.resumo, media, dono: dono ?? null, enquete: alvo.enquete ?? null,
          // Mensagem: o excerto CONGELADO (janela de contexto + cópias das imagens por URL assinado de curta duração), nunca a conversa viva
          ...(r.targetType === "mensagem" ? { mensagem: (() => {
            const ex = excertoParaAdmin(r.alvoSnapshot, (k) => (isPrivateStorageConfigured() ? getPrivateSignedUrl(k, PROVA_URL_TTL_SECONDS).url : null));
            // O excerto é congelado; só o estado "retirada" da mensagem denunciada acompanha o estado vivo (retirada/reposição).
            if (ex && Array.isArray(ex.mensagens)) ex.mensagens = (ex.mensagens as any[]).map((m) => (m.id === ex.mensagemId ? { ...m, retirada: alvo.removido } : m));
            return ex;
          })(), retiradaMensagem: retiradaMsg } : {}),
        } : { existe: false },
      };
    });

    res.set("Cache-Control", "no-store");
    res.json(out);
  } catch (err) {
    if (err instanceof TakedownError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err }, "Erro ao obter denúncia");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.patch("/admin/reports/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });

    const novo = req.body?.status as ReportStatus;
    if (!REPORT_STATUSES.includes(novo) || novo === "pendente") {
      return void res.status(400).json({ error: "Estado inválido. Valores permitidos: em_analise, procedente, improcedente" });
    }
    const notas = typeof req.body.notes === "string" ? req.body.notes.slice(0, 1000) : undefined; // internas
    const motivo = typeof req.body.motivo === "string" ? req.body.motivo.trim().slice(0, 300) : ""; // visível ao autor
    const a = req.body.acoes ?? {};
    const acoes = {
      retirar: a.retirar === true,
      suspender: a.suspender === true,
      avisarAutor: a.avisarAutor === true,
      avisarDenunciante: a.avisarDenunciante === true,
      marcarMais18: a.marcarMais18 === true,
    };
    if (novo !== "procedente" && (acoes.retirar || acoes.suspender)) {
      return void res.status(400).json({ error: "Só uma denúncia procedente pode retirar conteúdo ou suspender o autor." });
    }
    if (acoes.marcarMais18) {
      if (novo !== "procedente") return void res.status(400).json({ error: "Só uma denúncia procedente pode marcar o conteúdo como +18." });
      if (acoes.retirar || acoes.suspender) {
        return void res.status(400).json({ error: "Marcar +18 já aplica a sanção da infração: não o combines com retirar o conteúdo nem com suspender o autor." });
      }
    }

    // Resultado da marcação +18 (infração), para os efeitos fora da base de dados DEPOIS do commit
    let marcacaoMais18: Awaited<ReturnType<typeof marcarMais18PorAdmin>> | null = null;
    // Reposição automática da mensagem (improcedente depois de retirada automática)
    let reposicao: { feita: boolean; impedimento: string | null } | null = null;

    const updated = await db.transaction(async (tx) => {
      const [r] = await tx.select().from(reportsTable).where(eq(reportsTable.id, id)).for("update");
      if (!r) throw new TakedownError("Denúncia não encontrada", 404);
      // Estado lido DEPOIS do lock: dois PATCH em simultâneo não passam ambos
      if (!REPORT_TRANSITIONS[r.status].includes(novo)) {
        throw new TakedownError(`Transição inválida: ${r.status} → ${novo}`, 409);
      }

      // Denúncia antiga com alvo "reel" (tipo removido): pode ser fechada, mas não há conteúdo a retirar nem a marcar
      if (!alvoSuportado(r.targetType) && (acoes.retirar || acoes.marcarMais18)) {
        throw new TakedownError("O conteúdo desta denúncia era um reel e esse tipo já não existe: não há nada a retirar nem a marcar.", 409);
      }
      const final = novo === "procedente" || novo === "improcedente";
      let retirou = false, suspendeu = false;
      const ownerId = r.targetOwnerId;
      const motivoRetirada = motivo || "Violação das regras da plataforma.";

      let infracaoAudit: { infracaoId: number; numero: number; acao: string } | false = false;
      // Marcar +18 e registar a infração à criadora (lib partilhada, NESTA transação: se algo falhar, a decisão inteira reverte).
      if (acoes.marcarMais18) {
        if (!isTipoMais18(r.targetType)) throw new TakedownError("Marcar +18 só se aplica a publicações, stories e lives.", 400);
        const m = await marcarMais18PorAdmin(tx, {
          adminId: req.adminId!, ip: req.ip ?? null, tipo: r.targetType, conteudoId: r.targetId,
          mais18: true, infracao: true, motivo: motivo || null, reportId: id, origem: "denuncia",
        });
        if (!m.infracao) {
          throw new TakedownError(m.semInfracaoPorque === "infracao_ja_ativa"
            ? "Este conteúdo já tem uma infração +18 ativa: não se regista outra."
            : "Este conteúdo já está marcado como +18: não há infração a registar.", 409);
        }
        marcacaoMais18 = m;
        infracaoAudit = { infracaoId: m.infracao.id, numero: m.infracao.numero, acao: m.infracao.acao };
        if (m.suspendeu) suspendeu = true; // a infração suspendeu a conta: fica no registo da denúncia (acaoSuspendeu)
      }

      if (acoes.retirar) {
        // Alvo que já não existe: não há nada a retirar (antes respondia 200 e gravava acaoRetirou = true sem retirar nada).
        if (!(await lerAlvo(tx, r.targetType as TargetType, r.targetId))) throw new TakedownError("O conteúdo denunciado já não existe: não há nada a retirar.", 409);
        const res1 = await retirarAlvo(tx, r.targetType as TargetType, r.targetId, req.adminId!, motivoRetirada);
        retirou = true;
        if (res1.mudou) {
          await tx.insert(auditLogTable).values({
            adminId: req.adminId!, action: "conteudo_retirado", targetType: r.targetType, targetId: r.targetId,
            details: { reportId: id, motivo: motivoRetirada }, ipAddress: req.ip ?? null,
          });
        }
      }
      if (acoes.suspender && ownerId && !(acoes.retirar && r.targetType === "user")) {
        const res2 = await retirarAlvo(tx, "user", ownerId, req.adminId!, motivoRetirada);
        suspendeu = true;
        if (res2.mudou) {
          await tx.insert(auditLogTable).values({
            adminId: req.adminId!, action: "user_suspend", targetType: "user", targetId: ownerId,
            details: { reportId: id, motivo: motivoRetirada }, ipAddress: req.ip ?? null,
          });
        }
      }
      if (r.targetType === "user" && acoes.retirar) suspendeu = true;

      // Notificações (sem dados de quem denunciou)
      // Com marcarMais18 o aviso da infração (já enviado pela lib) substitui a notificação genérica ao autor
      if (ownerId && (acoes.avisarAutor || retirou || suspendeu) && final && !acoes.marcarMais18) {
        const label = rotuloAlvo(r.targetType);
        const partes: string[] = [];
        if (retirou && r.targetType !== "user") partes.push(`O teu ${label} foi retirado por violar as regras da plataforma.`);
        if (suspendeu) partes.push("A tua conta foi suspensa por violação das regras da plataforma.");
        if (!retirou && !suspendeu) partes.push(`Recebemos uma denúncia sobre o teu ${label} e analisámo-la. Lembra-te de cumprir as regras da plataforma.`);
        if (motivo) partes.push(`Motivo: ${motivo}.`);
        await notificarSistema(tx, ownerId, partes.join(" "));
      }
      if (r.reporterId && acoes.avisarDenunciante && final) {
        await notificarSistema(tx, r.reporterId, novo === "procedente"
          ? "Obrigado pela tua denúncia. Analisámos e tomámos medidas sobre o conteúdo."
          : "Obrigado pela tua denúncia. Analisámos e, neste caso, não foi necessária qualquer ação.");
      }

      const [u] = await tx.update(reportsTable).set({
        status: novo,
        ...(notas !== undefined ? { adminNotes: notas } : {}),
        ...(final ? { resolvedBy: req.adminId!, resolvedAt: new Date(), acaoRetirou: retirou, acaoSuspendeu: suspendeu } : {}),
      }).where(eq(reportsTable.id, id)).returning();

      // Mensagem retirada AUTOMATICAMENTE por esta denúncia (menor) e agora improcedente: repõe-se sozinha, com auditoria, salvo se algo o impedir
      // (outra denúncia aberta/procedente sobre a mesma mensagem, caso de menor). Os outros tipos não têm esta reposição automática.
      if (novo === "improcedente" && r.targetType === "mensagem" && await retiradaAutoDestaDenuncia(tx, id, r.targetId)) {
        const est = await estadoRetiradaMensagem(tx, { id, targetId: r.targetId, status: novo });
        if (est.podeRepor) {
          await reporMensagem(tx, { reportId: id, mensagemId: r.targetId, reportStatus: novo, adminId: req.adminId!, ip: req.ip ?? null, motivo: "Denúncia improcedente.", automatica: true });
          reposicao = { feita: true, impedimento: null };
        } else if (est.retirada) {
          reposicao = { feita: false, impedimento: est.impedimento };
        }
      }

      // Auditoria dentro da transação: se falhar, reverte decisão, retirada, suspensão e notificações
      await tx.insert(auditLogTable).values({
        adminId: req.adminId!,
        action: `report_${novo}`,
        targetType: "report",
        targetId: id,
        details: { before: { status: r.status }, after: { status: novo }, acoes: { retirou, suspendeu, avisarAutor: acoes.avisarAutor, avisarDenunciante: acoes.avisarDenunciante, marcarMais18: infracaoAudit }, alvo: { tipo: r.targetType, id: r.targetId } },
        ipAddress: req.ip ?? null,
      });
      return u;
    });

    if (marcacaoMais18) efeitosAposCommit(marcacaoMais18, true); // sockets: criadora suspensa / espectadores de uma live +18
    const { reporterIp: _ip, reporterContact: _c, ...seguro } = updated;
    const rp = reposicao as { feita: boolean; impedimento: string | null } | null; // atribuído dentro da transação
    res.json(rp ? { ...seguro, mensagemReposta: rp.feita, reposicaoImpedida: rp.impedimento } : seguro);
  } catch (err) {
    if (err instanceof TakedownError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err }, "Erro ao resolver denúncia");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Repor a mensagem denunciada (só tipo mensagem, só com a denúncia já decidida). Não é um PATCH porque a denúncia mantém o estado decidido
// (procedente/improcedente são finais). Exige motivo. A retirada/reposição de mensagens nunca é direta: passa sempre por uma denúncia.
router.post("/admin/reports/:id/repor", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
    const motivo = typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "";
    if (motivo.length < 5) return void res.status(400).json({ error: "Indica o motivo da reposição (mínimo 5 caracteres)." });
    if (motivo.length > 300) return void res.status(400).json({ error: "O motivo da reposição tem no máximo 300 caracteres." });

    const out = await db.transaction(async (tx) => {
      const [r] = await tx.select().from(reportsTable).where(eq(reportsTable.id, id)).for("update");
      if (!r) throw new TakedownError("Denúncia não encontrada", 404);
      if (r.targetType !== "mensagem") throw new TakedownError("Só se repõe por aqui uma denúncia de mensagem.", 400);
      return reporMensagem(tx, { reportId: id, mensagemId: r.targetId, reportStatus: r.status, adminId: req.adminId!, ip: req.ip ?? null, motivo, automatica: false });
    });
    res.json({ ok: true, reposta: true, anterior: { retiradaEm: out.retiradaEm, retiradoPor: out.retiradoPor, retiradoMotivo: out.retiradoMotivo, retiradaAuto: out.retiradaAuto } });
  } catch (err) {
    if (err instanceof TakedownError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err }, "Erro ao repor mensagem");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ── Retirada direta de conteúdo (sem denúncia): retirar / repor / apagar ficheiros ─────────────────────
function parseAlvoParams(req: AdminRequest): { type: TargetType; id: number } | null {
  const type = req.params.type as TargetType;
  const id = Number(req.params.id);
  // A mensagem só se retira/repõe por uma denúncia (PATCH /admin/reports/:id): nunca diretamente, para o admin não aceder a conversas sem denúncia
  if (!TARGET_TYPES.includes(type) || type === "mensagem" || !Number.isInteger(id) || id <= 0) return null;
  return { type, id };
}

router.post("/admin/content/:type/:id/retirar", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const p = parseAlvoParams(req);
  if (!p) return void res.status(400).json({ error: "Tipo ou ID inválido" });
  try {
    const motivo = (typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "").slice(0, 300) || "Violação das regras da plataforma.";
    const avisar = req.body?.avisarAutor !== false;
    const r = await db.transaction(async (tx) => {
      const alvo = await lerAlvo(tx, p.type, p.id);
      if (!alvo) throw new TakedownError("Conteúdo não encontrado", 404);
      const out = await retirarAlvo(tx, p.type, p.id, req.adminId!, motivo);
      if (out.mudou) {
        await tx.insert(auditLogTable).values({
          adminId: req.adminId!, action: "conteudo_retirado", targetType: p.type, targetId: p.id,
          details: { motivo }, ipAddress: req.ip ?? null,
        });
        if (avisar) {
          await notificarSistema(tx, alvo.ownerId, p.type === "user"
            ? `A tua conta foi suspensa por violação das regras da plataforma. Motivo: ${motivo}`
            : `O teu ${TARGET_LABEL[p.type]} foi retirado por violar as regras da plataforma. Motivo: ${motivo}`);
        }
      }
      return out;
    });
    res.json({ ok: true, retirado: r.mudou });
  } catch (err) {
    if (err instanceof TakedownError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err }, "Erro ao retirar conteúdo");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.post("/admin/content/:type/:id/repor", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const p = parseAlvoParams(req);
  if (!p) return void res.status(400).json({ error: "Tipo ou ID inválido" });
  try {
    const r = await db.transaction(async (tx) => {
      const alvo = await lerAlvo(tx, p.type, p.id);
      if (!alvo) throw new TakedownError("Conteúdo não encontrado", 404);
      const out = await restaurarAlvo(tx, p.type, p.id);
      await tx.insert(auditLogTable).values({
        adminId: req.adminId!, action: "conteudo_restaurado", targetType: p.type, targetId: p.id,
        details: { motivo: typeof req.body?.motivo === "string" ? req.body.motivo.slice(0, 300) : null }, ipAddress: req.ip ?? null,
      });
      return out;
    });
    res.json({ ok: true, reposto: r.mudou });
  } catch (err) {
    if (err instanceof TakedownError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err }, "Erro ao repor conteúdo");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Marcar / desmarcar conteúdo como +18 (post, story, live). Corpo: { mais18: boolean, infracao?: boolean, motivo? }.
//   mais18:true + infracao:true  → "a criadora não marcou": regista infração (1.ª/2.ª aviso, n>=3 suspensão), tudo numa transação.
//   mais18:true + infracao:false → correção do admin: só marca (audit); sem infração nem notificação.
//   mais18:false                 → desmarca (a infração ativa, se existir, anula-se em separado).
// `infracao` é obrigatório ao marcar (sem valor por omissão: o admin tem de escolher).
router.post("/admin/content/:type/:id/mais18", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const p = parseAlvoParams(req);
  if (!p || !isTipoMais18(p.type)) return void res.status(400).json({ error: "Tipo ou ID inválido (post, story ou live)" });
  const { mais18, infracao, motivo } = (req.body ?? {}) as { mais18?: unknown; infracao?: unknown; motivo?: unknown };
  if (typeof mais18 !== "boolean") return void res.status(400).json({ error: "mais18 é obrigatório (verdadeiro ou falso)." });
  if (mais18 && typeof infracao !== "boolean") return void res.status(400).json({ error: "infracao é obrigatório ao marcar (true = a criadora não marcou; false = correção)." });
  if (!mais18 && infracao === true) return void res.status(400).json({ error: "Desmarcar não regista infração." });
  if (motivo !== undefined && typeof motivo !== "string") return void res.status(400).json({ error: "motivo inválido." });
  try {
    const tipo = p.type;
    const r = await db.transaction((tx) => marcarMais18PorAdmin(tx, {
      adminId: req.adminId!, ip: req.ip ?? null, tipo, conteudoId: p.id, mais18, infracao: infracao === true, motivo: (motivo as string | undefined)?.trim() || null,
    }));
    efeitosAposCommit(r, mais18);
    res.json({
      ok: true, mudou: r.mudou, infracao: r.infracao, semInfracaoPorque: r.semInfracaoPorque, suspendeu: r.suspendeu, infracaoAtivaId: r.infracaoAtivaId,
    });
  } catch (err) {
    if (err instanceof TakedownError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err: err instanceof Error ? err.name : "erro" }, "Erro ao marcar conteúdo +18");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Anular uma infração +18 (fica registada com quem/quando/porquê e deixa de contar). Não reativa a conta.
router.post("/admin/infracoes/:id/anular", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  const motivo = typeof req.body?.motivo === "string" ? req.body.motivo.trim() : "";
  if (!motivo) return void res.status(400).json({ error: "O motivo da anulação é obrigatório." });
  try {
    const r = await db.transaction((tx) => anularInfracao(tx, { adminId: req.adminId!, ip: req.ip ?? null, infracaoId: id, motivo }));
    res.json({ ok: true, ativas: r.ativasDepois });
  } catch (err) {
    if (err instanceof TakedownError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err: err instanceof Error ? err.name : "erro" }, "Erro ao anular infração");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Infrações +18 de uma criadora (ativas e anuladas) e a contagem que vale para as sanções.
router.get("/admin/users/:id/infracoes", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });
  try {
    const [u] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, id)).limit(1);
    if (!u) return void res.status(404).json({ error: "Utilizador não encontrado" });
    const rows = await db.select().from(infracoesMais18Table).where(eq(infracoesMais18Table.userId, id)).orderBy(desc(infracoesMais18Table.criadaEm), desc(infracoesMais18Table.id));
    res.json({
      ativas: await contarInfracoesAtivas(db, id),
      total: rows.length,
      infracoes: rows.map((i) => ({
        id: i.id, tipoConteudo: i.tipoConteudo, conteudoId: i.conteudoId, origem: i.origem, numero: i.numero, acao: i.acao,
        adminId: i.adminId, reportId: i.reportId, motivo: i.motivo, criadaEm: i.criadaEm,
        anulada: i.anuladaEm ? { em: i.anuladaEm, por: i.anuladaPor, motivo: i.anuladaMotivo } : null,
      })),
    });
  } catch (err) {
    (req as any).log?.error({ err: err instanceof Error ? err.name : "erro" }, "Erro ao listar infrações");
    res.status(500).json({ error: "Erro interno." });
  }
});

// DESATIVADO: eliminar só os ficheiros de conteúdo retirado destruía a prova. O conteúdo retirado fica retido;
// para apagar de vez, a denúncia tem de estar decidida e o conteúdo é eliminado por inteiro (com motivo): DELETE /admin/posts/:id.
router.delete("/admin/content/:type/:id/ficheiros", requireAdmin, (_req: AdminRequest, res): void => {
  res.status(409).json({ error: "Eliminar apenas os ficheiros está desativado: o conteúdo retirado fica retido como prova. Para o apagar de vez, a denúncia tem de estar decidida e arquivada, e o conteúdo é eliminado por inteiro, com motivo." });
});

// ────────────────────────────────────────────────────────────────────────────
// FINANCE
// ────────────────────────────────────────────────────────────────────────────

router.get("/admin/finance/kpis", async (req, res) => {
  try {
    const inicioMes = new Date();
    inicioMes.setDate(1);
    inicioMes.setHours(0, 0, 0, 0);

    const [
      [{ receitaTotal, comissaoTotal }],
      [{ receitaMes }],
      [{ totalTransacoes }],
    ] = await Promise.all([
      db.select({
        receitaTotal: sum(purchasesTable.valor),
        comissaoTotal: sum(purchasesTable.comissao)
      }).from(purchasesTable),
      db.select({ receitaMes: sum(purchasesTable.valor) }).from(purchasesTable)
        .where(gte(purchasesTable.criadoEm, inicioMes)),
      // PR 27: o que conta é o nº de PAGAMENTOS do comprador (uma venda de colaboração = duas linhas em purchases, mas um só pagamento: só se contam as linhas que não são da parceira)
      db.select({ totalTransacoes: count() }).from(purchasesTable).where(eq(purchasesTable.colabParceira, false)),
    ]);

    const total = Number(receitaTotal ?? 0);
    const comissao = Number(comissaoTotal ?? 0);
    const mes = Number(receitaMes ?? 0);
    const txCount = Number(totalTransacoes);

    // Carregamentos creditados em PRODUÇÃO (o sandbox vai à parte, fora do total): ver lerCarregamentos.
    const carregamentos = await lerCarregamentos(inicioMes);

    // Levantamentos das criadoras: «concluídos» = pagos; «pendentes» = ainda por pagar (pedido, aprovado ou retido: os ganhos já estão reservados).
    const lev = await db.select({ status: withdrawalRequestsTable.status, total: sum(withdrawalRequestsTable.amount), n: count() }).from(withdrawalRequestsTable).groupBy(withdrawalRequestsTable.status);
    const somaLev = (...estados: string[]) => lev.filter((l) => estados.includes(l.status)).reduce((a, l) => a + Number(l.total ?? 0), 0);
    const payouts = { concluidos: somaLev("pago"), pendentes: somaLev("pendente", "aprovado", "retido") };

    // PR 27 (só leitura): por tipo (nº de pagamentos, valor e comissão; as mensagens prioritárias têm o seu próprio tipo) e a parte das colaborações. Cada linha de purchases guarda a PARTE dela: somar as linhas
    // dá o que o comprador pagou e a comissão da plataforma UMA vez cada.
    const porTipo = (((await db.execute(sql`SELECT tipo::text AS tipo, count(*) FILTER (WHERE NOT colab_parceira)::int AS pagamentos, coalesce(sum(valor),0)::numeric(14,2) AS valor, coalesce(sum(comissao),0)::numeric(14,2) AS comissao
      FROM purchases GROUP BY tipo ORDER BY tipo`)) as any).rows as any[]).map((r) => ({ tipo: r.tipo as string, pagamentos: Number(r.pagamentos), valor: Number(r.valor), comissao: Number(r.comissao) }));
    const [colabRow] = ((await db.execute(sql`SELECT count(*) FILTER (WHERE NOT colab_parceira)::int AS vendas, coalesce(sum(valor),0)::numeric(14,2) AS valor, coalesce(sum(comissao),0)::numeric(14,2) AS comissao,
      coalesce(sum(valor - comissao) FILTER (WHERE NOT colab_parceira),0)::numeric(14,2) AS autoras, coalesce(sum(valor - comissao) FILTER (WHERE colab_parceira),0)::numeric(14,2) AS parceiras
      FROM purchases WHERE colab_id IS NOT NULL`)) as any).rows as any[];
    const colab = { vendas: Number(colabRow?.vendas ?? 0), valor: Number(colabRow?.valor ?? 0), comissao: Number(colabRow?.comissao ?? 0), ganhoAutoras: Number(colabRow?.autoras ?? 0), ganhoParceiras: Number(colabRow?.parceiras ?? 0) };

    res.json({
      receitaTotal: total,
      volumeBruto: total,   // PR 27: o que os compradores pagaram, UMA vez (soma das linhas: numa colaboração a soma das duas partes é o pago)
      comissaoRetida: comissao,
      pagoCriadores: total - comissao,
      ganhosCriadoras: total - comissao,   // PR 27: o mesmo valor, com o nome que o ecrã usa
      pagamentos: txCount,
      porTipo,
      colab,
      ticketMedio: txCount > 0 ? Math.round(total / txCount) : 0,
      receitaMes: mes,
      carregamentos,
      payouts,
      crescimentoMes: 0, // requereria dados do mês anterior
    });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter KPIs financeiros");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/finance/transactions", async (req, res) => {
  try {
    const { page = "1", limit = "10", tipo, colab } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    const pageNum = pg.page, limitNum = pg.limit;
    const offset = (pageNum - 1) * limitNum;

    const conditions: any[] = [];
    if (tipo) {
      if (!(purchasesTable.tipo.enumValues as readonly string[]).includes(tipo)) return void res.status(400).json({ error: "Tipo inválido." });
      conditions.push(eq(purchasesTable.tipo, tipo as any));
    }
    // PR 27: ?colab=1 → só as linhas de vendas em colaboração (as duas de cada venda)
    if (colab !== undefined) { if (colab !== "1") return void res.status(400).json({ error: "Filtro de colaboração inválido." }); conditions.push(isNotNull(purchasesTable.colabId)); }
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const compradorAlias = sql`pagador`;
    const vendedorAlias = sql`recetor`;

    const [rows, [{ total }]] = await Promise.all([
      db.select({
        id: purchasesTable.id,
        tipo: purchasesTable.tipo,
        valor: purchasesTable.valor,
        comissao: purchasesTable.comissao,
        compradorId: purchasesTable.compradorId,
        vendedorId: purchasesTable.vendedorId,
        descricao: purchasesTable.descricao,
        criadoEm: purchasesTable.criadoEm,
        // Nomes de utilizador (nunca emails) para o ecrã mostrar quem pagou e quem recebeu; só leitura.
        pagadorUsername: sql<string | null>`(select u.username from users u where u.id = ${purchasesTable.compradorId})`,
        recetorUsername: sql<string | null>`(select u.username from users u where u.id = ${purchasesTable.vendedorId})`,
        // PR 27 (só leitura): a venda em colaboração aparece nas DUAS linhas, ligadas. Colunas qualificadas à mão: o drizzle omite o nome da tabela em consultas de uma só tabela.
        colabId: purchasesTable.colabId,
        colabParceira: purchasesTable.colabParceira,
        linhaLigadaId: sql<number | null>`(CASE WHEN purchases.colab_id IS NULL THEN NULL WHEN purchases.colab_parceira THEN purchases.colab_origem_id ELSE (SELECT p2.id FROM purchases p2 WHERE p2.colab_origem_id = purchases.id LIMIT 1) END)`,
        // O que o COMPRADOR pagou nesta venda e a comissão total dela (as duas linhas somadas); nas vendas normais é o valor e a comissão da própria linha.
        valorPago: sql<string>`(CASE WHEN purchases.colab_id IS NULL THEN purchases.valor WHEN purchases.colab_parceira THEN purchases.valor + coalesce((SELECT o.valor FROM purchases o WHERE o.id = purchases.colab_origem_id), 0) ELSE purchases.valor + coalesce((SELECT sum(p2.valor) FROM purchases p2 WHERE p2.colab_origem_id = purchases.id), 0) END)::numeric(14,2)`,
        comissaoVenda: sql<string>`(CASE WHEN purchases.colab_id IS NULL THEN purchases.comissao WHEN purchases.colab_parceira THEN purchases.comissao + coalesce((SELECT o.comissao FROM purchases o WHERE o.id = purchases.colab_origem_id), 0) ELSE purchases.comissao + coalesce((SELECT sum(p2.comissao) FROM purchases p2 WHERE p2.colab_origem_id = purchases.id), 0) END)::numeric(14,2)`,
      })
        .from(purchasesTable)
        .where(where)
        .orderBy(desc(purchasesTable.criadoEm), desc(purchasesTable.id))
        .limit(limitNum)
        .offset(offset),
      db.select({ total: count() }).from(purchasesTable).where(where),
    ]);

    res.json(paginate(
      rows.map(r => ({ ...r, valor: Number(r.valor), comissao: Number(r.comissao ?? 0), valorPago: Number(r.valorPago), comissaoVenda: Number(r.comissaoVenda) })),
      Number(total), pageNum, limitNum
    ));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar transacções");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/finance/transactions/export", async (req: AdminRequest, res) => {
  try {
    // A exportação fica no audit_log (admin, quando, filtros e nº de linhas) NA MESMA transação da leitura: se o registo falhar, nada é exportado.
    const rows = await db.transaction(async (tx) => {
      const linhas = await tx
        .select()
        .from(purchasesTable)
        .orderBy(desc(purchasesTable.criadoEm))
        .limit(10000);
      await auditNaTransacao(tx, req, "transacoes_exportadas", "platform", null, {
        formato: "csv", filtros: { ordem: "criadoEm desc", limite: 10000 }, linhas: linhas.length,
      });
      return linhas;
    });

    // CSV seguro: cada transação numa só linha (quebras de linha do texto passam a espaço), texto entre aspas com as aspas duplicadas,
    // e texto que começa por = + - @ (ou tab/CR) leva um apóstrofo à frente para o Excel/Sheets o tratar como texto e não como fórmula.
    const csvTexto = (v: unknown): string => {
      let t = String(v ?? "").replace(/[\r\n]+/g, " ");
      if (/^[=+\-@\t]/.test(t)) t = `'${t}`;
      return /[",]/.test(t) || t !== String(v ?? "") ? `"${t.replace(/"/g, '""')}"` : t;
    };
    // PR 27: colunas acrescentadas NO FIM (as anteriores não mudam): comissão da linha, colaboração e a linha ligada (a outra metade da venda)
    const headers = ["id", "tipo", "valor", "compradorId", "vendedorId", "descricao", "criadoEm", "comissao", "colabId", "linhaLigadaId"];
    const ligada = new Map<number, number>();
    for (const r of rows) if (r.colabParceira && r.colabOrigemId !== null) { ligada.set(r.colabOrigemId, r.id); ligada.set(r.id, r.colabOrigemId); }
    const csvRows = rows.map(r =>
      [r.id, csvTexto(r.tipo), r.valor, r.compradorId, r.vendedorId, csvTexto(r.descricao), r.criadoEm.toISOString(), r.comissao ?? "", r.colabId ?? "", ligada.get(r.id) ?? ""].join(",")
    );
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=transacoes.csv");
    res.send([headers.join(","), ...csvRows].join("\n"));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao exportar transacções");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ── PR 27: painel «Colaborações» (SÓ LEITURA; funciona com o interruptor desligado: lê o que já existe) ─────────────────────────────────────────────
router.get("/admin/colaboracoes", async (req, res) => {
  try {
    const { page = "1", limit = "20", estado, q } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    if (estado !== undefined && !(ESTADOS_COLAB_ADMIN as readonly string[]).includes(estado)) return void res.status(400).json({ error: "Estado inválido." });
    const r = await listarColaboracoes({ estado, q, limite: pg.limit, deslocamento: (pg.page - 1) * pg.limit });
    res.json({ ...paginate(r.itens, r.total, pg.page, pg.limit), porEstado: r.porEstado });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar colaborações");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/colaboracoes/:id", async (req, res) => {
  try {
    const id = idDe(req.params.id); if (id === null) return void res.status(400).json({ error: "ID inválido." });
    const d = await detalheColaboracao(id);
    if (!d) return void res.status(404).json({ error: "Colaboração não encontrada." });
    res.json(d);
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter colaboração");
    res.status(500).json({ error: "Erro interno." });
  }
});

const WITHDRAWAL_STATUSES = ["pendente", "aprovado", "rejeitado", "pago", "retido"] as const;
type WithdrawalStatus = typeof WITHDRAWAL_STATUSES[number];
/**
 * Máquina de estados rígida: pendente→aprovado→pago; pendente→rejeitado; pago e rejeitado são finais.
 * Retenção (Termos para Criadoras, Art. 6.º): pendente|aprovado→retido→aprovado (libertar) | rejeitado. O retido não vai a pago
 * nem volta a pendente; os ganhos ficam reservados enquanto está retido e só voltam na rejeição (uma vez).
 */
const WITHDRAWAL_TRANSITIONS: Record<WithdrawalStatus, WithdrawalStatus[]> = {
  pendente: ["aprovado", "rejeitado", "retido"],
  aprovado: ["pago", "retido"],
  retido: ["aprovado", "rejeitado"],
  rejeitado: [],
  pago: [],
};

class WithdrawalHttpError extends Error {
  constructor(msg: string, public readonly httpStatus: number) {
    super(msg);
  }
}

router.get("/admin/withdrawals", async (req, res) => {
  try {
    const { page = "1", limit = "10", status } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    const pageNum = pg.page, limitNum = pg.limit;
    const offset = (pageNum - 1) * limitNum;

    if (status && !WITHDRAWAL_STATUSES.includes(status as WithdrawalStatus)) {
      return void res.status(400).json({ error: `Estado inválido. Valores permitidos: ${WITHDRAWAL_STATUSES.join(", ")}` });
    }
    const conditions: any[] = [];
    if (status) conditions.push(eq(withdrawalRequestsTable.status, status as WithdrawalStatus));
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, [{ total }]] = await Promise.all([
      db.select({
        id: withdrawalRequestsTable.id,
        creatorId: withdrawalRequestsTable.creatorId,
        creatorUsername: usersTable.username,
        amount: withdrawalRequestsTable.amount,
        method: withdrawalRequestsTable.method,
        status: withdrawalRequestsTable.status,
        processedBy: withdrawalRequestsTable.processedBy,
        processedAt: withdrawalRequestsTable.processedAt,
        notes: withdrawalRequestsTable.notes,
        criadoEm: withdrawalRequestsTable.criadoEm,
        retidoEm: withdrawalRequestsTable.retidoEm,
        retidoMotivo: withdrawalRequestsTable.retidoMotivo,
        retidoMotivoVisivel: withdrawalRequestsTable.retidoMotivoVisivel,
        creatorBanidaEm: usersTable.banidaEm,
        // destinationDetails (IBAN) NUNCA em listagens: só no detalhe, com audit_log.
      })
        .from(withdrawalRequestsTable)
        .leftJoin(usersTable, eq(withdrawalRequestsTable.creatorId, usersTable.id))
        .where(where)
        .orderBy(desc(withdrawalRequestsTable.criadoEm))
        .limit(limitNum)
        .offset(offset),
      db.select({ total: count() }).from(withdrawalRequestsTable).where(where),
    ]);

    res.json(paginate(
      rows.map(({ creatorBanidaEm, ...r }) => ({ ...r, amount: Number(r.amount), creatorBanida: creatorBanidaEm !== null })),
      Number(total), pageNum, limitNum
    ));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar levantamentos");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Detalhe de um pedido, com os dados de pagamento. Cada visualização grava audit_log NA MESMA transação:
// se o registo falhar, o IBAN não é devolvido.
router.get("/admin/withdrawals/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });

    const row = await db.transaction(async (tx) => {
      const [w] = await tx.select().from(withdrawalRequestsTable).where(eq(withdrawalRequestsTable.id, id)).limit(1);
      if (!w) throw new WithdrawalHttpError("Pedido não encontrado", 404);
      await tx.insert(auditLogTable).values({
        adminId: req.adminId!,
        action: "withdrawal_dados_vistos",
        targetType: "withdrawal",
        targetId: id,
        details: { creatorId: w.creatorId },
        ipAddress: req.ip ?? null,
      });
      return w;
    });

    res.set("Cache-Control", "no-store");
    res.json({ ...row, amount: Number(row.amount) });
  } catch (err) {
    if (err instanceof WithdrawalHttpError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err }, "Erro ao obter levantamento");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.patch("/admin/withdrawals/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido" });

    const novo = req.body?.status;
    if (!WITHDRAWAL_STATUSES.includes(novo)) {
      return void res.status(400).json({ error: `Estado inválido. Valores permitidos: ${WITHDRAWAL_STATUSES.join(", ")}` });
    }
    const notes = typeof req.body.notes === "string" ? req.body.notes.slice(0, 500) : undefined;

    // Retenção: motivo obrigatório (10 a 500 caracteres, validado AQUI e depois do trim) antes de abrir a transação.
    const motivoRetencao = typeof req.body.motivo === "string" ? req.body.motivo.trim() : "";
    const ocultarMotivo = req.body.ocultarMotivo === true;
    if (novo === "retido" && (motivoRetencao.length < 10 || motivoRetencao.length > 500)) {
      return void res.status(400).json({ error: "Indica o motivo da retenção (entre 10 e 500 caracteres)." });
    }

    const updated = await db.transaction(async (tx) => {
      const [peek] = await tx.select({ creatorId: withdrawalRequestsTable.creatorId }).from(withdrawalRequestsTable)
        .where(eq(withdrawalRequestsTable.id, id)).limit(1);
      if (!peek) throw new WithdrawalHttpError("Pedido não encontrado", 404);

      // Ordem de locks igual à do pedido da criadora (utilizador → pedido): sem deadlocks.
      await tx.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, peek.creatorId)).for("update");
      const [w] = await tx.select().from(withdrawalRequestsTable).where(eq(withdrawalRequestsTable.id, id)).for("update");
      if (!w) throw new WithdrawalHttpError("Pedido não encontrado", 404);

      // O estado é lido DEPOIS do lock: dois PATCH em simultâneo não passam ambos.
      if (!WITHDRAWAL_TRANSITIONS[w.status].includes(novo)) {
        throw new WithdrawalHttpError(`Transição inválida: ${w.status} → ${novo}`, 409);
      }

      // Rejeição: devolve a reserva UMA vez (só se transita de pendente). Aprovar/pagar não mexem em ganhos.
      if (novo === "rejeitado") {
        await tx.update(usersTable).set({ ganhos: sql`${usersTable.ganhos} + ${Number(w.amount)}` }).where(eq(usersTable.id, w.creatorId));
      }

      const [u] = await tx.update(withdrawalRequestsTable)
        .set({
          status: novo, processedBy: req.adminId ?? undefined, processedAt: new Date(), ...(notes !== undefined ? { notes } : {}),
          ...(novo === "retido" ? { retidoEm: new Date(), retidoPor: req.adminId ?? null, retidoMotivo: motivoRetencao, retidoMotivoVisivel: !ocultarMotivo } : {}),
        })
        .where(eq(withdrawalRequestsTable.id, id)).returning();

      // Retenção e libertação: notificam a criadora NA MESMA transação (sem IBAN; o motivo só se não estiver escondido).
      // Se a notificação falhar, reverte tudo (estado, auditoria).
      if (novo === "retido") {
        const valor = Number(w.amount).toLocaleString("pt-PT");
        const base = `O teu pedido de levantamento de ${valor} Kz foi retido ao abrigo do Artigo 6.º dos Termos para Criadoras.`;
        await notificarSistema(tx, w.creatorId, ocultarMotivo
          ? `${base} Para mais informações contacta ${emailLegal()}.`
          : `${base} Motivo: ${motivoRetencao.replace(/[.\s]+$/, "")}.`);
      } else if (w.status === "retido" && novo === "aprovado") {
        await notificarSistema(tx, w.creatorId, `O teu levantamento de ${Number(w.amount).toLocaleString("pt-PT")} Kz foi libertado e segue para pagamento.`);
      }

      // Rejeição: notifica a criadora NA MESMA transação (motivo, sem IBAN nem dados bancários).
      // Se a notificação falhar, reverte tudo (estado, reembolso e auditoria).
      if (novo === "rejeitado") {
        const motivo = (u.notes ?? "").trim();
        await tx.insert(notificationsTable).values({
          destinatarioId: w.creatorId,
          tipo: "sistema",
          alvoId: id,
          mensagem: `O teu pedido de levantamento de ${Number(w.amount).toLocaleString("pt-PT")} Kz foi rejeitado.${motivo ? ` Motivo: ${motivo}.` : ""} Os ganhos voltaram à tua conta.`,
        });
      }

      // Auditoria dentro da transação: se falhar, reverte estado e reembolso.
      await tx.insert(auditLogTable).values({
        adminId: req.adminId!,
        action: `withdrawal_${novo}`,
        targetType: "withdrawal",
        targetId: id,
        details: {
          before: { status: w.status }, after: { status: novo, notes: u.notes }, amount: Number(w.amount), reembolso: novo === "rejeitado",
          ...(novo === "retido" ? { retencao: { motivo: motivoRetencao, motivoVisivel: !ocultarMotivo } } : {}),
        },
        ipAddress: req.ip ?? null,
      });
      return u;
    });

    // Remover destinationDetails (IBAN) da resposta
    const { destinationDetails: _stripped, ...safeWithdrawal } = updated as any;
    res.json({ ...safeWithdrawal, amount: Number(safeWithdrawal.amount) });
  } catch (err) {
    if (err instanceof WithdrawalHttpError) return void res.status(err.httpStatus).json({ error: err.message });
    (req as any).log?.error({ err }, "Erro ao processar levantamento");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// TOP-UPS
// ────────────────────────────────────────────────────────────────────────────

/**
 * Lista pedidos de carregamento da base de dados real.
 *
 * O estado interno dos top-ups usa os valores portugueses "pendente",
 * "aprovado" e "rejeitado" (ao contrário dos levantamentos, que usam
 * pending/approved/rejected). Quando não é enviado filtro, devolvemos todos
 * os estados para que nenhum pedido fique invisível por omissão.
 */
router.get("/admin/topups", async (req, res) => {
  try {
    const { page = "1", limit = "20", status } = req.query as Record<string, string>;
    const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
    const pageNum = pg.page, limitNum = pg.limit;
    const offset = (pageNum - 1) * limitNum;

    // «processando» (pagamento automático em curso) e «revisao_manual» (automático por rever) também se podem filtrar; «origem» filtra pelo canal (manual, appypay, kursipay, sellorapay ou «automatico»).
    const estadosValidos = ["pendente", "aprovado", "rejeitado", "processando", "revisao_manual"];
    const conditions: any[] = [];
    if (status && estadosValidos.includes(status)) {
      conditions.push(eq(topupRequestsTable.status, status));
    }
    const origem = typeof (req.query as Record<string, string>)["origem"] === "string" ? (req.query as Record<string, string>)["origem"] : "";
    if (origem === "automatico") conditions.push(inArray(topupRequestsTable.paymentMethod, ["kursipay", "sellorapay", "gpo", "ref"]));
    else if (["manual", "kursipay", "sellorapay"].includes(origem)) conditions.push(eq(topupRequestsTable.paymentMethod, origem));
    else if (origem === "appypay") conditions.push(inArray(topupRequestsTable.paymentMethod, ["gpo", "ref"]));
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, [{ total }]] = await Promise.all([
      db.select({
        id: topupRequestsTable.id,
        userId: topupRequestsTable.userId,
        username: usersTable.username,
        nomeCompleto: usersTable.nomeExibicao,
        amount: topupRequestsTable.amount,
        reference: topupRequestsTable.reference,
        status: topupRequestsTable.status,
        // O comprovativo (ficheiro em base64, pode ter MB) NÃO vem na lista: só o detalhe o devolve, auditado (GET /admin/topups/:id/comprovativo)
        // Estado da conta (para o admin ver, antes de aprovar, se está inativa: nunca se aprova um carregamento a uma conta inativa)
        contaAtiva: usersTable.ativo,
        contaEstado: sql<string>`(case when ${usersTable.banidaEm} is not null then 'banida' when ${usersTable.encerradaEm} is not null then 'encerrada' when not ${usersTable.ativo} then 'suspensa' else 'ativa' end)`,
        temComprovativo: sql<boolean>`(${topupRequestsTable.comprovantivoBase64} is not null and length(${topupRequestsTable.comprovantivoBase64}) > 0)`,
        comprovantivoNome: topupRequestsTable.comprovantivoNome,
        processadoPor: topupRequestsTable.processadoPor,
        processadoEm: topupRequestsTable.processadoEm,
        notas: topupRequestsTable.notas,
        criadoEm: topupRequestsTable.criadoEm,
        // Origem do carregamento (automáticos: kursiPay hospedado/direto e Sellorapay): canal, método/modo e data do pagamento; a comissão só existe se o fornecedor a devolveu.
        canal: topupRequestsTable.paymentMethod,
        taxaFee: topupRequestsTable.taxaFee,
        valorNet: topupRequestsTable.valorNet,
        taxaPercent: topupRequestsTable.taxaPercent,
        kpModo: kursipayPagamentosTable.modo,
        kpMetodo: kursipayPagamentosTable.metodo,
        kpPagoEm: kursipayPagamentosTable.pagoEm,
        spMetodo: pagamentosExternosTable.metodo,
        spPagoEm: pagamentosExternosTable.pagoEm,
        spMotivo: pagamentosExternosTable.motivoRevisao,
      })
        .from(topupRequestsTable)
        .innerJoin(usersTable, eq(topupRequestsTable.userId, usersTable.id))
        .leftJoin(kursipayPagamentosTable, eq(kursipayPagamentosTable.topupRequestId, topupRequestsTable.id))
        .leftJoin(pagamentosExternosTable, eq(pagamentosExternosTable.topupRequestId, topupRequestsTable.id))
        .where(where)
        .orderBy(desc(topupRequestsTable.criadoEm))
        .limit(limitNum)
        .offset(offset),
      db.select({ total: count() }).from(topupRequestsTable).where(where),
    ]);

    res.json(paginate(
      rows.map(({ canal, kpModo, kpMetodo, kpPagoEm, spMetodo, spPagoEm, spMotivo, taxaFee, valorNet, taxaPercent, ...row }) => {
        const metodoMulticaixa = (m: string | null) => (m === "multicaixa_express" ? "Multicaixa Express" : m === "reference" ? "Referência" : null);
        const fornecedor = canal === "kursipay" || canal === "sellorapay" ? canal : null;
        const metodo = canal === "kursipay" ? (kpModo === "direto" ? `Direto${metodoMulticaixa(kpMetodo) ? ` · ${metodoMulticaixa(kpMetodo)}` : ""}` : "Hospedado (página de pagamento)")
          : canal === "sellorapay" ? (metodoMulticaixa(spMetodo) ?? "Multicaixa") : canal === "gpo" ? "AppyPay · Multicaixa Express" : canal === "ref" ? "AppyPay · Referência" : "Transferência manual";
        const pagoEm = kpPagoEm ?? spPagoEm ?? null;
        return {
          ...row,
          amount: Number(row.amount),
          processadoEm: row.processadoEm?.toISOString() ?? null,
          criadoEm: row.criadoEm.toISOString(),
          adminNota: row.notas,
          fornecedor, metodo, automatico: canal !== "manual", pagoEm: pagoEm ? pagoEm.toISOString() : null,
          motivoRevisao: row.status === "revisao_manual" ? spMotivo ?? null : null,
          // Comissão do fornecedor (Kz): só quando o fornecedor a devolveu na confirmação; nunca estimada.
          taxaFee: taxaFee === null ? null : Number(taxaFee), valorNet: valorNet === null ? null : Number(valorNet), taxaPercent: taxaPercent === null ? null : Number(taxaPercent),
        };
      }),
      Number(total),
      pageNum,
      limitNum,
    ));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao listar carregamentos");
    res.status(500).json({ error: "Erro interno." });
  }
});

// Comprovativo de um carregamento (base64 em JSON). Cada visualização grava audit_log NA MESMA transação: se o registo falhar, o ficheiro não é devolvido.
router.get("/admin/topups/:id/comprovativo", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return void res.status(400).json({ error: "ID inválido." });
  try {
    const out = await db.transaction(async (tx) => {
      const [t] = await tx.select({ id: topupRequestsTable.id, userId: topupRequestsTable.userId, base64: topupRequestsTable.comprovantivoBase64, nome: topupRequestsTable.comprovantivoNome })
        .from(topupRequestsTable).where(eq(topupRequestsTable.id, id)).limit(1);
      if (!t || !t.base64) return null;
      await auditNaTransacao(tx, req, "topup_comprovativo_visto", "topup", id, { userId: t.userId });
      return { id: t.id, nome: t.nome ?? null, comprovantivoBase64: t.base64 };
    });
    if (!out) return void res.status(404).json({ error: "Comprovativo não encontrado." });
    res.set("Cache-Control", "no-store");
    res.json(out);
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao obter comprovativo");
    res.status(500).json({ error: "Erro interno." });
  }
});

/**
 * Aprova ou rejeita um pedido. A aprovação credita o saldo uma única vez:
 * a transacção actualiza apenas pedidos ainda pendentes e só depois credita
 * o utilizador, evitando crédito duplicado em cliques concorrentes.
 */
class TopupHttpError extends Error {
  constructor(msg: string, public readonly httpStatus: number, public readonly codigo: string) { super(msg); }
}
const kzTexto = (v: number) => `${v.toLocaleString("pt-PT")} Kz`;

router.patch("/admin/topups/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  const notas = typeof req.body?.notas === "string" ? req.body.notas.trim().slice(0, 500) : undefined;

  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  if (status !== "aprovado" && status !== "rejeitado") {
    res.status(400).json({ error: "Estado inválido. Use 'aprovado' ou 'rejeitado'." });
    return;
  }

  try {
    const updated = await db.transaction(async (tx) => {
      // 1. Bloqueia o pedido: dois PATCH em simultâneo não passam ambos (o 2.º vê o estado já decidido).
      const [pedido] = await tx.select().from(topupRequestsTable).where(eq(topupRequestsTable.id, id)).limit(1).for("update");
      if (!pedido || pedido.status !== "pendente") return null;
      const valor = Number(pedido.amount);

      // 2. Regras de quem decide (ANTES de mexer em nada).
      if (pedido.userId === req.adminId) throw new TopupHttpError("Não podes aprovar nem rejeitar o teu próprio pedido de carregamento.", 403, "proprio_pedido");
      if (status === "aprovado" && valor > LIMITE_APROVACAO_ADMIN && req.adminRole !== "superadmin") {
        throw new TopupHttpError(`Carregamentos acima de ${kzTexto(LIMITE_APROVACAO_ADMIN)} só os pode aprovar um superadmin.`, 403, "acima_do_limite");
      }

      // 3. A conta é bloqueada (FOR UPDATE) antes de ler o saldo e de creditar; conta inativa não recebe créditos.
      const [conta] = await tx.select({ saldo: usersTable.saldo, ativo: usersTable.ativo }).from(usersTable).where(eq(usersTable.id, pedido.userId)).limit(1).for("update");
      if (status === "aprovado" && (!conta || !conta.ativo)) {
        throw new TopupHttpError("Esta conta está inativa (suspensa, encerrada ou banida): o carregamento não pode ser aprovado.", 409, "conta_inativa");
      }

      // 4. Decide o pedido (condicional: continua a exigir «pendente»).
      const [request] = await tx
        .update(topupRequestsTable)
        .set({
          status,
          processadoPor: req.adminId!,
          processadoEm: new Date(),
          ...(notas !== undefined ? { notas: notas || null } : {}),
        })
        .where(and(eq(topupRequestsTable.id, id), eq(topupRequestsTable.status, "pendente")))
        .returning();
      if (!request) return null;

      // 5. Crédito: o valor vem SEMPRE da linha da BD.
      let saldoAntes: number | null = null, saldoDepois: number | null = null;
      if (status === "aprovado") {
        saldoAntes = Number(conta!.saldo);
        const [c] = await tx.update(usersTable).set({ saldo: sql`${usersTable.saldo} + ${request.amount}` }).where(eq(usersTable.id, request.userId)).returning({ saldo: usersTable.saldo });
        saldoDepois = Number(c.saldo);
      }

      // 6. Auditoria (com saldo antes e depois) e notificação ao utilizador, na MESMA transação: se uma falhar, nada fica.
      await auditNaTransacao(tx, req, status === "aprovado" ? "topup_approved" : "topup_rejected", "topup", id, {
        amount: valor,
        userId: request.userId,
        reference: request.reference,
        notas: notas ?? null,
        ...(status === "aprovado" ? { before: { saldo: saldoAntes }, after: { saldo: saldoDepois } } : {}),
      });
      await notificarSistema(tx, request.userId, status === "aprovado"
        ? `O teu carregamento de ${kzTexto(valor)} foi aprovado. O saldo já está na tua carteira.`
        : `O teu pedido de carregamento de ${kzTexto(valor)} não foi aprovado.${notas ? ` Motivo: ${notas.replace(/[.\s]+$/, "")}.` : ""}`);

      return request;
    });

    if (!updated) {
      res.status(409).json({ error: "Este pedido já foi processado ou não existe." });
      return;
    }

    res.json({
      id: updated.id,
      userId: updated.userId,
      amount: Number(updated.amount),
      reference: updated.reference,
      status: updated.status,
      processadoPor: updated.processadoPor,
      processadoEm: updated.processadoEm?.toISOString() ?? null,
      notas: updated.notas,
      criadoEm: updated.criadoEm.toISOString(),
    });
  } catch (err) {
    if (err instanceof TopupHttpError) { res.status(err.httpStatus).json({ error: err.message, codigo: err.codigo }); return; }
    (req as any).log?.error({ err }, "Erro ao processar carregamento");
    res.status(500).json({ error: "Erro ao processar pedido de carregamento." });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// BROADCAST
// ────────────────────────────────────────────────────────────────────────────

// ── Envio de teste de email: SÓ superadmin, SÓ para o email do próprio superadmin autenticado (o corpo do pedido é ignorado) ──
const emailTesteCounts = new Map<number, { count: number; resetAt: number }>();
const MSG_EMAIL_TESTE: Record<MotivoFalha, string> = {
  desligado: "O envio de email está desligado (EMAIL_TRANSPORTE não é «smtp»).",
  configuracao_incompleta: "A configuração de email está incompleta (vê o aviso no arranque da API: só lista nomes de variáveis).",
  autenticacao: "O servidor de email recusou as credenciais.",
  ligacao: "Não foi possível ligar ao servidor de email.",
  rejeitado: "O servidor de email rejeitou a mensagem.",
  mensagem_invalida: "Mensagem inválida.",
  erro: "Não foi possível enviar o email.",
};
router.post("/admin/email/teste", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (req.adminRole !== "superadmin") return void res.status(403).json({ error: "Apenas o superadmin pode enviar o email de teste." });
  // Limite por admin: 3 pedidos em 15 minutos (conta as tentativas, não só os sucessos).
  const agora = Date.now(), e = emailTesteCounts.get(req.adminId!);
  if (!e || e.resetAt < agora) emailTesteCounts.set(req.adminId!, { count: 1, resetAt: agora + 15 * 60_000 });
  else if (++e.count > 3) return void res.status(429).json({ error: "Demasiados envios de teste. Tenta novamente em 15 minutos." });
  try {
    const [eu] = await db.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, req.adminId!)).limit(1);
    if (!eu) return void res.status(404).json({ error: "Conta não encontrada." });
    // Registo ANTES de enviar (se falhar, nada é enviado). Sem o endereço nem qualquer valor de configuração.
    await db.transaction(async (tx) => {
      await auditNaTransacao(tx, req, "email_teste_enviado", "user", req.adminId!, { transporte: lerConfigEmail().transporte, destino: "o próprio superadmin" });
    });
    const r = await enviarEmail({
      para: eu.email,
      assunto: "Teste de envio — Xclusive",
      texto: "Este é um email de teste enviado pelo painel da Xclusive.\n\nSe o recebeste, o envio de email está configurado. Não precisas de responder.",
    });
    if (r.ok) return void res.json({ enviado: true });
    res.status(503).json({ enviado: false, motivo: r.motivo, mensagem: MSG_EMAIL_TESTE[r.motivo] });
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro no envio de teste de email");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.post("/admin/broadcast", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (req.adminRole !== "superadmin") { res.status(403).json({ error: "Apenas o superadmin pode enviar difusões a todos os utilizadores." }); return; }
  try {
    const { titulo, mensagem, segmento } = req.body;
    if (!titulo || !mensagem) {
      return void res.status(400).json({ error: "titulo e mensagem são obrigatórios." });
    }

    const conditions: any[] = [eq(usersTable.ativo, true), notInArray(usersTable.role, ['admin', 'superadmin'])];
    if (segmento === "creators" || segmento === "criadores") {
      conditions.push(eq(usersTable.tipoConta, "criador"));
    } else if (segmento === "users" || segmento === "fans") {
      conditions.push(eq(usersTable.tipoConta, "pessoal"));
    } else if (segmento === "inactive") {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      conditions.push(sql`${usersTable.criadoEm} <= ${thirtyDaysAgo}`); // Approximation, as we don't track last login.
    }

    const targetUsers = await db.select({ id: usersTable.id }).from(usersTable).where(and(...conditions));
    
    // Notificações e audit na MESMA transação: se o audit falhar, nenhuma notificação fica enviada.
    const totalCriadas = await db.transaction(async (tx) => {
      let total = 0;
      if (targetUsers.length > 0) {
        // Drizzle ORM supports batch inserts seamlessly via array
        const notificationsData = targetUsers.map(user => ({
          destinatarioId: user.id,
          tipo: "sistema" as const,
          // Sem ator: a difusão não expõe a conta do admin aos utilizadores (id, username e nome).
          mensagem: mensagem.substring(0, 255), // safety limit
        }));

        // Insert in chunks of 500 to avoid query size limits on huge DBs
        const chunkSize = 500;
        for (let i = 0; i < notificationsData.length; i += chunkSize) {
          const chunk = notificationsData.slice(i, i + chunkSize);
          await tx.insert(notificationsTable).values(chunk);
        }
        total = targetUsers.length;
      }
      // Guardar o broadcast no audit_log como registo
      await auditNaTransacao(tx, req, "broadcast_send", "platform", null, {
        titulo,
        mensagem,
        segmento: segmento ?? "todos",
        totalEntregas: total,
      });
      return total;
    });

    res.status(201).json({
      success: true,
      titulo,
      mensagem,
      segmento: segmento ?? "todos",
      totalEntregas: totalCriadas,
      criadoEm: new Date().toISOString(),
    });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao enviar broadcast");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/admin/broadcast/history", async (req, res) => {
  try {
    // Broadcasts registados no audit_log
    const rows = await db
      .select({
        id: auditLogTable.id,
        details: auditLogTable.details,
        criadoEm: auditLogTable.criadoEm,
        adminUsername: usersTable.username,
      })
      .from(auditLogTable)
      .leftJoin(usersTable, eq(auditLogTable.adminId, usersTable.id))
      .where(eq(auditLogTable.action, "broadcast_send"))
      .orderBy(desc(auditLogTable.criadoEm))
      .limit(50);

    res.json(rows.map(r => ({
      id: r.id,
      titulo: (r.details as any)?.titulo ?? "",
      mensagem: (r.details as any)?.mensagem ?? "",
      segmento: (r.details as any)?.segmento ?? "todos",
      enviadoPor: r.adminUsername,
      criadoEm: r.criadoEm,
    })));
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter histórico de broadcasts");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// SETTINGS
// ────────────────────────────────────────────────────────────────────────────

// Defaults aplicados quando a tabela está vazia. A comissão NÃO tem default: vem sempre da base de dados.
// «maintenance_mode» foi retirado (a API nunca o aplicou): a linha que exista na BD fica, mas já não se lê nem se escreve.
const CHAVES_RETIRADAS = new Set(["maintenance_mode"]);
const DEFAULT_SETTINGS: Record<string, unknown> = {
  [REGISTOS_KEY]: { value: true }, // registos abertos por omissão
  allowed_countries: { list: ["AO", "MZ", "ZA", "PT", "BR"] },
  min_withdrawal_amount: { value: 5000 },
};

router.get("/admin/settings", async (req, res) => {
  try {
    const rows = await db.select().from(platformSettingsTable);
    const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS, [COMMISSION_KEY]: null }; // null = não definida
    for (const row of rows) {
      if (!CHAVES_RETIRADAS.has(row.key)) settings[row.key] = row.value;
    }
    res.json(settings);
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao obter definições");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.patch("/admin/settings", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (req.adminRole !== "superadmin") { res.status(403).json({ error: "Apenas o superadmin pode alterar as definições da plataforma." }); return; }

  try {
    const erros: string[] = [];
    const updates: Array<{ key: string; value: unknown }> = [];

    if (req.body.commission_rate !== undefined) {
      // Tem de ser { value: <NÚMERO 0-100> }: null, string, array, booleano ou objeto vazio são recusados,
      // e a taxa nunca pode ser apagada.
      const cr = req.body.commission_rate;
      const v = cr !== null && typeof cr === "object" && !Array.isArray(cr) ? (cr as { value?: unknown }).value : undefined;
      if (!taxaValida(v) || !taxaComDuasCasas(v)) erros.push("commission_rate.value deve ser um número entre 0 e 100 (no máximo 2 casas decimais)");
      else updates.push({ key: COMMISSION_KEY, value: { value: v } });
    }
    if (req.body.registos_abertos !== undefined) {
      // Estritamente boolean: null, string, número, array ou objeto vazio são recusados.
      const v = req.body.registos_abertos?.value;
      if (typeof v !== "boolean") erros.push("registos_abertos.value deve ser boolean");
      else updates.push({ key: REGISTOS_KEY, value: { value: v } });
    }
    if (req.body.allowed_countries !== undefined) {
      const list = req.body.allowed_countries?.list;
      if (!Array.isArray(list) || list.some((c: unknown) => typeof c !== "string" || c.length > 5)) {
        erros.push("allowed_countries.list deve ser um array de códigos de país");
      } else {
        updates.push({ key: "allowed_countries", value: { list } });
      }
    }
    if (req.body.min_withdrawal_amount !== undefined) {
      const val = Number(req.body.min_withdrawal_amount?.value);
      if (!Number.isFinite(val) || val < 0) erros.push("min_withdrawal_amount.value deve ser um número positivo");
      else updates.push({ key: "min_withdrawal_amount", value: { value: val } });
    }

    if (erros.length > 0) return void res.status(400).json({ error: "Dados inválidos", details: erros });

    const beforeRows = await db.select().from(platformSettingsTable);
    const before: Record<string, unknown> = {};
    for (const r of beforeRows) if (!CHAVES_RETIRADAS.has(r.key)) before[r.key] = r.value;

    // Upserts e audit na MESMA transação: se o audit falhar, nada é alterado.
    await db.transaction(async (tx) => {
      // Taxa anterior lida com lock, para o audit registar exatamente o que foi substituído.
      const [antes] = await tx.select({ value: platformSettingsTable.value }).from(platformSettingsTable)
        .where(eq(platformSettingsTable.key, COMMISSION_KEY)).for("update").limit(1);
      const taxaAnterior = (antes?.value as { value?: unknown } | undefined)?.value;
      // Estado anterior dos registos, lido com lock (ausente = aberto), para o audit e para a releitura FOR SHARE do registo.
      // Garante que a linha existe (aberta) antes do lock, para a primeira alteração também ficar protegida de registos em curso.
      if (updates.some((u) => u.key === REGISTOS_KEY)) {
        await tx.insert(platformSettingsTable)
          .values({ key: REGISTOS_KEY, value: { value: true } as any, updatedBy: req.adminId ?? undefined })
          .onConflictDoNothing();
      }
      const [antesReg] = await tx.select({ value: platformSettingsTable.value }).from(platformSettingsTable)
        .where(eq(platformSettingsTable.key, REGISTOS_KEY)).for("update").limit(1);
      const registosAnterior = registosAbertosDe(antesReg?.value);

      for (const upd of updates) {
        await tx.insert(platformSettingsTable)
          .values({ key: upd.key, value: upd.value as any, updatedBy: req.adminId ?? undefined })
          .onConflictDoUpdate({
            target: platformSettingsTable.key,
            set: { value: upd.value as any, updatedBy: req.adminId ?? undefined, updatedAt: new Date() },
          });
      }

      const novaTaxa = updates.find((u) => u.key === COMMISSION_KEY);
      if (novaTaxa) {
        await tx.insert(auditLogTable).values({
          adminId: req.adminId!, action: "commission_rate_update", targetType: "platform", targetId: 0,
          details: { anterior: taxaValida(taxaAnterior) ? taxaAnterior : null, novo: (novaTaxa.value as { value: number }).value },
          ipAddress: req.ip ?? null,
        });
      }
      const novoReg = updates.find((u) => u.key === REGISTOS_KEY);
      if (novoReg) {
        const novo = (novoReg.value as { value: boolean }).value;
        if (novo !== registosAnterior) { // só se mudou
          await tx.insert(auditLogTable).values({
            adminId: req.adminId!, action: "registos_update", targetType: "platform", targetId: 0,
            details: { anterior: registosAnterior, novo }, ipAddress: req.ip ?? null,
          });
        }
      }
      const outras = updates.filter((u) => u.key !== COMMISSION_KEY && u.key !== REGISTOS_KEY);
      if (outras.length > 0) {
        await tx.insert(auditLogTable).values({
          adminId: req.adminId!, action: "settings_update", targetType: "platform", targetId: 0,
          details: { before, after: Object.fromEntries(outras.map((u) => [u.key, u.value])) },
          ipAddress: req.ip ?? null,
        });
      }
    });

    const afterRows = await db.select().from(platformSettingsTable);
    const after: Record<string, unknown> = { ...DEFAULT_SETTINGS, [COMMISSION_KEY]: null };
    for (const r of afterRows) if (!CHAVES_RETIRADAS.has(r.key)) after[r.key] = r.value;

    res.json(after);
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao actualizar definições");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// CONTA OFICIAL (seguir automático no registo) — só superadmin
// ────────────────────────────────────────────────────────────────────────────

const USERNAME_OFICIAL_RE = /^[a-zA-Z0-9_]{3,50}$/;

async function estadoContaOficial(username: string) {
  const [u] = await db.select({ id: usersTable.id, ativo: usersTable.ativo, role: usersTable.role, tipoConta: usersTable.tipoConta, verificado: usersTable.verificado, username: usersTable.username })
    .from(usersTable).where(eq(usersTable.username, username.toLowerCase())).limit(1);
  if (!u) return { existe: false as const, ativa: false, valida: false, motivo: "A conta não existe." };
  const admin = u.role === "admin" || u.role === "superadmin";
  const valida = u.ativo && !admin;
  const motivo = !u.ativo ? "A conta está inativa (encerrada, banida ou suspensa)." : admin ? "A conta é de administração e não pode ser seguida." : null;
  const bv = await lerConfigBoasVindas(u.id);
  return {
    existe: true as const, ativa: u.ativo, valida, motivo, username: u.username, tipoConta: u.tipoConta, verificado: u.verificado,
    boasVindas: { podeConfigurar: u.tipoConta === "criador" && u.verificado, configurada: bv.configurada, ativa: bv.ativa, desativadaPorAdmin: bv.desativadaPorAdmin, temImagem: bv.midiaTipo === "imagem" },
  };
}

router.get("/admin/conta-oficial", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (req.adminRole !== "superadmin") { res.status(403).json({ error: "Apenas o superadmin pode ver esta definição." }); return; }
  try {
    const cfg = await lerSeguirOficial();
    res.json({ ativo: cfg.ativo, username: cfg.username, conta: await estadoContaOficial(cfg.username), boasVindasPlataformaAtiva: await boasVindasLigadas() });
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao obter a conta oficial");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.put("/admin/conta-oficial", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (req.adminRole !== "superadmin") { res.status(403).json({ error: "Apenas o superadmin pode alterar a conta oficial." }); return; }
  try {
    const b = (req.body ?? {}) as { ativo?: unknown; username?: unknown };
    if (b.ativo === undefined && b.username === undefined) { res.status(400).json({ error: "Nada para alterar." }); return; }
    if (b.ativo !== undefined && typeof b.ativo !== "boolean") { res.status(400).json({ error: "«ativo» tem de ser verdadeiro ou falso." }); return; }
    if (b.username !== undefined && (typeof b.username !== "string" || !USERNAME_OFICIAL_RE.test(b.username.trim()))) { res.status(400).json({ error: "O username só pode ter letras, números e _ (3 a 50 caracteres)." }); return; }
    const antes0 = await lerSeguirOficial();
    const novoUsername = b.username !== undefined ? (b.username as string).trim().toLowerCase() : antes0.username;
    const novoAtivo = b.ativo !== undefined ? (b.ativo as boolean) : antes0.ativo;
    // A conta tem de existir, estar ativa e não ser de administração quando o seguir automático fica ligado ou quando se muda a conta.
    if (novoAtivo || b.username !== undefined) {
      const est = await estadoContaOficial(novoUsername);
      if (!est.valida) { res.status(400).json({ error: est.motivo ?? "A conta oficial não é válida.", codigo: "conta_oficial_invalida" }); return; }
    }
    await db.transaction(async (tx) => {
      const ler = async (k: string) => ((await tx.select({ value: platformSettingsTable.value }).from(platformSettingsTable).where(eq(platformSettingsTable.key, k)).for("update").limit(1))[0]?.value as { value?: unknown } | undefined)?.value;
      const aAtivo = (await ler(SEGUIR_OFICIAL.CHAVE_ATIVO)) === true;
      const aNome = await ler(SEGUIR_OFICIAL.CHAVE_USERNAME);
      const anterior = { ativo: aAtivo, username: typeof aNome === "string" && aNome.trim() ? aNome.trim().toLowerCase() : SEGUIR_OFICIAL.USERNAME_POR_DEFEITO };
      for (const [key, value] of [[SEGUIR_OFICIAL.CHAVE_ATIVO, novoAtivo], [SEGUIR_OFICIAL.CHAVE_USERNAME, novoUsername]] as const) {
        await tx.insert(platformSettingsTable).values({ key, value: { value } as any, updatedBy: req.adminId ?? undefined })
          .onConflictDoUpdate({ target: platformSettingsTable.key, set: { value: { value } as any, updatedBy: req.adminId ?? undefined, updatedAt: new Date() } });
      }
      if (anterior.ativo !== novoAtivo || anterior.username !== novoUsername) {
        await tx.insert(auditLogTable).values({ adminId: req.adminId!, action: "conta_oficial_update", targetType: "platform", targetId: 0, details: { anterior, novo: { ativo: novoAtivo, username: novoUsername } }, ipAddress: req.ip ?? null });
      }
    });
    res.json({ ativo: novoAtivo, username: novoUsername, conta: await estadoContaOficial(novoUsername), boasVindasPlataformaAtiva: await boasVindasLigadas() });
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao atualizar a conta oficial");
    res.status(500).json({ error: "Erro interno." });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// AUDIT LOG
// ────────────────────────────────────────────────────────────────────────────

router.get("/admin/audit-log", async (req, res) => {
  const { page = "1", limit = "10", adminId, action } = req.query as Record<string, string>;
  const pg = paginacaoDe(page, limit, 100); if (!pg) return void res.status(400).json({ error: MSG_PAGINACAO_INVALIDA });
  const pageNum = pg.page, limitNum = pg.limit;
  const offset = (pageNum - 1) * limitNum;

  try {
    const conditions = [];
    if (adminId) conditions.push(eq(auditLogTable.adminId, Number(adminId)));
    if (action) conditions.push(eq(auditLogTable.action, action));
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, [{ total }]] = await Promise.all([
      db.select({
        id: auditLogTable.id,
        action: auditLogTable.action,
        targetType: auditLogTable.targetType,
        targetId: auditLogTable.targetId,
        details: auditLogTable.details,
        ipAddress: auditLogTable.ipAddress,
        criadoEm: auditLogTable.criadoEm,
        adminUsername: usersTable.username,
        adminId: auditLogTable.adminId,
      })
        .from(auditLogTable)
        .leftJoin(usersTable, eq(auditLogTable.adminId, usersTable.id))
        .where(where)
        .orderBy(desc(auditLogTable.criadoEm))
        .limit(limitNum)
        .offset(offset),
      db.select({ total: count() }).from(auditLogTable).where(where),
    ]);

    // Os créditos automáticos (webhook) gravam o id do UTILIZADOR creditado em admin_id (a coluna é obrigatória): mostram-se como «sistema (webhook)» e o utilizador vai à parte.
    const AUTOMATICAS = new Set(["kursipay_creditado", "pagamento_creditado"]);
    const data = rows.map(({ adminId: _a, ...r }) => (AUTOMATICAS.has(r.action) ? { ...r, adminUsername: "sistema (webhook)", utilizador: r.adminUsername } : r));
    res.json({
      data,
      total: Number(total),
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(Number(total) / limitNum),
      hasMore: offset + limitNum < Number(total),
    });
  } catch (err) {
    (req as any).log?.error({ err }, "Erro ao ler audit log");
    res.status(500).json({ error: "Erro interno." });
  }
});


export default router;
