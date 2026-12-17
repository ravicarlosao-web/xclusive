import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger";

const router: IRouter = Router();

/** Tempo-limite da consulta à base de dados do /healthz (um verificador externo não pode ficar à espera). */
export const HEALTHZ_TIMEOUT_MS = 2_000;

/**
 * GET /api/healthz — para o verificador externo de disponibilidade (uptime check).
 *  • Sem autenticação e sem limite de pedidos (fica antes de todos os limitadores por rota; o limitador global só conta pedidos com sessão).
 *  • Faz um `select 1` com tempo-limite de 2 s: 200 se a base de dados responde; 503 se não responde, falha ou demora demais.
 *  • A resposta nunca traz detalhes (nem o erro, nem a base de dados, nem tempos). O motivo só vai para o registo, como código.
 */
router.get("/healthz", async (_req, res) => {
  let temporizador: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pool.query("select 1"),
      new Promise<never>((_, rejeitar) => { temporizador = setTimeout(() => rejeitar(new Error("healthz_timeout")), HEALTHZ_TIMEOUT_MS); }),
    ]);
    res.json(HealthCheckResponse.parse({ status: "ok" }));
  } catch (err) {
    logger.error({ codigo: "healthz_bd_indisponivel", motivo: (err as Error)?.message === "healthz_timeout" ? "timeout" : "erro" }, "healthz: a base de dados não respondeu");
    res.status(503).json({ status: "indisponivel" });
  } finally {
    if (temporizador) clearTimeout(temporizador);
  }
});

export default router;
