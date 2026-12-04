import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { ipKeyGenerator } from "express-rate-limit";
import type { Request, Response } from "express";
import { db } from "@workspace/db";
import { logger } from "./logger";
import { erroSeguro } from "./erroSeguro";

/**
 * Limites de pedidos do registo, do login e da recuperação de palavra-passe (por IP real e por conta/email).
 *
 * Onde vivem os contadores: na BD, na tabela que JÁ EXISTE `admin_login_controlo` (a do login de admin: nenhuma migração), com `tipo` próprio (≤ 5 letras, nunca «conta» nem «ip»,
 * que são do admin) e `chave` = SHA-256 do email normalizado (nunca o email, e igual para contas que existem e que não existem) ou o IP normalizado (IPv6 ao prefixo /56).
 * Sobrevivem aos reinícios do pm2 e valem para todas as instâncias. Os limites em memória do Express (app.ts) ficam só como teto contra inundações.
 *
 *  • LOGIN: só as tentativas FALHADAS contam (um login certo não gasta quota e apaga as falhas da conta). 8 falhas/15 min por conta e 30 falhas/15 min por IP → bloqueio de 15 min.
 *  • REGISTO: só pedidos válidos que chegam à tentativa de criar a conta (a validação, 400, não gasta quota): 20/hora por IP e 5/hora por email.
 *  • RECUPERAR PALAVRA-PASSE: 30 pedidos/hora por IP (além dos 3/hora por email que já existem na BD). A resposta é a mesma para contas que existem e que não existem.
 * Falha aberta: se a BD não responder, o limite não bloqueia (o resto do pedido falharia na mesma) e fica um aviso no registo (sem dados pessoais).
 */
export const LIMITES_AUTH = {
  loginConta: { tipo: "lgc", limite: 8, janelaMin: 15, bloqueioMin: 15 },
  loginIp: { tipo: "lgi", limite: 30, janelaMin: 15, bloqueioMin: 15 },
  registoIp: { tipo: "rgi", limite: 20, janelaMin: 60 },
  registoEmail: { tipo: "rge", limite: 5, janelaMin: 60 },
  recuperarIp: { tipo: "rci", limite: 30, janelaMin: 60 },
} as const;
const TIPOS = Object.values(LIMITES_AUTH).map((l) => l.tipo);

export const chaveEmailAuth = (emailNormalizado: string): string => createHash("sha256").update(emailNormalizado).digest("hex");
/** IP real do pedido (req.ip respeita «trust proxy»), normalizado: IPv6 ao prefixo /56 (um cliente não escolhe 2^72 endereços para fugir ao limite). */
export const chaveIpAuth = (req: Request): string => {
  try { return ipKeyGenerator(req.ip ?? "desconhecido").slice(0, 64); } catch { return "desconhecido"; }
};

/** «1 minuto», «15 minutos», «2 horas»: tempo de espera para a mensagem. */
export function textoEspera(segundos: number): string {
  const min = Math.max(1, Math.ceil(segundos / 60));
  if (min === 1) return "1 minuto";
  if (min <= 90) return `${min} minutos`;
  const h = Math.ceil(min / 60);
  return h === 1 ? "1 hora" : `${h} horas`;
}
export const mensagemDemasiadasTentativas = (segundos: number): string => `Demasiadas tentativas. Tenta novamente daqui a ${textoEspera(segundos)}.`;

/** 429 em português, com `Retry-After` (segundos) e o tempo em `esperarSegundos`; nunca texto técnico. */
export function responder429(res: Response, segundos: number): void {
  const s = Math.max(1, Math.ceil(segundos));
  res.setHeader("Retry-After", String(s));
  res.status(429).json({ error: mensagemDemasiadasTentativas(s), codigo: "demasiadas_tentativas", esperarSegundos: s });
}

const avisoBd = (err: unknown) => logger.warn({ ...erroSeguro(err) }, "Limites de autenticação: a BD não respondeu (o limite não bloqueou este pedido)");

/** Segundos de bloqueio que faltam (0 = sem bloqueio) para o conjunto de chaves; o maior ganha. */
export async function segundosBloqueadoAuth(pares: { tipo: string; chave: string }[]): Promise<number> {
  try {
    const cond = sql.join(pares.map((p) => sql`(tipo = ${p.tipo} and chave = ${p.chave})`), sql` or `);
    const r = await db.execute(sql`select coalesce(max(ceil(extract(epoch from (bloqueado_ate - now())))), 0)::int as s from admin_login_controlo where bloqueado_ate > now() and (${cond})`);
    return Number((r.rows[0] as { s: number } | undefined)?.s ?? 0);
  } catch (err) { avisoBd(err); return 0; }
}

async function limpezaOportunista(): Promise<void> {
  if (Math.random() > 0.02) return;
  await db.execute(sql`delete from admin_login_controlo where tipo in (${sql.join(TIPOS.map((t) => sql`${t}`), sql`, `)}) and atualizado_em <= now() - interval '3 hours' and (bloqueado_ate is null or bloqueado_ate <= now())`).catch(() => {});
}

/** Regista uma tentativa FALHADA (login). Ao chegar a `limite` na janela, bloqueia `bloqueioMin` minutos. Se já está bloqueado, não conta. */
export async function registarFalhaAuth(cfg: { tipo: string; limite: number; janelaMin: number; bloqueioMin: number }, chave: string): Promise<{ bloqueouAgora: boolean }> {
  try {
    const r = await db.transaction(async (tx) => {
      await tx.execute(sql`insert into admin_login_controlo (tipo, chave) values (${cfg.tipo}, ${chave}) on conflict (tipo, chave) do nothing`);
      const [c] = (await tx.execute(sql`select falhas, (bloqueado_ate is not null and bloqueado_ate > now()) as bloqueado, (janela_inicio <= now() - make_interval(mins => ${cfg.janelaMin})) as expirada
        from admin_login_controlo where tipo = ${cfg.tipo} and chave = ${chave} for update`)).rows as { falhas: number; bloqueado: boolean; expirada: boolean }[];
      if (c.bloqueado) return { bloqueouAgora: false };
      const falhas = c.expirada ? 1 : c.falhas + 1;
      if (falhas >= cfg.limite) {
        await tx.execute(sql`update admin_login_controlo set falhas = 0, janela_inicio = now(), atualizado_em = now(), bloqueado_ate = now() + make_interval(mins => ${cfg.bloqueioMin}) where tipo = ${cfg.tipo} and chave = ${chave}`);
        return { bloqueouAgora: true };
      }
      await tx.execute(sql`update admin_login_controlo set falhas = ${falhas}, atualizado_em = now(), janela_inicio = case when ${c.expirada} then now() else janela_inicio end where tipo = ${cfg.tipo} and chave = ${chave}`);
      return { bloqueouAgora: false };
    });
    void limpezaOportunista();
    return r;
  } catch (err) { avisoBd(err); return { bloqueouAgora: false }; }
}

/** Login certo: zera as falhas da conta (o IP nunca é zerado por um sucesso). Só mexe numa linha que já exista. */
export async function limparFalhasAuth(tipo: string, chave: string): Promise<void> {
  try { await db.execute(sql`update admin_login_controlo set falhas = 0 where tipo = ${tipo} and chave = ${chave} and falhas > 0 and (bloqueado_ate is null or bloqueado_ate <= now())`); } catch (err) { avisoBd(err); }
}

/** Gasta UM pedido da quota (registo, recuperação): permitido enquanto não passar de `limite` na janela; depois bloqueia até ao fim da janela. */
export async function consumirAuth(cfg: { tipo: string; limite: number; janelaMin: number }, chave: string): Promise<{ permitido: boolean; segundos: number }> {
  try {
    const r = await db.transaction(async (tx) => {
      await tx.execute(sql`insert into admin_login_controlo (tipo, chave) values (${cfg.tipo}, ${chave}) on conflict (tipo, chave) do nothing`);
      const [c] = (await tx.execute(sql`select falhas, greatest(0, ceil(extract(epoch from (bloqueado_ate - now()))))::int as resta, (bloqueado_ate is not null and bloqueado_ate > now()) as bloqueado,
          (janela_inicio <= now() - make_interval(mins => ${cfg.janelaMin})) as expirada, greatest(1, ceil(extract(epoch from (janela_inicio + make_interval(mins => ${cfg.janelaMin}) - now()))))::int as fim_janela
        from admin_login_controlo where tipo = ${cfg.tipo} and chave = ${chave} for update`)).rows as { falhas: number; resta: number; bloqueado: boolean; expirada: boolean; fim_janela: number }[];
      if (c.bloqueado) return { permitido: false, segundos: c.resta };
      const n = c.expirada ? 1 : c.falhas + 1;
      if (n > cfg.limite) {
        const resta = c.expirada ? cfg.janelaMin * 60 : c.fim_janela;
        await tx.execute(sql`update admin_login_controlo set falhas = ${n}, atualizado_em = now(), bloqueado_ate = now() + make_interval(secs => ${resta}) where tipo = ${cfg.tipo} and chave = ${chave}`);
        return { permitido: false, segundos: resta };
      }
      await tx.execute(sql`update admin_login_controlo set falhas = ${n}, atualizado_em = now(), bloqueado_ate = null, janela_inicio = case when ${c.expirada} then now() else janela_inicio end where tipo = ${cfg.tipo} and chave = ${chave}`);
      return { permitido: true, segundos: 0 };
    });
    void limpezaOportunista();
    return r;
  } catch (err) { avisoBd(err); return { permitido: true, segundos: 0 }; }
}

let avisouIpLocal = false;
/** Em produção, todos os pedidos com o mesmo IP local (127.0.0.1) e sem X-Forwarded-For indicam que o Nginx NÃO envia o IP real: os limites por IP seriam partilhados por todos. Avisa uma vez. */
export function avisarSeSemIpReal(req: Request): void {
  if (avisouIpLocal || process.env.NODE_ENV !== "production") return;
  const ip = req.ip ?? "";
  if (/^(127\.|::1$|::ffff:127\.)/.test(ip) && !req.headers["x-forwarded-for"]) {
    avisouIpLocal = true;
    logger.warn({ codigo: "ip_cliente_local" }, "Limites de autenticação: o IP do pedido é local e não há X-Forwarded-For: o Nginx tem de enviar `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, senão todos partilham o mesmo limite por IP");
  }
}
