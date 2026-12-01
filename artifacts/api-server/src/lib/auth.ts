import { registarAtividade } from "./presenca";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import type { Request, Response, NextFunction } from "express";
import { db, revokedTokensTable, usersTable, activeSessionsTable } from "@workspace/db";
import { eq, lt, asc, inArray } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET;
if (!JWT_SECRET) {
  throw new Error("SESSION_SECRET environment variable is required");
}
const SECRET: string = JWT_SECRET;

export const REFRESH_COOKIE = "xclusive_refresh";

export interface JwtPayload {
  userId: number;
  username: string;
  role?: string;
  type?: "access" | "refresh";
  /** Só em tokens de admin: a sessão passou o 2.º passo (TOTP, A4a). Sem esta marca, uma conta com TOTP ativo não tem acesso. */
  mfa?: boolean;
  jti: string;
  iat?: number;
  exp?: number;
}

/** Access token — curta duração (15 min). */
export function signAccessToken(payload: Omit<JwtPayload, "jti" | "type">): string {
  return jwt.sign({ ...payload, type: "access", jti: randomUUID() }, SECRET, { expiresIn: "15m", algorithm: "HS256" });
}

/** Refresh token — longa duração (7 dias), armazenado em httpOnly cookie. */
export function signRefreshToken(userId: number, username: string, role?: string): { token: string; jti: string } {
  const jti = randomUUID();
  const token = jwt.sign({ userId, username, role, type: "refresh", jti }, SECRET, { expiresIn: "7d", algorithm: "HS256" });
  return { token, jti };
}

/** Duração ABSOLUTA do token de admin (sem refresh nem renovação): 15 min. Constante própria para não depender do token de utilizador. */
export const ADMIN_TOKEN_TTL_SEGUNDOS = 15 * 60;

/** Token de admin: igual ao de acesso, mais a marca `adm` (o jti é a chave da linha de admin_sessoes, para a expiração por inatividade). */
export function signAdminToken(payload: Omit<JwtPayload, "jti" | "type" | "iat" | "exp">, iat?: number): { token: string; jti: string } {
  const jti = randomUUID();
  // `iat` explícito só na troca de palavra-passe: o token novo tem de ser posterior ao segundo da alteração (senão a própria regra de «palavra-passe alterada» o recusava).
  const token = jwt.sign({ ...payload, type: "access", jti, adm: true, ...(iat !== undefined ? { iat } : {}) }, SECRET, { expiresIn: ADMIN_TOKEN_TTL_SEGUNDOS, algorithm: "HS256" });
  return { token, jti };
}

/** @deprecated Usar signAccessToken. Mantido para compatibilidade. */
export const signToken = signAccessToken;

/**
 * Um token (acesso ou refresh) emitido no segundo da alteração da palavra-passe ou antes deixa de valer. Sem alteração (NULL), nunca.
 * Compara-se em segundos inteiros (o `iat` do JWT é em segundos); sem `iat` o token é recusado.
 */
export function emitidoAntesDaAlteracao(iat: number | undefined, alteradaEm: Date | null | undefined): boolean {
  if (!alteradaEm) return false;
  if (typeof iat !== "number") return true;
  return iat <= Math.floor(alteradaEm.getTime() / 1000);
}

export function verifyToken(token: string): JwtPayload {
  // Algoritmo fixado: HS384/HS512 (mesmo segredo) e "none" são recusados.
  return jwt.verify(token, SECRET, { algorithms: ["HS256"] }) as JwtPayload;
}

/** Hash bcrypt (custo 12) de uma palavra-passe inventada: usado para igualar o tempo de resposta quando a conta não existe. */
export const DUMMY_HASH = "$2b$12$/ZJ.yK89Rrk.o8mE3hNdj.Xq6JLrZ3xhuGFRfKCcK/qpAtFVqD1CO";

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// ── Gestão de sessões activas ─────────────────────────────────────────────────

const MAX_SESSIONS = parseInt(process.env.MAX_SESSIONS_PER_USER ?? "10", 10);

/**
 * Regista uma nova sessão activa e aplica o limite por utilizador.
 * Se o número de sessões ultrapassar MAX_SESSIONS, as mais antigas são
 * eliminadas (política LRU por data de criação).
 */
export async function createSession(
  userId: number,
  refreshJti: string,
  expiresAt: Date,
  userAgent?: string,
  ip?: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(activeSessionsTable).values({
      userId,
      refreshJti,
      expiresAt,
      userAgent: userAgent ?? null,
      ip: ip?.slice(0, 45) || null,
    });

    if (MAX_SESSIONS > 0) {
      const sessions = await tx
        .select({ id: activeSessionsTable.id })
        .from(activeSessionsTable)
        .where(eq(activeSessionsTable.userId, userId))
        .orderBy(asc(activeSessionsTable.criadaEm));

      if (sessions.length > MAX_SESSIONS) {
        const toEvict = sessions.slice(0, sessions.length - MAX_SESSIONS);
        await tx
          .delete(activeSessionsTable)
          .where(inArray(activeSessionsTable.id, toEvict.map((s) => s.id)));
      }
    }
  });
}

/** Remove a sessão associada a um refresh JTI (logout de um dispositivo). */
export async function deleteSession(refreshJti: string): Promise<void> {
  await db.delete(activeSessionsTable).where(eq(activeSessionsTable.refreshJti, refreshJti));
}

/**
 * Remove todas as sessões do utilizador e devolve os JTIs + expiresAt de cada
 * uma para que o chamador os possa inserir em revoked_tokens.
 */
export async function deleteAllUserSessions(
  userId: number,
): Promise<{ jti: string; expiresAt: Date }[]> {
  const sessions = await db
    .select({ jti: activeSessionsTable.refreshJti, expiresAt: activeSessionsTable.expiresAt })
    .from(activeSessionsTable)
    .where(eq(activeSessionsTable.userId, userId));

  if (sessions.length > 0) {
    await db.delete(activeSessionsTable).where(eq(activeSessionsTable.userId, userId));
  }

  return sessions;
}

/**
 * Revoga um token pelo jti de forma atómica (INSERT … ON CONFLICT DO NOTHING).
 *
 * Retorna:
 *   true  — token revogado agora (primeira vez que este jti é revogado).
 *   false — JTI já estava na tabela; indica replay de um token já consumido.
 *
 * Lança em caso de falha de DB — o chamador deve tratar como falha fechada (fail-closed).
 * Limpa tokens expirados ~1% das vezes como side-effect.
 */
export async function revokeToken(jti: string, userId: number, expiresAt: Date): Promise<boolean> {
  const inserted = await db
    .insert(revokedTokensTable)
    .values({ jti, userId, expiresAt })
    .onConflictDoNothing()
    .returning({ jti: revokedTokensTable.jti });

  // Limpeza periódica de tokens expirados (não afecta o resultado)
  if (Math.random() < 0.01) {
    await db.delete(revokedTokensTable).where(lt(revokedTokensTable.expiresAt, new Date()));
  }

  return inserted.length === 1; // true = revogado agora; false = já existia (possível replay)
}

export interface AuthRequest extends Request {
  userId?: number;
  username?: string;
  tokenJti?: string;
  tokenExp?: number;
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Não autenticado" });
    return;
  }
  const token = authHeader.slice(7);
  let payload: JwtPayload;
  try {
    payload = verifyToken(token);
  } catch {
    res.status(401).json({ error: "Token inválido" });
    return;
  }

  // Rejeitar refresh tokens usados como access tokens
  if (payload.type === "refresh") {
    res.status(401).json({ error: "Token inválido" });
    return;
  }

  try {
    // Verificar revogação e estado da conta em paralelo (1 query cada)
    const [revokedRows, userRows] = await Promise.all([
      db.select({ jti: revokedTokensTable.jti })
        .from(revokedTokensTable)
        .where(eq(revokedTokensTable.jti, payload.jti))
        .limit(1),
      db.select({ ativo: usersTable.ativo, encerradaEm: usersTable.encerradaEm, banidaEm: usersTable.banidaEm, passwordAlteradaEm: usersTable.passwordAlteradaEm })
        .from(usersTable)
        .where(eq(usersTable.id, payload.userId))
        .limit(1),
    ]);

    // Palavra-passe alterada depois de este token ter sido emitido: sessão terminada (cobre os tokens de acesso, que não se enumeram).
    if (userRows[0] && emitidoAntesDaAlteracao(payload.iat, userRows[0].passwordAlteradaEm)) {
      res.status(401).json({ error: "Sessão terminada. Faz login novamente.", codigo: "sessao_terminada" });
      return;
    }
    if (revokedRows[0]) {
      res.status(401).json({ error: "Sessão terminada. Faz login novamente." });
      return;
    }
    if (userRows[0] && !userRows[0].ativo && (userRows[0].encerradaEm || userRows[0].banidaEm)) {
      // Conta encerrada (pelo próprio) ou banida (noutro dispositivo): mensagem própria, distinta da suspensão; sem motivo.
      res.status(401).json({ error: "Conta encerrada.", codigo: "conta_encerrada" });
      return;
    }
    if (!userRows[0] || !userRows[0].ativo) {
      res.status(401).json({ error: "Conta suspensa ou não encontrada." });
      return;
    }
  } catch (err) {
    req.log?.warn({ err }, "DB indisponível durante verificação de auth — a negar pedido (fail-closed)");
    res.status(503).json({ error: "Serviço temporariamente indisponível." });
    return;
  }

  req.userId = payload.userId;
  req.username = payload.username;
  req.tokenJti = payload.jti;
  req.tokenExp = payload.exp;
  // Presença: só em pedidos autenticados BEM-SUCEDIDOS (resposta < 400); a escrita é limitada e nunca atrasa nem falha o pedido.
  const idAtividade = payload.userId;
  res.once("finish", () => { if (res.statusCode < 400) registarAtividade(idAtividade); });
  next();
}

/**
 * Middleware que verifica se o utilizador autenticado tem tipoConta === 'criador'.
 * Deve ser usado DEPOIS de requireAuth (assume req.userId já definido).
 * Retorna 403 para qualquer utilizador que não seja criador.
 */
export async function requireCreator(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const [user] = await db.select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado })
      .from(usersTable)
      .where(eq(usersTable.id, req.userId!))
      .limit(1);

    if (!user || user.tipoConta !== "criador") {
      res.status(403).json({ error: "Acesso reservado a criadores." });
      return;
    }
    
    if (!user.verificado) {
      res.status(403).json({ error: "A tua conta de criador ainda está pendente de aprovação. Aguarda a revisão do administrador." });
      return;
    }
  } catch (err) {
    req.log?.warn({ err }, "DB indisponível durante verificação de requireCreator — a negar pedido (fail-closed)");
    res.status(503).json({ error: "Serviço temporariamente indisponível." });
    return;
  }
  next();
}

export async function optionalAuth(req: AuthRequest, _res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    try {
      const payload = verifyToken(authHeader.slice(7));
      // Ignorar token revogado silenciosamente
      const [revoked] = await db.select({ jti: revokedTokensTable.jti })
        .from(revokedTokensTable)
        .where(eq(revokedTokensTable.jti, payload.jti))
        .limit(1);
      if (!revoked) {
        req.userId = payload.userId;
        req.username = payload.username;
        req.tokenJti = payload.jti;
      }
    } catch {
      // ignore — token inválido ou DB indisponível
    }
  }
  next();
}
