/**
 * Ala «Pagamentos» do painel de administração (PR 4 de 5): /api/admin/pagamentos/*.
 *   GET   /admin/pagamentos                         estado dos fornecedores («pronto» com os motivos), definições, últimas trocas e contagens (admin e superadmin)
 *   POST  /admin/pagamentos/:fornecedor/testar      teste de ligação SÓ de leitura (superadmin)
 *   PUT   /admin/pagamentos/recargas                {ativo: boolean} liga/desliga o carregamento de saldo (superadmin; platform_settings.recargas_ativas)
 *   PATCH /admin/pagamentos/fornecedor-ativo        {fornecedor, confirmo, confirmoAbrirATodos?} (superadmin)
 *   PATCH /admin/pagamentos/:fornecedor/minimo      {valor} (superadmin)
 *   PATCH /admin/pagamentos/sellorapay/lista-teste  {ids?, usernames?, confirmoAbrirATodos?} (superadmin)
 *   GET   /admin/pagamentos/a-rever, /a-rever/:id   carregamentos em revisão manual (leitura; o detalhe compara com o fornecedor) (admin e superadmin)
 *   POST  /admin/pagamentos/a-rever/:id/creditar|rejeitar   {justificacao} (superadmin; só itens da Sellorapay)
 * Nunca devolve chaves, segredos nem corpos de fornecedor. Toda a alteração tem a auditoria na mesma transação (lib/adminPagamentos.ts).
 */
import { Router, type Response } from "express";
import { requireAdmin, type AdminRequest } from "../middlewares/requireAdmin.js";
import { paginacaoDe, MSG_PAGINACAO_INVALIDA } from "../lib/params.js";
import { erroSeguro } from "../lib/erroSeguro.js";
import {
  ErroPagamentos, ehFornecedor, visaoGeral, alterarRecargas, executarTesteSellorapay, registarTeste, trocarFornecedor, alterarMinimo, alterarListaTeste, listarARever, detalheARever, creditarRevisao, rejeitarRevisao, estadoDe,
} from "../lib/adminPagamentos.js";

const router = Router();
const MSG_SO_SUPERADMIN = "Apenas o superadmin pode alterar os pagamentos.";

// Limites por administrador (em memória): alterações 30 por 10 min; testes de ligação 10 por 10 min.
const janelas = new Map<string, { n: number; fim: number }>();
function limite(chave: string, max: number, ms = 600_000): boolean {
  const agora = Date.now(), j = janelas.get(chave);
  if (!j || j.fim < agora) { janelas.set(chave, { n: 1, fim: agora + ms }); return true; }
  j.n++; return j.n <= max;
}
/** 30 alterações por administrador e por 10 minutos (PAGAMENTOS_ADMIN_MAX_ALTERACOES só serve para os testes: 5 a 1000; fora disto ignora-se). */
const MAX_ALTERACOES = (() => { const n = Number(process.env["PAGAMENTOS_ADMIN_MAX_ALTERACOES"]); return Number.isInteger(n) && n >= 5 && n <= 1000 ? n : 30; })();
const idDe = (v: unknown): number | null => { const n = Number(v); return typeof v === "string" && /^\d{1,9}$/.test(v) && Number.isSafeInteger(n) && n > 0 ? n : null; };

/** Alterações: superadmin, com limite de pedidos. Devolve false (e responde) se não pode seguir. */
function exigirSuperadmin(req: AdminRequest, res: Response, tipo: "alterar" | "testar" = "alterar"): boolean {
  if (req.adminRole !== "superadmin") { res.status(403).json({ error: MSG_SO_SUPERADMIN, codigo: "so_superadmin" }); return false; }
  if (!limite(`${tipo}:${req.adminId}`, tipo === "testar" ? 10 : MAX_ALTERACOES)) { res.status(429).json({ error: "Demasiados pedidos. Tenta de novo dentro de alguns minutos.", codigo: "muitos_pedidos" }); return false; }
  return true;
}
function falhou(req: AdminRequest, res: Response, err: unknown, msg: string): void {
  if (err instanceof ErroPagamentos) { res.status(err.http).json({ error: err.message, codigo: err.codigo, ...err.extra }); return; }
  (req as unknown as { log?: { error: (...a: unknown[]) => void } }).log?.error(erroSeguro(err), msg);
  res.status(500).json({ error: "Erro interno." });
}
const semCache = (res: Response): void => { res.setHeader("Cache-Control", "no-store"); };
const corpo = (req: AdminRequest): Record<string, unknown> => (req.body !== null && typeof req.body === "object" && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});

router.get("/admin/pagamentos", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  try { semCache(res); res.json({ ...(await visaoGeral()), souSuperadmin: req.adminRole === "superadmin" }); }
  catch (err) { falhou(req, res, err, "Pagamentos: erro ao ler a visão geral"); }
});

router.get("/admin/pagamentos/a-rever", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const pg = paginacaoDe(req.query["page"], req.query["limit"], 50, 20);
  if (!pg) { res.status(400).json({ error: MSG_PAGINACAO_INVALIDA }); return; }
  try { semCache(res); res.json(await listarARever(pg.page, pg.limit)); }
  catch (err) { falhou(req, res, err, "Pagamentos: erro ao listar os carregamentos a rever"); }
});

router.get("/admin/pagamentos/a-rever/:id", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  const id = idDe(req.params["id"]);
  if (id === null) { res.status(400).json({ error: "ID inválido." }); return; }
  if (!limite(`detalhe:${req.adminId}`, 60, 60_000)) { res.status(429).json({ error: "Demasiados pedidos. Tenta de novo dentro de um minuto.", codigo: "muitos_pedidos" }); return; }
  try {
    semCache(res);
    const d = await detalheARever(id);
    if (!d) { res.status(404).json({ error: "Carregamento não encontrado." }); return; }
    res.json({ ...d, souSuperadmin: req.adminRole === "superadmin" });
  } catch (err) { falhou(req, res, err, "Pagamentos: erro ao ler o detalhe"); }
});

router.post("/admin/pagamentos/a-rever/:id/creditar", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (!exigirSuperadmin(req, res)) return;
  const id = idDe(req.params["id"]);
  if (id === null) { res.status(400).json({ error: "ID inválido." }); return; }
  try { semCache(res); res.json(await creditarRevisao(req.adminId!, req.ip ?? null, id, corpo(req)["justificacao"])); }
  catch (err) { falhou(req, res, err, "Pagamentos: erro ao creditar"); }
});

router.post("/admin/pagamentos/a-rever/:id/rejeitar", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (!exigirSuperadmin(req, res)) return;
  const id = idDe(req.params["id"]);
  if (id === null) { res.status(400).json({ error: "ID inválido." }); return; }
  try { semCache(res); res.json(await rejeitarRevisao(req.adminId!, req.ip ?? null, id, corpo(req)["justificacao"])); }
  catch (err) { falhou(req, res, err, "Pagamentos: erro ao rejeitar"); }
});

// Interruptor do carregamento de saldo: {ativo: boolean} (superadmin, com o mesmo limite de alterações). Só o corpo exato; nunca devolve nada além do estado.
router.put("/admin/pagamentos/recargas", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (!exigirSuperadmin(req, res)) return;
  const b = corpo(req);
  if (Object.keys(b).length !== 1 || typeof b["ativo"] !== "boolean") { res.status(400).json({ error: "Indica apenas «ativo»: verdadeiro ou falso.", codigo: "valor_invalido" }); return; }
  try { semCache(res); const r = await alterarRecargas(req.adminId!, req.ip ?? null, b["ativo"]); res.json({ recargasAtivas: r.depois, antes: r.antes, alterado: r.alterado }); }
  catch (err) { falhou(req, res, err, "Pagamentos: erro ao alterar o carregamento de saldo"); }
});

router.patch("/admin/pagamentos/fornecedor-ativo", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (!exigirSuperadmin(req, res)) return;
  const b = corpo(req);
  if (!ehFornecedor(b["fornecedor"])) { res.status(400).json({ error: "Fornecedor inválido.", codigo: "fornecedor_invalido" }); return; }
  if (b["confirmo"] !== true) { res.status(400).json({ error: "Confirma de forma explícita que queres trocar o fornecedor.", codigo: "confirmacao_necessaria" }); return; }
  try {
    semCache(res);
    const r = await trocarFornecedor(req.adminId!, req.ip ?? null, b["fornecedor"], { abrirATodos: b["confirmoAbrirATodos"] === true });
    res.json({ ...r, fornecedorAtivo: r.depois });
  } catch (err) { falhou(req, res, err, "Pagamentos: erro ao trocar o fornecedor"); }
});

router.patch("/admin/pagamentos/sellorapay/lista-teste", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (!exigirSuperadmin(req, res)) return;
  const b = corpo(req);
  try { semCache(res); res.json(await alterarListaTeste(req.adminId!, req.ip ?? null, { ids: b["ids"], usernames: b["usernames"] }, b["confirmoAbrirATodos"] === true)); }
  catch (err) { falhou(req, res, err, "Pagamentos: erro ao alterar a lista de teste"); }
});

router.patch("/admin/pagamentos/:fornecedor/minimo", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (!exigirSuperadmin(req, res)) return;
  const f = req.params["fornecedor"];
  if (!ehFornecedor(f)) { res.status(400).json({ error: "Fornecedor inválido.", codigo: "fornecedor_invalido" }); return; }
  if (f !== "sellorapay") { res.status(400).json({ error: "O mínimo da kursiPay é o do carregamento manual e não se altera aqui.", codigo: "minimo_nao_editavel" }); return; }
  try { semCache(res); res.json(await alterarMinimo(req.adminId!, req.ip ?? null, corpo(req)["valor"])); }
  catch (err) { falhou(req, res, err, "Pagamentos: erro ao alterar o mínimo"); }
});

router.post("/admin/pagamentos/:fornecedor/testar", requireAdmin, async (req: AdminRequest, res): Promise<void> => {
  if (!exigirSuperadmin(req, res, "testar")) return;
  const f = req.params["fornecedor"];
  if (!ehFornecedor(f)) { res.status(400).json({ error: "Fornecedor inválido.", codigo: "fornecedor_invalido" }); return; }
  if (f !== "sellorapay") { res.status(400).json({ error: "Não há um teste de ligação só de leitura para a kursiPay: confirma-se pelo primeiro pagamento real de valor baixo (docs/deploy/kursipay.md).", codigo: "teste_indisponivel" }); return; }
  try {
    semCache(res);
    const r = await executarTesteSellorapay();
    await registarTeste(f, r, req.adminId!, req.ip ?? null);
    const estado = await estadoDe(f);
    res.json({ ...r, pronto: estado.pronto });
  } catch (err) { falhou(req, res, err, "Pagamentos: erro ao testar a ligação"); }
});

export default router;
