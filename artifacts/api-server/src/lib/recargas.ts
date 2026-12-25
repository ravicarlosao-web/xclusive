import type { NextFunction, Request, Response } from "express";
import { db, platformSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

/**
 * Interruptor GLOBAL das recargas de saldo (platform_settings.recargas_ativas = {"value": true|false}).
 * Ao contrário dos outros interruptores, aqui a omissão é LIGADO: sem a linha, ou com qualquer valor que não seja `false`, as recargas funcionam como sempre.
 * Só `{"value": false}` as desliga (manutenção do gateway). Lê-se a cada pedido: ligar/desligar tem efeito imediato.
 * Só barra a criação de uma NOVA recarga (antes de falar com qualquer gateway). Webhooks, recargas já criadas, compras, subscrições, gorjetas,
 * mensagens prioritárias e levantamentos não passam por aqui.
 */
export const CHAVE_RECARGAS = "recargas_ativas";
export const MSG_RECARGAS_INDISPONIVEIS = "O carregamento de saldo está em manutenção. Voltamos em breve. O teu saldo atual continua a funcionar.";
export const CODIGO_RECARGAS_INDISPONIVEIS = "recargas_indisponiveis";

/** O valor guardado desliga as recargas? Só `{"value": false}`. */
export function valorDesligaRecargas(v: unknown): boolean {
  return v !== null && typeof v === "object" && !Array.isArray(v) && (v as { value?: unknown }).value === false;
}

export async function recargasAtivas(): Promise<boolean> {
  const [r] = await db.select({ value: platformSettingsTable.value }).from(platformSettingsTable).where(eq(platformSettingsTable.key, CHAVE_RECARGAS)).limit(1);
  return !valorDesligaRecargas(r?.value);
}

/** Middleware das rotas que CRIAM uma recarga: com o interruptor desligado responde 503 `recargas_indisponiveis` sem chegar ao gateway. */
export async function exigirRecargasAtivas(req: Request, res: Response, next: NextFunction): Promise<void> {
  let ativas = true;
  try { ativas = await recargasAtivas(); } catch { ativas = true; }   // se a leitura falhar comporta-se como hoje (a rota seguinte já trata os erros da base)
  if (!ativas) { res.status(503).json({ error: MSG_RECARGAS_INDISPONIVEIS, codigo: CODIGO_RECARGAS_INDISPONIVEIS }); return; }
  next();
}
