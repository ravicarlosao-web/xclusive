/**
 * Carregamento de saldo pela Sellorapay (Multicaixa Express e Referência): definições, elegibilidade, limites de abuso (na BASE DE DADOS) e CRIAÇÃO do pagamento (pedido interno + chamada à API).
 * Definições (platform_settings, value = {"value": …}):
 *   pagamentos_fornecedor_ativo     'kursipay' (omissão) | 'sellorapay'  (lib/pagamentos/fornecedorAtivo.ts)
 *   sellorapay_utilizadores_teste   lista de ids de utilizador: lista VAZIA ou ausente = todos; preenchida = SÓ estes veem e usam a Sellorapay (ligar a Sellorapay com a lista vazia abre-a a todos!)
 *   topup_valor_min_sellorapay      mínimo por carregamento em Kz (piso 2000: um valor menor ou inválido vale 2000)
 *   sellorapay_valor_max            máximo por carregamento em Kz (por defeito 100 000; até 1 000 000)
 * Idempotência: a Idempotency-Key é «xclusive-<referência XCL-…>», FIXA por carregamento (nunca um valor novo por tentativa).
 * Falhas de rede, timeout, 5xx ou resposta ilegível NUNCA marcam o carregamento como falhado: ficam «em verificação» (pagamento a_criar) e o varredor liga-o ao pagamento do fornecedor pela referência.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, usersTable, topupRequestsTable, pagamentosExternosTable, platformSettingsTable } from "@workspace/db";
import { randomInt } from "node:crypto";
import { JANELA_REPETIDO_MS, MAX_PENDENTES } from "./carregamento";
import { normalizarTelefoneAO } from "./kursipay";
import { SellorapayErro, criarPagamentoSellorapay, obterMetodosSellorapay, type ConfigSellorapay, type MetodoSellorapay, type MetodosSellorapay, type PagamentoSellorapay } from "./sellorapay";
import { FORNECEDOR_ATIVO_KEY, SELLORAPAY_UTILIZADORES_TESTE_KEY, interpretarFornecedorAtivo } from "./pagamentos/fornecedorAtivo";
import { MINIMO_SELLORAPAY_KZ, estadoSellorapay, normalizarSellorapay } from "./pagamentos/sellorapayAdaptador";
import { aplicarConfirmado, confirmarEAplicar } from "./pagamentos/confirmar";
import { provedorSellorapay } from "./pagamentos/sellorapayAdaptador";
import { logger } from "./logger";
import { erroSeguro } from "./erroSeguro";
import { notificarAdmins } from "./takedown";

export const VALOR_MIN_SELLORAPAY_KEY = "topup_valor_min_sellorapay";
export const VALOR_MAX_SELLORAPAY_KEY = "sellorapay_valor_max";
export const VALOR_MAX_PADRAO_KZ = 100_000;
/** Limites de abuso (contam-se na BD, por isso sobrevivem a reinícios): carregamentos por hora, intervalo entre pedidos e prazo em que um pedido «em verificação» bloqueia novos pedidos. */
export const MAX_POR_HORA = 5;
export const INTERVALO_MIN_S = 60;
export const GLOBAL_MAX_POR_MINUTO = 50;
const CHAVE_LIMITE_429 = "limite_429";

/** Tempos em segundos; só se alteram por variável de ambiente para os testes (valores fora do intervalo são ignorados). */
const tempoS = (nome: string, padrao: number, min: number, max: number): number => { const n = Number(process.env[nome]); return Number.isFinite(n) && n >= min && n <= max ? n : padrao; };
export const prazoVerificacaoS = (): number => tempoS("PAGAMENTOS_T_EXPIRAR_S", 600, 1, 86_400);

export interface SettingsSellorapay { fornecedorAtivo: "kursipay" | "sellorapay"; testeIds: number[]; minKz: number; maxKz: number }
let cacheSettings: { em: number; v: SettingsSellorapay } | null = null;
const cacheMs = (): number => { const n = Number(process.env.PAGAMENTOS_CACHE_MS); return Number.isFinite(n) && n >= 0 && n <= 60_000 ? n : 5000; };
export function repoCacheSellorapay(): void { cacheSettings = null; metodosCache = null; }

export async function lerSettingsSellorapay(q: Pick<typeof db, "select"> = db): Promise<SettingsSellorapay> {
  if (cacheSettings && Date.now() - cacheSettings.em < cacheMs()) return cacheSettings.v;
  const rows = await q.select({ key: platformSettingsTable.key, value: platformSettingsTable.value }).from(platformSettingsTable)
    .where(inArray(platformSettingsTable.key, [FORNECEDOR_ATIVO_KEY, SELLORAPAY_UTILIZADORES_TESTE_KEY, VALOR_MIN_SELLORAPAY_KEY, VALOR_MAX_SELLORAPAY_KEY]));
  const bruto = (k: string): unknown => rows.find((r) => r.key === k)?.value;
  const v = (k: string): unknown => (bruto(k) as { value?: unknown } | null)?.value;
  const ids = v(SELLORAPAY_UTILIZADORES_TESTE_KEY), min = v(VALOR_MIN_SELLORAPAY_KEY), max = v(VALOR_MAX_SELLORAPAY_KEY);
  const maxKz = typeof max === "number" && Number.isInteger(max) && max >= MINIMO_SELLORAPAY_KZ && max <= 1_000_000 ? max : VALOR_MAX_PADRAO_KZ;
  const minKz = typeof min === "number" && Number.isInteger(min) && min >= MINIMO_SELLORAPAY_KZ && min <= maxKz ? min : MINIMO_SELLORAPAY_KZ;   // o piso é do fornecedor: nunca desce de 2000
  const r: SettingsSellorapay = { fornecedorAtivo: interpretarFornecedorAtivo(bruto(FORNECEDOR_ATIVO_KEY)), testeIds: Array.isArray(ids) ? ids.filter((x): x is number => Number.isInteger(x) && x > 0) : [], minKz, maxKz };
  cacheSettings = { em: Date.now(), v: r };
  return r;
}
/** Esta conta pode ver e usar a Sellorapay? (é o fornecedor ativo E — lista de teste vazia OU a conta está nela) */
export const elegivelSellorapay = (s: SettingsSellorapay, cfg: ConfigSellorapay | null, userId: number): boolean =>
  !!cfg && s.fornecedorAtivo === "sellorapay" && (s.testeIds.length === 0 || s.testeIds.includes(userId));

// ── Métodos disponíveis (GET /methods, cache curto: nunca um pedido por visita ao ecrã) ──
let metodosCache: { em: number; v: MetodosSellorapay | null } | null = null;
export async function metodosDisponiveis(cfg: ConfigSellorapay): Promise<MetodosSellorapay | null> {
  if (metodosCache && Date.now() - metodosCache.em < (metodosCache.v ? cacheMs() * 6 : cacheMs() * 3)) return metodosCache.v;   // cache curto (30 s; 15 s se falhou): nunca um GET /methods por visita
  let v: MetodosSellorapay | null = null;
  try { v = await obterMetodosSellorapay(cfg); } catch (e) { logger.warn({ codigo: "sellorapay_metodos_falhou", ...(e instanceof SellorapayErro ? { tipo: e.tipo, http: e.http } : {}) }, "Sellorapay: não foi possível ler os métodos"); }
  metodosCache = { em: Date.now(), v };
  return v;
}

// ── Teto global de criações (em memória: protege o limite do fornecedor, 60 pagamentos criados por minuto) ──
const criacoes: number[] = [];
function tetoGlobal(agora = Date.now()): number | null {
  while (criacoes.length && agora - criacoes[0]! >= 60_000) criacoes.shift();
  if (criacoes.length >= GLOBAL_MAX_POR_MINUTO) return Math.max(1, Math.ceil((criacoes[0]! + 60_000 - agora) / 1000));
  criacoes.push(agora); return null;
}
export function reporTetoGlobalSellorapay(): void { criacoes.length = 0; }

const ALFABETO_REF = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const gerarReferenciaInterna = (): string => `XCL-${Array.from({ length: 8 }, () => ALFABETO_REF[randomInt(ALFABETO_REF.length)]).join("")}`;
/** «+244 9XX XXX XXX» → «+244 9•• ••• XXX»: só os 3 últimos dígitos (o número completo NUNCA se guarda). */
const mascarar = (tel: string): string => `+244 9•• ••• ${tel.slice(-3)}`;

export interface ErroCarregamento { http: number; codigo: string; mensagem: string; retryAfterS?: number }
export type ResultadoCriarSellorapay =
  | { ok: true; topupId: number; metodo: MetodoSellorapay; valor: number; emVerificacao: boolean; entidade?: string; referencia?: string; validaAte?: string; aGerarReferencia: boolean }
  | { ok: false; erro: ErroCarregamento };
const erro = (http: number, codigo: string, mensagem: string, retryAfterS?: number): ResultadoCriarSellorapay => ({ ok: false, erro: { http, codigo, mensagem, ...(retryAfterS ? { retryAfterS } : {}) } });
export const MSG_INDISPONIVEL = "O pagamento Multicaixa não está disponível de momento. Usa a transferência bancária.";

async function alertar(msg: string, alvoId: number): Promise<void> {
  try { await db.transaction(async (tx) => { await notificarAdmins(tx, msg, alvoId); }); } catch { /* o alerta nunca estraga a resposta */ }
}

export async function criarCarregamentoSellorapay(cfg: ConfigSellorapay, userId: number, valorBruto: unknown, opc: { metodo: MetodoSellorapay; telefone?: unknown }): Promise<ResultadoCriarSellorapay> {
  const s = await lerSettingsSellorapay();
  if (!elegivelSellorapay(s, cfg, userId)) return erro(403, "metodo_indisponivel", MSG_INDISPONIVEL);
  if (typeof valorBruto !== "number" || !Number.isInteger(valorBruto)) return erro(400, "valor_invalido", "O valor tem de ser um número inteiro de Kz.");
  const valor = valorBruto;
  if (valor < s.minKz) return erro(400, "valor_invalido", `Valor mínimo: ${s.minKz.toLocaleString("pt-PT")} Kz`);
  if (valor > s.maxKz) return erro(400, "valor_invalido", `Valor máximo no pagamento Multicaixa: ${s.maxKz.toLocaleString("pt-PT")} Kz`);
  const metodo = opc.metodo;
  let telefone9: string | undefined, mascarado: string | null = null;
  if (metodo === "multicaixa_express") {
    const tel = normalizarTelefoneAO(opc.telefone);
    if (!tel) return erro(400, "telefone_invalido", "Número de telemóvel inválido. Usa o número angolano do teu Multicaixa Express (9 dígitos, ex.: 923 456 789).");
    telefone9 = tel.replace(/\D/g, "").slice(-9); mascarado = mascarar(tel);
  }
  const global = tetoGlobal();
  if (global !== null) return erro(429, "muitos_pedidos", `Há muitos pedidos neste momento. Tenta novamente dentro de ${global} segundos.`, global);

  // 1. Pedido interno + registo do pagamento (uma transação; a conta bloqueada serializa os pedidos do utilizador e torna os limites exatos).
  type Criado = { topupId: number; reference: string; pagamentoId: number } | { erro: ResultadoCriarSellorapay };
  let criado: Criado | null = null;
  for (let tentativa = 0; tentativa < 3 && !criado; tentativa++) {
    const reference = gerarReferenciaInterna();
    try {
      criado = await db.transaction(async (tx): Promise<Criado> => {
        const [conta] = await tx.select({ ativo: usersTable.ativo }).from(usersTable).where(eq(usersTable.id, userId)).for("update");
        if (!conta || !conta.ativo) return { erro: erro(403, "conta_inativa", "Esta conta não pode fazer carregamentos.") };
        // Limites na BD: por hora e intervalo mínimo.
        const [lim] = await tx.select({
          n: sql<number>`count(*)::int`,
          desdeUltimo: sql<number>`coalesce(extract(epoch from (now() - max(${topupRequestsTable.criadoEm}))), 1e9)::float`,
          desdePrimeiro: sql<number>`coalesce(extract(epoch from (now() - min(${topupRequestsTable.criadoEm}))), 0)::float`,
        }).from(topupRequestsTable).where(and(eq(topupRequestsTable.userId, userId), eq(topupRequestsTable.paymentMethod, "sellorapay"), sql`${topupRequestsTable.criadoEm} > now() - interval '1 hour'`));
        if (lim.n >= MAX_POR_HORA) { const r = Math.max(1, Math.ceil(3600 - lim.desdePrimeiro)); return { erro: erro(429, "limite_hora", `Atingiste o limite de ${MAX_POR_HORA} carregamentos por hora. Tenta mais tarde ou usa a transferência bancária.`, r) }; }
        if (lim.desdeUltimo < INTERVALO_MIN_S) { const r = Math.max(1, Math.ceil(INTERVALO_MIN_S - lim.desdeUltimo)); return { erro: erro(429, "intervalo_minimo", `Aguarda ${r} segundos antes de fazeres outro carregamento.`, r) }; }
        // No máximo UM pedido «em verificação» por utilizador (um pedido a que o fornecedor respondeu 429 não conta: nada foi aceite).
        const [verif] = await tx.select({ n: sql<number>`count(*)::int` }).from(pagamentosExternosTable).where(and(eq(pagamentosExternosTable.fornecedor, "sellorapay"), eq(pagamentosExternosTable.userId, userId), eq(pagamentosExternosTable.estado, "a_criar"),
          sql`${pagamentosExternosTable.motivoRevisao} IS DISTINCT FROM ${CHAVE_LIMITE_429}`, sql`${pagamentosExternosTable.criadoEm} > now() - (${prazoVerificacaoS()} * interval '1 second')`));
        if (verif.n > 0) return { erro: erro(409, "em_verificacao", "Tens um carregamento ainda em verificação. Aguarda que seja tratado antes de fazeres outro.") };
        const [pend] = await tx.select({ n: sql<number>`count(*)::int` }).from(topupRequestsTable).where(and(eq(topupRequestsTable.userId, userId), inArray(topupRequestsTable.status, ["pendente", "processando"])));
        if (pend.n >= MAX_PENDENTES) return { erro: erro(409, "pendentes_demais", `Já tens ${MAX_PENDENTES} pedidos de carregamento pendentes. Aguarda que sejam tratados.`) };
        const [igual] = await tx.select({ id: topupRequestsTable.id }).from(topupRequestsTable).where(and(eq(topupRequestsTable.userId, userId), eq(topupRequestsTable.amount, valor.toFixed(2)), sql`${topupRequestsTable.status} <> 'rejeitado'`,
          sql`${topupRequestsTable.criadoEm} > now() - (${JANELA_REPETIDO_MS / 1000} * interval '1 second')`)).limit(1);
        if (igual) return { erro: erro(409, "pedido_repetido", "Já fizeste um pedido igual há poucos minutos. Aguarda que seja tratado.") };
        const [t] = await tx.insert(topupRequestsTable).values({ userId, amount: valor.toFixed(2), reference, status: "processando", paymentMethod: "sellorapay", fornecedor: "sellorapay" }).returning({ id: topupRequestsTable.id });
        const [p] = await tx.insert(pagamentosExternosTable).values({ fornecedor: "sellorapay", topupRequestId: t.id, userId, metodo, estado: "a_criar", valorCentimos: valor * 100, telefoneMascarado: mascarado }).returning({ id: pagamentosExternosTable.id });
        return { topupId: t.id, reference, pagamentoId: p.id };
      });
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } } | null;
      if ((e?.code ?? e?.cause?.code) === "23505" && tentativa < 2) continue;   // colisão (raríssima) da referência: volta a tentar
      throw err;
    }
  }
  if (!criado) throw new Error("sem pedido");
  if ("erro" in criado) return criado.erro;
  const { topupId, reference } = criado;

  // 2. Chamada à Sellorapay (fora da transação), com a Idempotency-Key FIXA deste carregamento.
  let resposta: PagamentoSellorapay;
  try {
    resposta = (await criarPagamentoSellorapay(cfg, { valorKz: valor, referencia: reference, metodo, telefone9, idempotencyKey: `xclusive-${reference}` })).pagamento;
  } catch (e) {
    return tratarErroCriacao(e, { topupId, valor, metodo });
  }

  // 3. A resposta tem de coincidir com o que pedimos; senão o pagamento pode existir mas não se manda o utilizador pagar: vai para revisão.
  const divergencias = [resposta.amount !== valor && "valor", resposta.currency !== "AOA" && "moeda", resposta.reference !== reference && "referencia", resposta.livemode === false && "livemode", resposta.method !== null && resposta.method !== metodo && "metodo"].filter((x): x is string => typeof x === "string");
  if (divergencias.length) {
    logger.error({ codigo: "sellorapay_criacao_incoerente", topupId, campos: divergencias }, "Sellorapay: a resposta à criação não coincide com o pedido");
    await marcarRevisao(topupId, resposta.id, "resposta_incoerente");
    await alertar(`Sellorapay: a resposta à criação do pedido #${topupId} não coincide com o pedido (${divergencias.join(", ")}). Ficou em revisão manual; confirma no painel da Sellorapay o pagamento ${resposta.id}.`, topupId);
    return erro(502, "servico_indisponivel", "Não foi possível confirmar o pedido. A nossa equipa foi avisada.");
  }
  try {
    await guardarResposta(topupId, resposta);
  } catch (err) {
    logger.error({ codigo: "sellorapay_gravacao_falhou", topupId, erro: erroSeguro(err) }, "Sellorapay: o pagamento foi criado mas não foi possível gravar a resposta");
    await alertar(`Sellorapay: o pagamento ${resposta.id} foi criado mas não foi gravado (pedido #${topupId}). O varredor tenta ligá-lo pela referência; se falhar, trata manualmente.`, topupId);
    return { ok: true, topupId, metodo, valor, emVerificacao: true, aGerarReferencia: metodo === "reference" };
  }
  // Estado já final na resposta (raro): passa pela MESMA aplicação que o webhook (completed só se o GET o confirmar).
  const estado = estadoSellorapay(resposta.status);
  try {
    if (estado === "completed") await confirmarEAplicar(provedorSellorapay, resposta.id);
    else if (estado !== "pending") await aplicarConfirmado(provedorSellorapay, normalizarSellorapay(resposta));
  } catch (err) { logger.warn({ codigo: "sellorapay_estado_final_adiado", topupId, erro: erroSeguro(err) }, "Sellorapay: o estado final fica para o varredor"); }
  // O processador recusou logo (status «failed» na resposta, com failure_message): o utilizador é avisado já.
  if (estado === "failed" || estado === "expired") return erro(422, "pagamento_recusado", "O pagamento foi recusado. Confirma o número e a tua conta Multicaixa Express e tenta outra vez, ou usa a transferência bancária.");
  return { ok: true, topupId, metodo, valor, emVerificacao: false, ...(resposta.entidade ? { entidade: resposta.entidade } : {}), ...(resposta.referenciaMulticaixa ? { referencia: resposta.referenciaMulticaixa } : {}),
    ...(resposta.validaAte ? { validaAte: resposta.validaAte.toISOString() } : {}), aGerarReferencia: metodo === "reference" && !resposta.entidade };
}

/** Falhas da chamada de criação: ver a tabela «situação → o que acontece» em docs/deploy/sellorapay.md. */
async function tratarErroCriacao(e: unknown, c: { topupId: number; valor: number; metodo: MetodoSellorapay }): Promise<ResultadoCriarSellorapay> {
  const k = e instanceof SellorapayErro ? e : null;
  logger[k && k.recusaDefinitiva ? "warn" : "error"]({ codigo: "sellorapay_criacao_falhou", topupId: c.topupId, tipo: k?.tipo ?? "desconhecido", http: k?.http ?? 0, motivo: k?.codigo ?? "erro" }, "Sellorapay: a criação do pagamento não foi concluída");
  if (k?.limite) {
    // 429: o fornecedor recusou o pedido por excesso de pedidos (nada foi aceite) mas NUNCA se marca o carregamento como falhado: fica a_criar, fora da contagem «em verificação», e o varredor fecha-o se nada aparecer.
    await db.update(pagamentosExternosTable).set({ motivoRevisao: CHAVE_LIMITE_429, atualizadoEm: new Date() }).where(eq(pagamentosExternosTable.topupRequestId, c.topupId));
    const r = k.retryAfterS ?? 30;
    return erro(429, "muitos_pedidos", `Há muitos pedidos ao serviço de pagamento neste momento. Tenta novamente dentro de ${r} segundos.`, r);
  }
  if (k?.recusaDefinitiva) {
    await db.transaction(async (tx) => {
      await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoEm: new Date(), notas: `Sellorapay: pedido recusado (${k.codigo}).` }).where(and(eq(topupRequestsTable.id, c.topupId), eq(topupRequestsTable.status, "processando")));
      await tx.update(pagamentosExternosTable).set({ estado: "failed", atualizadoEm: new Date() }).where(and(eq(pagamentosExternosTable.topupRequestId, c.topupId), eq(pagamentosExternosTable.estado, "a_criar")));
    });
    // 401/403 (gateway_disabled, account_not_authorized, integration_suspended) e 400 invalid_request (a nossa Idempotency-Key): problema NOSSO ou da conta: mensagem neutra ao utilizador e alerta aos administradores.
    if (k.contaIndisponivel || k.http === 400) { await alertar(`Sellorapay: o pedido #${c.topupId} foi recusado com ${k.http} (${k.codigo}): confirma a chave SELLORAPAY_SECRET_KEY, a conta e a integração na Sellorapay.`, c.topupId); return erro(503, "pagamento_indisponivel", MSG_INDISPONIVEL); }
    if (k.http === 422 && k.codigo === "invalid_request") return erro(422, "metodo_indisponivel", "Este método de pagamento não está disponível de momento. Tenta o outro método ou usa a transferência bancária.");
    return erro(422, "dados_invalidos", "Não foi possível criar o pagamento com estes dados. Confirma o valor e o número e tenta outra vez, ou usa a transferência bancária.");
  }
  // 409 idempotency_conflict também significa «pedido igual ainda em processamento»: nunca é uma falha; fica «em verificação» e o varredor consulta.
  // Em dúvida (rede, timeout, 5xx, resposta ilegível, 409): o pagamento pode existir. Fica «em verificação»; o varredor liga-o pela referência.
  return { ok: true, topupId: c.topupId, metodo: c.metodo, valor: c.valor, emVerificacao: true, aGerarReferencia: c.metodo === "reference" };
}

async function marcarRevisao(topupId: number, idExterno: string | null, motivo: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(pagamentosExternosTable).set({ estado: "revisao", motivoRevisao: motivo, ...(idExterno ? { idExterno } : {}), atualizadoEm: new Date() }).where(eq(pagamentosExternosTable.topupRequestId, topupId));
    await tx.update(topupRequestsTable).set({ status: "revisao_manual", processadoEm: new Date(), notas: `Sellorapay: pagamento criado mas NÃO coincide com o pedido (${motivo}). Tratar manualmente.` }).where(and(eq(topupRequestsTable.id, topupId), eq(topupRequestsTable.status, "processando")));
  });
}

/** Grava o id do fornecedor e os dados para mostrar (a entidade e a referência só servem para o ecrã, nunca para creditar). */
async function guardarResposta(topupId: number, p: PagamentoSellorapay): Promise<void> {
  const estado = estadoSellorapay(p.status);
  await db.update(pagamentosExternosTable).set({
    idExterno: p.id, estadoFornecedor: estado, ...(estado === "pending" ? { estado: "pending" } : {}), atualizadoEm: new Date(),
    ...(p.entidade ? { entidade: p.entidade } : {}), ...(p.referenciaMulticaixa ? { referencia: p.referenciaMulticaixa } : {}), ...(p.validaAte ? { validaAte: p.validaAte } : {}),
  }).where(and(eq(pagamentosExternosTable.topupRequestId, topupId), sql`${pagamentosExternosTable.idExterno} IS NULL`));
}
