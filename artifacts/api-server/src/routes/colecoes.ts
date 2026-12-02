import { Router } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { minhasAssinaturas, meuComprado, resumoColecoes, type FiltroAssinaturas } from "../lib/colecoes";
import { erroSeguro } from "../lib/erroSeguro";

/**
 * Coleções (só LEITURA, só do próprio utilizador: o id vem SEMPRE da sessão, nunca do pedido).
 *  - GET /me/assinaturas?estado=todos|ativas|expiradas&cursor=  → as criadoras a que subscreveu (mais recente primeiro) + contagens por estado
 *  - GET /me/colecoes/resumo                                   → contagem e até 3 avatares (itens disponíveis) de cada lista
 *  - GET /me/comprado?cursor=                                   → os conteúdos (posts PPV) que comprou, do mais recente para o mais antigo
 */
const router = Router();

const limiteColecoes = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: "Demasiados pedidos. Tenta novamente dentro de 1 minuto." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ((req as AuthRequest).userId ? `colecoes:${(req as AuthRequest).userId}` : ipKeyGenerator(req.ip ?? "")),
});

function lerCursor(bruto: unknown): number | null | "invalido" {
  if (bruto === undefined || bruto === "") return null;
  if (typeof bruto !== "string" || !/^[1-9][0-9]{0,9}$/.test(bruto)) return "invalido";
  const n = Number(bruto);
  return n <= 2147483647 ? n : "invalido";
}

router.get("/me/assinaturas", requireAuth, limiteColecoes, async (req: AuthRequest, res): Promise<void> => {
  const estado = req.query.estado === undefined ? "todos" : req.query.estado;
  if (typeof estado !== "string" || !["todos", "ativas", "expiradas"].includes(estado)) { res.status(400).json({ error: "Filtro inválido.", codigo: "estado_invalido" }); return; }
  const cursor = lerCursor(req.query.cursor);
  if (cursor === "invalido") { res.status(400).json({ error: "Cursor inválido.", codigo: "cursor_invalido" }); return; }
  try {
    const r = await minhasAssinaturas(req.userId!, estado as FiltroAssinaturas, cursor);
    res.set("Cache-Control", "no-store");
    res.json(r);
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao listar assinaturas");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/me/comprado", requireAuth, limiteColecoes, async (req: AuthRequest, res): Promise<void> => {
  const cursor = lerCursor(req.query.cursor);
  if (cursor === "invalido") { res.status(400).json({ error: "Cursor inválido.", codigo: "cursor_invalido" }); return; }
  try {
    const r = await meuComprado(req.userId!, cursor);
    res.set("Cache-Control", "no-store");
    res.json(r);
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao listar compras");
    res.status(500).json({ error: "Erro interno." });
  }
});

router.get("/me/colecoes/resumo", requireAuth, limiteColecoes, async (req: AuthRequest, res): Promise<void> => {
  try {
    const r = await resumoColecoes(req.userId!);
    res.set("Cache-Control", "no-store");
    res.json(r);
  } catch (err) {
    (req as any).log?.error(erroSeguro(err), "Erro ao resumir coleções");
    res.status(500).json({ error: "Erro interno." });
  }
});

export default router;
