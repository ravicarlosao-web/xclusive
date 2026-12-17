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
 * Onde vivem os contadores: na BD, na tabela `admin_login_controlo` (a do login de admin), com `tipo` próprio (≤ 5 letras, nunca «conta» nem «ip», que são do admin; o CHECK da tabela
 * tem de os listar: migração alargar_admin_login_controlo_tipos.sql) e `chave` = SHA-256 do email normalizado (nunca o email, e igual para contas que existem e que não existem) ou o IP normalizado (IPv6 ao prefixo /56).
 * Sobrevivem aos reinícios do pm2 e valem para todas as instâncias. Os limites em memória do Express (app.ts) ficam só como teto contra inundações.
 *
 *  • LOGIN: só as tentativas FALHADAS contam (um login certo não gasta quota e apaga as falhas da conta). 8 falhas/15 min por conta (o que protege de verdade) e 150 falhas/15 min por IP (generoso: as redes móveis angolanas partilham o mesmo IP, CGNAT) → bloqueio de 15 min.
 *  • REGISTO: só pedidos válidos que chegam à tentativa de criar a conta (a validação, 400, não gasta quota): 100/hora por IP (CGNAT) e 5/hora por email (o que protege de verdade).
 *  • RECUPERAR PALAVRA-PASSE: 60 pedidos/hora por IP (CGNAT; além dos 3/hora por email que já existem na BD). A resposta é a mesma para contas que existem e que não existem.
 * SEM FALHA SILENCIOSA: se a BD recusar ou não responder, regista-se um ERRO (nome e código do erro, nunca dados pessoais) e o pedido é limitado por um contador EM MEMÓRIA com os mesmos valores
 * (por processo, perdido no reinício: pior que a BD, mas nunca «sem limite»). No arranque, `verificarLimitesAuthArranque()` testa uma escrita por tipo (transação revertida) e grita se falhar.
 */
export const LIMITES_AUTH = {
  loginConta: { tipo: "lgc", limite: 8, janelaMin: 15, bloqueioMin: 15 },
  loginIp: { tipo: "lgi", limite: 150, janelaMin: 15, bloqueioMin: 15 },
  registoIp: { tipo: "rgi", limite: 100, janelaMin: 60 },
  registoEmail: { tipo: "rge", limite: 5, janelaMin: 60 },
  recuperarIp: { tipo: "rci", limite: 60, janelaMin: 60 },
} as const;
export const TIPOS_LIMITES_AUTH: readonly string[] = Object.values(LIMITES_AUTH).map((l) => l.tipo);
const TIPOS = TIPOS_LIMITES_AUTH;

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

// ── Ramo de falha da BD ────────────────────────────────────────────────────────────────────────
// ERRO no registo (no máximo 1 por operação e por 10 s, com a contagem dos suprimidos, para uma BD em baixo não inundar os logs). Só nome e código do erro.
const ultimoErro = new Map<string, { em: number; suprimidos: number }>();
const erroBd = (operacao: string, err: unknown) => {
  const agora = Date.now(), u = ultimoErro.get(operacao) ?? { em: 0, suprimidos: 0 };
  if (agora - u.em < 10_000) { u.suprimidos++; ultimoErro.set(operacao, u); return; }
  logger.error({ ...erroSeguro(err), operacao, suprimidos: u.suprimidos, codigoLimites: "limites_auth_bd" },
    "Limites de autenticação: a escrita ou leitura dos contadores na BD FALHOU; a usar o limitador em memória (corrigir a BD: ver o código do erro)");
  ultimoErro.set(operacao, { em: agora, suprimidos: 0 });
};

/** Contadores em memória (mesma lógica da BD: janela, limite, bloqueio). Só são usados quando a BD falha. Mapa limitado: as entradas expiradas são varridas e há um teto de tamanho. */
type EntradaMem = { falhas: number; janelaInicio: number; bloqueadoAte: number };
const memoria = new Map<string, EntradaMem>();
const MEM_MAX = 50_000;
const varrerMemoria = (agora: number) => {
  if (memoria.size < 1000 && Math.random() > 0.02) return;
  for (const [k, e] of memoria) if (e.bloqueadoAte <= agora && agora - e.janelaInicio > 3 * 3600_000) memoria.delete(k);
  while (memoria.size > MEM_MAX) { const k = memoria.keys().next().value; if (k === undefined) break; memoria.delete(k); }
};
const entradaMem = (tipo: string, chave: string, agora: number): EntradaMem => {
  const k = `${tipo}:${chave}`; let e = memoria.get(k);
  if (!e) { e = { falhas: 0, janelaInicio: agora, bloqueadoAte: 0 }; memoria.set(k, e); }
  return e;
};
/** Só para os testes: esvazia o limitador em memória. */
export const _limparMemoriaAuth = (): void => { memoria.clear(); ultimoErro.clear(); };
const segMem = (ate: number, agora: number) => Math.max(0, Math.ceil((ate - agora) / 1000));
const bloqueadoMem = (pares: { tipo: string; chave: string }[]): number => {
  const agora = Date.now(); let max = 0;
  for (const p of pares) { const e = memoria.get(`${p.tipo}:${p.chave}`); if (e && e.bloqueadoAte > agora) max = Math.max(max, segMem(e.bloqueadoAte, agora)); }
  return max;
};
const falhaMem = (cfg: { tipo: string; limite: number; janelaMin: number; bloqueioMin: number }, chave: string): { bloqueouAgora: boolean } => {
  const agora = Date.now(); varrerMemoria(agora); const e = entradaMem(cfg.tipo, chave, agora);
  if (e.bloqueadoAte > agora) return { bloqueouAgora: false };
  const expirada = e.janelaInicio <= agora - cfg.janelaMin * 60_000;
  const falhas = expirada ? 1 : e.falhas + 1;
  if (falhas >= cfg.limite) { e.falhas = 0; e.janelaInicio = agora; e.bloqueadoAte = agora + cfg.bloqueioMin * 60_000; return { bloqueouAgora: true }; }
  if (expirada) e.janelaInicio = agora;
  e.falhas = falhas; return { bloqueouAgora: false };
};
const consumirMem = (cfg: { tipo: string; limite: number; janelaMin: number }, chave: string): { permitido: boolean; segundos: number } => {
  const agora = Date.now(); varrerMemoria(agora); const e = entradaMem(cfg.tipo, chave, agora);
  if (e.bloqueadoAte > agora) return { permitido: false, segundos: segMem(e.bloqueadoAte, agora) };
  const expirada = e.janelaInicio <= agora - cfg.janelaMin * 60_000;
  const n = expirada ? 1 : e.falhas + 1;
  if (expirada) e.janelaInicio = agora;
  if (n > cfg.limite) { e.falhas = n; e.bloqueadoAte = e.janelaInicio + cfg.janelaMin * 60_000; return { permitido: false, segundos: Math.max(1, segMem(e.bloqueadoAte, agora)) }; }
  e.falhas = n; e.bloqueadoAte = 0; return { permitido: true, segundos: 0 };
};

/** Segundos de bloqueio que faltam (0 = sem bloqueio) para o conjunto de chaves; o maior ganha. */
export async function segundosBloqueadoAuth(pares: { tipo: string; chave: string }[]): Promise<number> {
  try {
    const cond = sql.join(pares.map((p) => sql`(tipo = ${p.tipo} and chave = ${p.chave})`), sql` or `);
    const r = await db.execute(sql`select coalesce(max(ceil(extract(epoch from (bloqueado_ate - now())))), 0)::int as s from admin_login_controlo where bloqueado_ate > now() and (${cond})`);
    // Também o limitador em memória: se a ESCRITA falhou (leitura a funcionar), o bloqueio só existe lá. Vazio com a BD saudável.
    return Math.max(Number((r.rows[0] as { s: number } | undefined)?.s ?? 0), bloqueadoMem(pares));
  } catch (err) { erroBd("bloqueado", err); return bloqueadoMem(pares); }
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
  } catch (err) { erroBd("falha", err); return falhaMem(cfg, chave); }
}

/** Login certo: zera as falhas da conta (o IP nunca é zerado por um sucesso). Só mexe numa linha que já exista. */
export async function limparFalhasAuth(tipo: string, chave: string): Promise<void> {
  try { await db.execute(sql`update admin_login_controlo set falhas = 0 where tipo = ${tipo} and chave = ${chave} and falhas > 0 and (bloqueado_ate is null or bloqueado_ate <= now())`); } catch (err) { erroBd("limpar", err); const e = memoria.get(`${tipo}:${chave}`); if (e && e.bloqueadoAte <= Date.now()) e.falhas = 0; }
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
  } catch (err) { erroBd("consumir", err); return consumirMem(cfg, chave); }
}

class RevertArranque extends Error { constructor() { super("reverter"); this.name = "RevertArranque"; } }
/**
 * Teste de arranque: para CADA tipo de contador, insere e apaga uma linha de ensaio numa transação que é SEMPRE revertida (nunca deixa dados). Se algum falhar (CHECK antigo, tabela em falta, BD em baixo),
 * regista de forma bem visível «LIMITES DE AUTENTICAÇÃO COM FALHA» (só nome/código do erro) e devolve os tipos com falha; NUNCA lança nem impede o arranque. O limitador em memória cobre entretanto.
 */
export async function verificarLimitesAuthArranque(): Promise<{ ok: boolean; falharam: string[] }> {
  const falharam: string[] = []; let ultimo: unknown;
  for (const tipo of TIPOS) {
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`insert into admin_login_controlo (tipo, chave) values (${tipo}, '__arranque__')`);
        await tx.execute(sql`delete from admin_login_controlo where tipo = ${tipo} and chave = '__arranque__'`);
        throw new RevertArranque();
      });
    } catch (err) { if (err instanceof RevertArranque) continue; falharam.push(tipo); ultimo = err; }
  }
  if (falharam.length > 0) {
    const msg = `LIMITES DE AUTENTICAÇÃO COM FALHA: não foi possível gravar os contadores dos tipos [${falharam.join(", ")}] na tabela admin_login_controlo. Os limites de login, registo e recuperação estão a funcionar SÓ EM MEMÓRIA (perdem-se a cada reinício). Verificar a migração alargar_admin_login_controlo_tipos.sql.`;
    logger.error({ ...erroSeguro(ultimo), tipos: falharam, codigoLimites: "limites_auth_arranque" }, msg);
    try { process.stderr.write(`\n${"!".repeat(100)}\n!!  ${msg}\n${"!".repeat(100)}\n\n`); } catch { /* sem stderr */ }
  } else logger.info({ tipos: TIPOS.length }, "Limites de autenticação: teste de escrita no arranque OK");
  return { ok: falharam.length === 0, falharam };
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
