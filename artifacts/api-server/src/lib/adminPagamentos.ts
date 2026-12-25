/**
 * Ala «Pagamentos» do painel de administração (PR 4 de 5 do plano «Sellorapay como segundo fornecedor»): o estado de cada fornecedor («pronto» com os motivos), o teste de ligação (SÓ de leitura),
 * a troca do fornecedor ativo, as definições (mínimo e lista de teste) e a lista «a rever» com as duas ações do superadmin.
 *
 * Regras de ouro:
 *  • nunca sai daqui uma chave, um segredo nem o corpo de uma resposta de um fornecedor: só booleanos «presente/em falta», códigos e valores normalizados;
 *  • toda a alteração grava a auditoria NA MESMA transação (se a auditoria falhar, a alteração desfaz-se);
 *  • a troca de fornecedor só afeta carregamentos NOVOS; os webhooks e o varredor de AMBOS os fornecedores continuam sempre ativos (isto não os toca);
 *  • «Creditar» reutiliza creditarCarregamento (reclamação atómica UPDATE … WHERE status = 'revisao_manual' RETURNING): nunca credita duas vezes, nem em corrida com o webhook;
 *  • não há migração: tudo vive em platform_settings, audit_log e nas tabelas de pagamentos que já existem.
 * ENCAIXE-PR-RELATORIO: o indicador «taxas pagas ao fornecedor» e o relatório de reconciliação são do PR 5; aqui só há contagens de carregamentos.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  db, platformSettingsTable, pagamentoEventosTable, kursipayEventosTable, kursipayPagamentosTable, auditLogTable, usersTable, topupRequestsTable, pagamentosExternosTable,
} from "@workspace/db";
import { lerConfigSellorapay, obterMetodosSellorapay, obterPagamentoSellorapay, listarPagamentosPorReferencia, SellorapayErro, type PagamentoSellorapay } from "./sellorapay";
import { lerConfigKursipay, obterPagamento as obterPagamentoKursipay, procurarPorReferencia as procurarKursipayPorReferencia, KursipayErro, type PagamentoKursipay } from "./kursipay";
import { ESTADO_REJEITADO_ADMIN, ACAO_REVISAO, lerComissaoKursipay } from "./kursipayCredito";
import { creditarCarregamento } from "./creditarCarregamento";
import { notificarSistema } from "./takedown";
import {
  FORNECEDOR_ATIVO_KEY, SELLORAPAY_UTILIZADORES_TESTE_KEY, FORNECEDORES, ehFornecedor, interpretarFornecedorAtivo, MINIMO_SELLORAPAY_KZ, type FornecedorId,
} from "./pagamentos";
import { CHAVE_RECARGAS, recargasAtivas, valorDesligaRecargas } from "./recargas";
import { normalizarSellorapay } from "./pagamentos/sellorapayAdaptador";
import { VALOR_MIN_SELLORAPAY_KEY, VALOR_MAX_SELLORAPAY_KEY, VALOR_MAX_PADRAO_KZ, repoCacheSellorapay } from "./sellorapayServico";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Q = Pick<typeof db, "select">;

export const ACAO_TROCA = "pagamentos_fornecedor_ativo_update";
export const ACAO_MINIMO = "pagamentos_minimo_update";
export const ACAO_LISTA_TESTE = "pagamentos_lista_teste_update";
export const ACAO_TESTE_LIGACAO = "pagamentos_teste_ligacao";
export const ACAO_RECARGAS = "pagamentos_recargas_update";
export const ACAO_CREDITAR = "pagamento_revisao_creditado";
export const ACAO_REJEITAR = "pagamento_revisao_rejeitado";

export const LIGACAO_VALIDADE_H = 24;      // «ligação testada recentemente»
export const WEBHOOK_VALIDADE_DIAS = 30;   // «webhook confirmado»: um evento verificado (webhook.test incluído) neste prazo
export const MAX_LISTA_TESTE = 50;
export const JUSTIFICACAO_MIN = 10;
export const JUSTIFICACAO_MAX = 500;
export const NOMES: Record<FornecedorId, string> = { kursipay: "kursiPay", sellorapay: "Sellorapay" };
const CHAVE_TESTE_LIGACAO = (f: FornecedorId): string => `pagamentos_teste_ligacao_${f}`;
const CHAVE_KURSIPAY_ATIVA = "topup_kursipay_ativo", CHAVE_KURSIPAY_DIRETO = "kursipay_direto_ativo";
const LOCK_PAGAMENTOS = 727_401;   // pg_advisory_xact_lock: serializa TODAS as alterações desta ala (troca, mínimo, lista de teste)

export interface Motivo { codigo: string; ok: boolean; texto: string }
export interface EstadoFornecedor {
  id: FornecedorId; nome: string; pronto: boolean; motivos: Motivo[];
  /** Condições do procedimento documentado que o sistema NÃO consegue verificar sozinho (só informação). */
  avisos: string[];
  ligacao: { testavel: boolean; testadaEm: string | null; ok: boolean | null; recente: boolean };
  webhook: { ultimoEventoEm: string | null; confirmado: boolean };
  minimo: { valor: number; piso: number; editavel: boolean };
}

// ── Definições (platform_settings: {"value": …}) ──────────────────────────────────────────────────
async function lerValor(q: Q, key: string): Promise<unknown> {
  const [r] = await q.select({ value: platformSettingsTable.value }).from(platformSettingsTable).where(eq(platformSettingsTable.key, key)).limit(1);
  const v = r?.value;
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as { value?: unknown }).value : undefined;
}
async function gravarValor(tx: Tx, key: string, value: unknown, adminId: number): Promise<void> {
  await tx.insert(platformSettingsTable).values({ key, value: { value } as never, updatedBy: adminId })
    .onConflictDoUpdate({ target: platformSettingsTable.key, set: { value: { value } as never, updatedBy: adminId, updatedAt: new Date() } });
}
/** Serializa as alterações desta ala (uma de cada vez): a troca, o mínimo e a lista de teste não se atropelam. */
export const bloquearAlteracoes = (tx: Tx): Promise<unknown> => tx.execute(sql`select pg_advisory_xact_lock(${LOCK_PAGAMENTOS})`);

export async function lerFornecedorAtivo(q: Q = db): Promise<FornecedorId> { return interpretarFornecedorAtivo({ value: await lerValor(q, FORNECEDOR_ATIVO_KEY) }); }
export async function lerIdsListaTeste(q: Q = db): Promise<number[]> {
  const v = await lerValor(q, SELLORAPAY_UTILIZADORES_TESTE_KEY);
  return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x) && x > 0) : [];
}
export async function lerMinimoSellorapay(q: Q = db): Promise<{ minKz: number; maxKz: number }> {
  const min = await lerValor(q, VALOR_MIN_SELLORAPAY_KEY), max = await lerValor(q, VALOR_MAX_SELLORAPAY_KEY);
  const maxKz = typeof max === "number" && Number.isInteger(max) && max >= MINIMO_SELLORAPAY_KZ && max <= 1_000_000 ? max : VALOR_MAX_PADRAO_KZ;
  const minKz = typeof min === "number" && Number.isInteger(min) && min >= MINIMO_SELLORAPAY_KZ && min <= maxKz ? min : MINIMO_SELLORAPAY_KZ;
  return { minKz, maxKz };
}

// ── Teste de ligação (SÓ de leitura) ────────────────────────────────────────────────────────────────
export interface ResultadoTeste { ok: boolean; em: string; http?: number; tipo?: string; metodos?: { express: boolean | null; referencia: boolean | null }; mensagem: string }
async function lerTeste(q: Q, f: FornecedorId): Promise<{ ok: boolean; em: string } | null> {
  const v = await lerValor(q, CHAVE_TESTE_LIGACAO(f));
  const o = v !== null && typeof v === "object" ? (v as { ok?: unknown; em?: unknown }) : null;
  return o && typeof o.ok === "boolean" && typeof o.em === "string" && Number.isFinite(Date.parse(o.em)) ? { ok: o.ok, em: o.em } : null;
}
const MSG_ERRO_LIGACAO: Record<string, string> = {
  rede: "Não foi possível ligar à Sellorapay.", timeout: "A Sellorapay não respondeu a tempo.", resposta_invalida: "A Sellorapay respondeu de forma inesperada.",
};
/** GET /methods e mais nada: nunca cria pagamentos. Devolve só booleanos e códigos (nunca o corpo da resposta nem a chave). */
export async function executarTesteSellorapay(): Promise<ResultadoTeste> {
  const em = new Date().toISOString(), cfg = lerConfigSellorapay();
  if (!cfg) return { ok: false, em, tipo: "sem_configuracao", mensagem: "Faltam a chave e/ou o segredo do webhook da Sellorapay no servidor." };
  try {
    const m = await obterMetodosSellorapay(cfg);
    return { ok: true, em, metodos: { express: m.express, referencia: m.referencia }, mensagem: "Ligação à Sellorapay confirmada (só leitura: nenhum pagamento foi criado)." };
  } catch (e) {
    const k = e instanceof SellorapayErro ? e : null;
    if (k?.tipo === "http" && (k.http === 401 || k.http === 403)) return { ok: false, em, http: k.http, tipo: "http", mensagem: "A Sellorapay recusou a chave: confirma a chave e a integração na conta da Sellorapay." };
    return { ok: false, em, ...(k?.http ? { http: k.http } : {}), tipo: k?.tipo ?? "erro", mensagem: (k && MSG_ERRO_LIGACAO[k.tipo]) ?? "Não foi possível testar a ligação à Sellorapay." };
  }
}
export async function registarTeste(f: FornecedorId, r: ResultadoTeste, adminId: number, ip: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    await bloquearAlteracoes(tx);
    await gravarValor(tx, CHAVE_TESTE_LIGACAO(f), { ok: r.ok, em: r.em }, adminId);
    await tx.insert(auditLogTable).values({ adminId, action: ACAO_TESTE_LIGACAO, targetType: "platform", targetId: 0, details: { fornecedor: f, ok: r.ok, http: r.http ?? null, tipo: r.tipo ?? null }, ipAddress: ip });
  });
}

// ── «Pronto» ───────────────────────────────────────────────────────────────────────────────────────────
const haHoras = (h: number): Date => new Date(Date.now() - h * 3600_000);
const haDias = (d: number): Date => haHoras(d * 24);

export async function estadoSellorapay(): Promise<EstadoFornecedor> {
  const cfg = lerConfigSellorapay();
  const [ev] = await db.select({ em: pagamentoEventosTable.recebidoEm }).from(pagamentoEventosTable).where(eq(pagamentoEventosTable.fornecedor, "sellorapay")).orderBy(desc(pagamentoEventosTable.recebidoEm)).limit(1);
  const teste = await lerTeste(db, "sellorapay"), { minKz } = await lerMinimoSellorapay();
  const webhookOk = !!ev && ev.em >= haDias(WEBHOOK_VALIDADE_DIAS);
  const ligacaoRecente = !!teste && teste.ok && Date.parse(teste.em) >= haHoras(LIGACAO_VALIDADE_H).getTime();
  const motivos: Motivo[] = [
    { codigo: "chave", ok: !!cfg, texto: cfg ? "Chave e segredo do webhook presentes no servidor." : "Faltam a chave (SELLORAPAY_SECRET_KEY) e/ou o segredo do webhook (SELLORAPAY_WEBHOOK_SECRET) no servidor." },
    { codigo: "webhook", ok: webhookOk, texto: webhookOk ? "Webhook confirmado: a Sellorapay já enviou um evento verificado." : `Webhook por confirmar: nenhum evento verificado (nem o webhook.test do painel da Sellorapay) nos últimos ${WEBHOOK_VALIDADE_DIAS} dias.` },
    { codigo: "ligacao", ok: ligacaoRecente, texto: ligacaoRecente ? `Ligação testada com sucesso nas últimas ${LIGACAO_VALIDADE_H} horas.` : `Ligação por testar: faz «Testar ligação» (só de leitura) — vale ${LIGACAO_VALIDADE_H} horas.` },
  ];
  return { id: "sellorapay", nome: NOMES.sellorapay, pronto: motivos.every((m) => m.ok), motivos, avisos: [],
    ligacao: { testavel: true, testadaEm: teste?.em ?? null, ok: teste?.ok ?? null, recente: ligacaoRecente },
    webhook: { ultimoEventoEm: ev?.em.toISOString() ?? null, confirmado: webhookOk },
    minimo: { valor: minKz, piso: MINIMO_SELLORAPAY_KZ, editavel: true } };
}

/**
 * kursiPay «pronta» = o que o procedimento documentado (docs/deploy/kursipay.md, «Portão de produção») permite verificar a partir daqui: chave de PRODUÇÃO, webhook de produção a funcionar,
 * cobrança direta ligada e comprovada em produção. O resto (política de privacidade, conta aprovada, reconciliação limpa) não se verifica por código: fica como aviso.
 */
export async function estadoKursipay(): Promise<EstadoFornecedor> {
  const cfg = lerConfigKursipay();
  const ativa = (await lerValor(db, CHAVE_KURSIPAY_ATIVA)) === true, direto = (await lerValor(db, CHAVE_KURSIPAY_DIRETO)) === true;
  const [ev] = await db.select({ em: kursipayEventosTable.recebidoEm }).from(kursipayEventosTable).where(eq(kursipayEventosTable.ambiente, "production")).orderBy(desc(kursipayEventosTable.recebidoEm)).limit(1);
  const [pago] = await db.select({ id: kursipayPagamentosTable.id }).from(kursipayPagamentosTable)
    .where(and(eq(kursipayPagamentosTable.ambiente, "production"), eq(kursipayPagamentosTable.modo, "direto"), eq(kursipayPagamentosTable.estado, "paid"))).limit(1);
  const webhookOk = !!ev && ev.em >= haDias(WEBHOOK_VALIDADE_DIAS);
  const producao = cfg?.ambiente === "production";
  const motivos: Motivo[] = [
    { codigo: "chave", ok: !!cfg, texto: cfg ? "Chave e segredo do webhook presentes no servidor." : "Faltam a chave (KURSIPAY_SECRET_KEY) e/ou o segredo do webhook (KURSIPAY_WEBHOOK_SECRET) no servidor." },
    { codigo: "producao", ok: producao, texto: producao ? "Chave de produção em uso." : "A chave em uso não é de produção: hoje a kursiPay está só em sandbox (portão de produção por cumprir)." },
    { codigo: "ativa", ok: ativa && direto, texto: ativa && direto ? "Cobrança direta ligada (topup_kursipay_ativo e kursipay_direto_ativo)." : "A cobrança direta está desligada (faltam topup_kursipay_ativo e/ou kursipay_direto_ativo)." },
    { codigo: "webhook", ok: webhookOk, texto: webhookOk ? "Webhook de produção confirmado." : `Webhook de produção por confirmar: nenhum evento de produção nos últimos ${WEBHOOK_VALIDADE_DIAS} dias.` },
    { codigo: "cobranca_direta", ok: !!pago, texto: pago ? "Já houve uma cobrança direta paga em produção." : "Ainda não há nenhuma cobrança direta paga em produção (a kursiPay ativa a cobrança direta conta a conta: primeiro pagamento real de valor baixo)." },
  ];
  return { id: "kursipay", nome: NOMES.kursipay, pronto: motivos.every((m) => m.ok), motivos,
    avisos: ["Confirmar fora do sistema: política de privacidade atualizada, conta kursiPay aprovada e reconciliação limpa (docs/deploy/kursipay.md, «Portão de produção»)."],
    ligacao: { testavel: false, testadaEm: null, ok: null, recente: false },
    webhook: { ultimoEventoEm: ev?.em.toISOString() ?? null, confirmado: webhookOk },
    minimo: { valor: 500, piso: 500, editavel: false } };
}
export const estadoDe = (f: FornecedorId): Promise<EstadoFornecedor> => (f === "sellorapay" ? estadoSellorapay() : estadoKursipay());

// ── Visão geral ───────────────────────────────────────────────────────────────────────────────────────
export async function visaoGeral() {
  const [ativo, ids, sp, kp] = await Promise.all([lerFornecedorAtivo(), lerIdsListaTeste(), estadoSellorapay(), estadoKursipay()]);
  const utilizadores = ids.length ? await db.select({ id: usersTable.id, username: usersTable.username }).from(usersTable).where(inArray(usersTable.id, ids)) : [];
  const porId = new Map(utilizadores.map((u) => [u.id, u.username]));
  const { minKz, maxKz } = await lerMinimoSellorapay();
  const trocas = await db.select({ id: auditLogTable.id, em: auditLogTable.criadoEm, details: auditLogTable.details, admin: usersTable.username })
    .from(auditLogTable).leftJoin(usersTable, eq(auditLogTable.adminId, usersTable.id)).where(eq(auditLogTable.action, ACAO_TROCA)).orderBy(desc(auditLogTable.id)).limit(10);
  const contar = async (desde: Date) => {
    const linhas = await db.select({ f: topupRequestsTable.paymentMethod, s: topupRequestsTable.status, n: sql<number>`count(*)::int` }).from(topupRequestsTable)
      .where(and(inArray(topupRequestsTable.paymentMethod, [...FORNECEDORES]), gte(topupRequestsTable.criadoEm, desde))).groupBy(topupRequestsTable.paymentMethod, topupRequestsTable.status);
    const r: Record<string, Record<string, number>> = { kursipay: {}, sellorapay: {} };
    for (const l of linhas) r[l.f]![l.s] = l.n;
    return r;
  };
  const [aRever] = await db.select({ n: sql<number>`count(*)::int` }).from(topupRequestsTable).where(and(eq(topupRequestsTable.status, "revisao_manual"), inArray(topupRequestsTable.paymentMethod, [...FORNECEDORES])));
  return {
    fornecedorAtivo: ativo,
    recargasAtivas: await recargasAtivas(),   // interruptor global do carregamento de saldo (só `{"value": false}` o desliga)
    fornecedores: { kursipay: kp, sellorapay: sp },
    sellorapay: { minimo: minKz, maximo: maxKz, piso: MINIMO_SELLORAPAY_KZ, listaTeste: ids.map((id) => ({ id, username: porId.get(id) ?? null })), listaTesteVazia: ids.length === 0 },
    trocas: trocas.map((t) => { const d = (t.details ?? {}) as { antes?: unknown; depois?: unknown; abertoATodos?: unknown }; return { id: t.id, em: t.em.toISOString(), admin: t.admin ?? null, antes: d.antes ?? null, depois: d.depois ?? null, abertoATodos: d.abertoATodos === true }; }),
    contagens: { ultimas24h: await contar(haHoras(24)), ultimos7dias: await contar(haDias(7)) },
    aRever: aRever?.n ?? 0,
  };
}

// ── Alterações (cada uma com a auditoria NA MESMA transação) ─────────────────────────────────────────
export class ErroPagamentos extends Error {
  constructor(public readonly http: number, public readonly codigo: string, mensagem: string, public readonly extra: Record<string, unknown> = {}) { super(mensagem); }
}
const auditar = (tx: Tx, adminId: number, ip: string | null, action: string, targetType: string, targetId: number, details: Record<string, unknown>) =>
  tx.insert(auditLogTable).values({ adminId, action, targetType, targetId, details, ipAddress: ip });

export async function trocarFornecedor(adminId: number, ip: string | null, destino: FornecedorId, opc: { abrirATodos: boolean }): Promise<{ antes: FornecedorId; depois: FornecedorId; abertoATodos: boolean }> {
  const estado = await estadoDe(destino);
  // REVERSÃO DE EMERGÊNCIA (decisão do dono): a troca PARA a kursiPay é sempre permitida, mesmo sem estar «pronta»: «kursipay» é o estado por omissão (os métodos automáticos ficam em «Brevemente»
  // enquanto não estiver ligada; a transferência manual está sempre disponível). A troca PARA a Sellorapay continua a exigir que esteja «pronta». O resto das regras (superadmin, confirmação,
  // auditoria na mesma transação, efeito imediato, só carregamentos novos) é igual; os webhooks e o varredor dos dois fornecedores não são tocados.
  if (destino !== "kursipay" && !estado.pronto) throw new ErroPagamentos(409, "destino_nao_pronto", `A ${estado.nome} ainda não está pronta: ${estado.motivos.filter((m) => !m.ok).map((m) => m.texto).join(" ")}`, { motivos: estado.motivos.filter((m) => !m.ok) });
  const r = await db.transaction(async (tx) => {
    await bloquearAlteracoes(tx);
    const antes = await lerFornecedorAtivo(tx);
    if (antes === destino) throw new ErroPagamentos(409, "ja_ativo", `A ${NOMES[destino]} já é o fornecedor ativo.`);
    const ids = await lerIdsListaTeste(tx);
    const abertoATodos = destino === "sellorapay" && ids.length === 0;
    if (abertoATodos && !opc.abrirATodos) throw new ErroPagamentos(409, "confirmar_abrir_a_todos", "A lista de teste da Sellorapay está vazia: ativá-la abre-a a TODOS os utilizadores. Confirma de forma explícita que queres abrir a todos.");
    await gravarValor(tx, FORNECEDOR_ATIVO_KEY, destino, adminId);
    await auditar(tx, adminId, ip, ACAO_TROCA, "platform", 0, { antes, depois: destino, abertoATodos, listaTeste: ids.length, reversaoEmergencia: destino === "kursipay" && !estado.pronto, nota: "Só afeta carregamentos novos; os pendentes continuam no fornecedor em que foram criados." });
    return { antes, depois: destino, abertoATodos };
  });
  repoCacheSellorapay();   // efeito imediato: a definição em cache deixa de valer
  return r;
}

export async function alterarMinimo(adminId: number, ip: string | null, valor: unknown): Promise<{ antes: number; depois: number }> {
  if (typeof valor !== "number" || !Number.isInteger(valor)) throw new ErroPagamentos(400, "valor_invalido", "O mínimo tem de ser um número inteiro de Kz.");
  if (valor < MINIMO_SELLORAPAY_KZ) throw new ErroPagamentos(400, "abaixo_do_piso", `O mínimo da Sellorapay não pode ser inferior a ${MINIMO_SELLORAPAY_KZ.toLocaleString("pt-PT")} Kz (o piso do fornecedor).`, { piso: MINIMO_SELLORAPAY_KZ });
  const r = await db.transaction(async (tx) => {
    await bloquearAlteracoes(tx);
    const { minKz: antes, maxKz } = await lerMinimoSellorapay(tx);
    if (valor > maxKz) throw new ErroPagamentos(400, "acima_do_maximo", `O mínimo não pode ser superior ao máximo (${maxKz.toLocaleString("pt-PT")} Kz).`, { maximo: maxKz });
    await gravarValor(tx, VALOR_MIN_SELLORAPAY_KEY, valor, adminId);
    await auditar(tx, adminId, ip, ACAO_MINIMO, "platform", 0, { fornecedor: "sellorapay", antes, depois: valor });
    return { antes, depois: valor };
  });
  repoCacheSellorapay();
  return r;
}

/**
 * Liga/desliga o carregamento de saldo (platform_settings.recargas_ativas = {"value": true|false}; o mesmo SQL do #239). Só aceita um booleano.
 * Efeito imediato (o servidor lê a cada pedido). Idempotente: o mesmo estado duas vezes não dá erro; a auditoria só se escreve quando o estado muda (quem, quando e de que estado para que estado).
 */
export async function alterarRecargas(adminId: number, ip: string | null, ativo: unknown): Promise<{ antes: boolean; depois: boolean; alterado: boolean }> {
  if (typeof ativo !== "boolean") throw new ErroPagamentos(400, "valor_invalido", "«ativo» tem de ser verdadeiro ou falso.");
  return db.transaction(async (tx) => {
    await bloquearAlteracoes(tx);
    const [r] = await tx.select({ value: platformSettingsTable.value }).from(platformSettingsTable).where(eq(platformSettingsTable.key, CHAVE_RECARGAS)).limit(1);
    const antes = !valorDesligaRecargas(r?.value);
    await gravarValor(tx, CHAVE_RECARGAS, ativo, adminId);
    if (antes !== ativo) await auditar(tx, adminId, ip, ACAO_RECARGAS, "platform", 0, { antes, depois: ativo });
    return { antes, depois: ativo, alterado: antes !== ativo };
  });
}

const RE_USERNAME = /^[A-Za-z0-9_]{1,50}$/;
export async function alterarListaTeste(adminId: number, ip: string | null, entrada: { ids?: unknown; usernames?: unknown }, confirmoAbrirATodos: boolean): Promise<{ antes: number[]; depois: number[]; abertoATodos: boolean }> {
  const ids = entrada.ids === undefined ? [] : entrada.ids, nomes = entrada.usernames === undefined ? [] : entrada.usernames;
  if (!Array.isArray(ids) || !ids.every((x) => Number.isInteger(x) && (x as number) > 0)) throw new ErroPagamentos(400, "lista_invalida", "Os identificadores têm de ser números inteiros positivos.");
  if (!Array.isArray(nomes) || !nomes.every((x) => typeof x === "string" && RE_USERNAME.test(x.trim().replace(/^@/, "")))) throw new ErroPagamentos(400, "lista_invalida", "Os nomes de utilizador só podem ter letras, números e _.");
  const usernames = [...new Set((nomes as string[]).map((x) => x.trim().replace(/^@/, "").toLowerCase()))];
  const pedidos = [...new Set(ids as number[])];
  if (pedidos.length + usernames.length > MAX_LISTA_TESTE * 2) throw new ErroPagamentos(400, "lista_demasiado_grande", `A lista de teste tem no máximo ${MAX_LISTA_TESTE} utilizadores.`);
  const r = await db.transaction(async (tx) => {
    await bloquearAlteracoes(tx);
    const encontrados = pedidos.length || usernames.length
      ? await tx.select({ id: usersTable.id, username: usersTable.username }).from(usersTable)
          .where(sql`${usersTable.id} IN (${sql.join(pedidos.length ? pedidos : [0], sql`, `)}) OR lower(${usersTable.username}) IN (${sql.join(usernames.length ? usernames : [""], sql`, `)})`)
      : [];
    const achadosId = new Set(encontrados.map((u) => u.id)), achadosNome = new Set(encontrados.map((u) => u.username.toLowerCase()));
    const faltam = [...pedidos.filter((i) => !achadosId.has(i)).map(String), ...usernames.filter((n) => !achadosNome.has(n))];
    if (faltam.length) throw new ErroPagamentos(400, "utilizador_inexistente", `Não existem estes utilizadores: ${faltam.slice(0, 10).join(", ")}.`, { inexistentes: faltam.slice(0, 50) });
    const depois = [...achadosId].sort((a, b) => a - b);
    if (depois.length > MAX_LISTA_TESTE) throw new ErroPagamentos(400, "lista_demasiado_grande", `A lista de teste tem no máximo ${MAX_LISTA_TESTE} utilizadores.`);
    const antes = await lerIdsListaTeste(tx);
    // Lista vazia = «todos»: se a Sellorapay é o fornecedor ativo, esvaziá-la abre-a a todos e exige a confirmação explícita.
    const abertoATodos = depois.length === 0 && (await lerFornecedorAtivo(tx)) === "sellorapay";
    if (abertoATodos && !confirmoAbrirATodos) throw new ErroPagamentos(409, "confirmar_abrir_a_todos", "Esvaziar a lista de teste com a Sellorapay ativa abre-a a TODOS os utilizadores. Confirma de forma explícita que queres abrir a todos.");
    await gravarValor(tx, SELLORAPAY_UTILIZADORES_TESTE_KEY, depois, adminId);
    await auditar(tx, adminId, ip, ACAO_LISTA_TESTE, "platform", 0, { fornecedor: "sellorapay", antes, depois, abertoATodos });
    return { antes, depois, abertoATodos };
  });
  repoCacheSellorapay();
  return r;
}

// ── «A rever» ─────────────────────────────────────────────────────────────────────────────────────────
const MOTIVOS_TEXTO: Record<string, string> = {
  valor_diferente: "O valor pago no fornecedor não coincide com o nosso registo.",
  referencia_diferente: "A referência devolvida pelo fornecedor não coincide com a nossa.",
  id_externo_diferente: "O fornecedor tem um segundo pagamento para o mesmo carregamento.",
  conta_inativa: "A conta do utilizador está inativa (suspensa, encerrada ou banida).",
  livemode_falso: "O fornecedor não garante que o pagamento é real (não é «livemode»).",
  moeda_diferente: "A moeda do pagamento não é AOA.",
  resposta_incoerente: "A resposta do fornecedor à criação não coincidiu com o pedido.",
  // kursiPay (o motivo vem da auditoria «kursipay_revisao» ou do registo do evento de webhook)
  sem_id_registado: "A criação do pedido ficou ambígua e o id da kursiPay nunca foi registado (o pagamento existe na kursiPay).",
  pedido_desconhecido: "Pagamento confirmado na kursiPay sem nenhum pedido nosso que corresponda.",
  ambiente_diferente: "O pagamento não é do ambiente do servidor (por exemplo, é de testes).",
  id_diferente: "A kursiPay tem outro pagamento ligado ao mesmo carregamento.",
  sandbox_fora_da_lista: "Pagamento de testes de uma conta que não está na lista de testes.",
};
export const textoMotivo = (m: string | null): string => (m ? (MOTIVOS_TEXTO[m] ?? "Pagamento a rever manualmente.") : "Pagamento a rever manualmente.");
const NOTA_KURSIPAY = "Decidir pelo procedimento documentado (docs/deploy/kursipay.md).";

const MOTIVO_KURSIPAY_SQL = sql<string | null>`coalesce(
  (select a.details->>'motivo' from audit_log a where a.action = ${ACAO_REVISAO} and a.target_type = 'topup' and a.target_id = ${topupRequestsTable.id} order by a.id desc limit 1),
  (select regexp_replace(e.resultado, '^revisao_', '') from kursipay_eventos e where e.kursipay_pagamento_id = ${kursipayPagamentosTable.kursipayId} and e.resultado like 'revisao\_%' order by e.recebido_em desc limit 1))`;

export async function listarARever(page: number, limit: number) {
  const where = and(eq(topupRequestsTable.status, "revisao_manual"), inArray(topupRequestsTable.paymentMethod, [...FORNECEDORES]));
  const linhas = await db.select({
    id: topupRequestsTable.id, fornecedor: topupRequestsTable.paymentMethod, userId: topupRequestsTable.userId, username: usersTable.username, valor: topupRequestsTable.amount, referencia: topupRequestsTable.reference,
    criadoEm: topupRequestsTable.criadoEm, processadoEm: topupRequestsTable.processadoEm, motivo: pagamentosExternosTable.motivoRevisao, idExterno: pagamentosExternosTable.idExterno,
    motivoKursipay: MOTIVO_KURSIPAY_SQL, idKursipay: kursipayPagamentosTable.kursipayId,
  }).from(topupRequestsTable).innerJoin(usersTable, eq(topupRequestsTable.userId, usersTable.id)).leftJoin(pagamentosExternosTable, eq(pagamentosExternosTable.topupRequestId, topupRequestsTable.id))
    .leftJoin(kursipayPagamentosTable, eq(kursipayPagamentosTable.topupRequestId, topupRequestsTable.id))
    .where(where).orderBy(desc(topupRequestsTable.processadoEm), desc(topupRequestsTable.id)).limit(limit).offset((page - 1) * limit);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(topupRequestsTable).where(where);
  return { data: linhas.map((l) => { const motivo = l.fornecedor === "sellorapay" ? (l.motivo ?? null) : (l.motivoKursipay ?? null); return {
    id: l.id, fornecedor: l.fornecedor, userId: l.userId, username: l.username, valor: Number(l.valor), referencia: l.referencia, motivo,
    motivoTexto: textoMotivo(motivo), idExterno: l.fornecedor === "sellorapay" ? (l.idExterno ?? null) : (l.idKursipay ?? null),
    criadoEm: l.criadoEm.toISOString(), emRevisaoDesde: l.processadoEm?.toISOString() ?? null,
    podeDecidir: true, nota: null,
  }; }), total: n, page, limit, hasMore: (page - 1) * limit + linhas.length < n };
}

interface Registo { id: number; userId: number; username: string; contaAtiva: boolean; valor: number; referencia: string; status: string; fornecedor: string; criadoEm: Date; processadoEm: Date | null;
  idExterno: string | null; motivo: string | null; estadoLocal: string | null; feeCentimos: number | null; netCentimos: number | null; feePercent: string | null; valorCentimos: number | null }
async function lerRegisto(q: Q, topupId: number): Promise<Registo | null> {
  const [r] = await q.select({
    id: topupRequestsTable.id, userId: topupRequestsTable.userId, username: usersTable.username, contaAtiva: usersTable.ativo, valor: topupRequestsTable.amount, referencia: topupRequestsTable.reference,
    status: topupRequestsTable.status, fornecedor: topupRequestsTable.paymentMethod, criadoEm: topupRequestsTable.criadoEm, processadoEm: topupRequestsTable.processadoEm,
    idExterno: pagamentosExternosTable.idExterno, motivo: pagamentosExternosTable.motivoRevisao, estadoLocal: pagamentosExternosTable.estado, feeCentimos: pagamentosExternosTable.feeCentimos,
    netCentimos: pagamentosExternosTable.netCentimos, feePercent: pagamentosExternosTable.feePercent, valorCentimos: pagamentosExternosTable.valorCentimos,
  }).from(topupRequestsTable).innerJoin(usersTable, eq(topupRequestsTable.userId, usersTable.id)).leftJoin(pagamentosExternosTable, eq(pagamentosExternosTable.topupRequestId, topupRequestsTable.id))
    .where(eq(topupRequestsTable.id, topupId)).limit(1);
  return r ? { ...r, valor: Number(r.valor) } : null;
}

export type ConsultaFornecedor = { ok: true; pagamento: PagamentoSellorapay } | { ok: false; codigo: string; mensagem: string };
/** Consulta de LEITURA ao fornecedor (GET /payments/{id}; sem id gravado, GET por referência e só se houver exatamente um). */
export async function consultarSellorapay(reg: Pick<Registo, "idExterno" | "referencia">): Promise<ConsultaFornecedor> {
  const cfg = lerConfigSellorapay();
  if (!cfg) return { ok: false, codigo: "sem_configuracao", mensagem: "Faltam a chave e/ou o segredo do webhook da Sellorapay no servidor." };
  try {
    if (reg.idExterno) return { ok: true, pagamento: await obterPagamentoSellorapay(cfg, reg.idExterno, { timeoutMs: 10_000 }) };
    const lista = await listarPagamentosPorReferencia(cfg, reg.referencia);
    if (lista.length === 1) return { ok: true, pagamento: lista[0]! };
    return { ok: false, codigo: lista.length === 0 ? "sem_pagamento" : "varios_pagamentos", mensagem: lista.length === 0 ? "A Sellorapay não tem nenhum pagamento com a nossa referência." : "A Sellorapay tem vários pagamentos com a nossa referência: confirma no painel da Sellorapay." };
  } catch (e) {
    const k = e instanceof SellorapayErro ? e : null;
    return { ok: false, codigo: "consulta_falhou", mensagem: k?.tipo === "http" && k.http === 404 ? "A Sellorapay não encontrou este pagamento." : "Não foi possível consultar a Sellorapay agora. Tenta de novo dentro de instantes." };
  }
}

export interface Diferenca { campo: string; nosso: string | number | null; fornecedor: string | number | boolean | null; igual: boolean | null }
export function compararComFornecedor(reg: Registo, p: PagamentoSellorapay) {
  const n = normalizarSellorapay(p);
  const nossoValor = reg.valor;
  const diferencas: Diferenca[] = [
    { campo: "Estado", nosso: reg.estadoLocal, fornecedor: n.estado, igual: null },
    { campo: "Valor (Kz)", nosso: nossoValor, fornecedor: n.valor, igual: n.valor === nossoValor },
    { campo: "Referência", nosso: reg.referencia, fornecedor: n.referencia, igual: n.referencia === reg.referencia },
    { campo: "Pagamento real (livemode)", nosso: null, fornecedor: n.livemode ?? null, igual: n.livemode === undefined ? null : n.livemode === true },
    { campo: "Moeda", nosso: "AOA", fornecedor: n.moeda ?? null, igual: n.moeda === undefined ? null : n.moeda === "AOA" },
    { campo: "Identificador no fornecedor", nosso: reg.idExterno, fornecedor: n.idExterno, igual: reg.idExterno === null ? null : reg.idExterno === n.idExterno },
  ];
  return { diferencas, fornecedor: { estado: n.estado, valor: n.valor, referencia: n.referencia, moeda: n.moeda ?? null, livemode: n.livemode ?? null, metodo: p.method, fee: n.fee ?? null, net: n.net ?? null, feePercent: n.feePercent ?? null } };
}

export async function detalheARever(topupId: number) {
  if ((await fornecedorDoPedido(topupId)) === "kursipay") return detalheKursipay(topupId);
  const reg = await lerRegisto(db, topupId);
  if (!reg || !(FORNECEDORES as readonly string[]).includes(reg.fornecedor)) return null;
  const nosso = { id: reg.id, fornecedor: reg.fornecedor, userId: reg.userId, username: reg.username, contaAtiva: reg.contaAtiva, valor: reg.valor, referencia: reg.referencia, status: reg.status, estadoLocal: reg.estadoLocal,
    motivo: reg.fornecedor === "sellorapay" ? reg.motivo : null, motivoTexto: reg.fornecedor === "sellorapay" ? textoMotivo(reg.motivo) : "Pagamento a rever manualmente.", idExterno: reg.idExterno,
    criadoEm: reg.criadoEm.toISOString(), emRevisaoDesde: reg.processadoEm?.toISOString() ?? null };
  if (reg.fornecedor !== "sellorapay") return { nosso, podeDecidir: false, nota: NOTA_KURSIPAY, consulta: null };
  const c = await consultarSellorapay(reg);
  const decidivel = reg.status === "revisao_manual";
  if (!c.ok) return { nosso, podeDecidir: decidivel, nota: null, consulta: { ok: false as const, codigo: c.codigo, mensagem: c.mensagem }, podeCreditar: false, motivoNaoCreditar: c.mensagem };
  const cmp = compararComFornecedor(reg, c.pagamento);
  return { nosso, podeDecidir: decidivel, nota: null, consulta: { ok: true as const, ...cmp }, ...avaliarCredito(reg, c.pagamento) };
}

/** A regra de «Creditar»: o fornecedor diz «completed», com o MESMO valor, a MESMA referência, livemode ≠ false, moeda AOA e (se houver) o mesmo id do que está ligado ao carregamento. */
export function avaliarCredito(reg: Pick<Registo, "valor" | "referencia" | "idExterno" | "status">, p: PagamentoSellorapay): { podeCreditar: boolean; motivoNaoCreditar: string | null } {
  const n = normalizarSellorapay(p);
  const nao = (m: string) => ({ podeCreditar: false, motivoNaoCreditar: m });
  if (reg.status !== "revisao_manual") return nao("Este carregamento já não está em revisão.");
  if (n.estado !== "completed") return nao("A Sellorapay não confirma o pagamento como pago (estado atual: " + n.estado + ").");
  if (n.livemode === false) return nao("A Sellorapay diz que não é um pagamento real.");
  if (n.moeda !== undefined && n.moeda !== "AOA") return nao("A moeda do pagamento não é AOA.");
  if (n.referencia !== reg.referencia) return nao("A referência devolvida pela Sellorapay não coincide com a nossa.");
  if (n.valor !== reg.valor) return nao(`O valor pago na Sellorapay (${n.valor.toLocaleString("pt-PT")} Kz) não coincide com o do carregamento (${reg.valor.toLocaleString("pt-PT")} Kz): trata-se à mão (ajuste de saldo auditado).`);
  if (reg.idExterno !== null && reg.idExterno !== n.idExterno) return nao("O pagamento da Sellorapay não é o que está ligado a este carregamento.");
  return { podeCreditar: true, motivoNaoCreditar: null };
}

const validarJustificacao = (j: unknown): string => {
  const t = typeof j === "string" ? j.trim() : "";
  if (t.length < JUSTIFICACAO_MIN || t.length > JUSTIFICACAO_MAX) throw new ErroPagamentos(400, "justificacao_invalida", `Indica a justificação (${JUSTIFICACAO_MIN} a ${JUSTIFICACAO_MAX} caracteres).`);
  return t;
};
const kz = (v: number): string => `${v.toLocaleString("pt-PT")} Kz`;

async function verificarElegivel(topupId: number, adminId: number): Promise<Registo> {
  const reg = await lerRegisto(db, topupId);
  if (!reg || reg.fornecedor !== "sellorapay") throw new ErroPagamentos(404, "nao_encontrado", "Carregamento não encontrado ou não é da Sellorapay (os da kursiPay só se leem aqui).");
  if (reg.userId === adminId) throw new ErroPagamentos(403, "proprio_pedido", "Não podes decidir o teu próprio carregamento.");
  if (reg.status !== "revisao_manual") throw new ErroPagamentos(409, "ja_tratado", "Este carregamento já não está em revisão (já foi tratado).");
  return reg;
}

/** «Creditar»: volta a consultar a Sellorapay (só avança com «completed» e dados coincidentes) e credita UMA vez pela reclamação atómica. */
export async function creditarRevisao(adminId: number, ip: string | null, topupId: number, justificacao: unknown) {
  const texto = validarJustificacao(justificacao);
  if ((await fornecedorDoPedido(topupId)) === "kursipay") return creditarRevisaoKursipay(adminId, ip, topupId, texto);
  const reg = await verificarElegivel(topupId, adminId);
  const c = await consultarSellorapay(reg);
  if (!c.ok) throw new ErroPagamentos(502, "consulta_falhou", c.mensagem);
  const av = avaliarCredito(reg, c.pagamento);
  if (!av.podeCreditar) throw new ErroPagamentos(409, "nao_confirmado", av.motivoNaoCreditar ?? "A Sellorapay não confirma este pagamento.");
  const n = normalizarSellorapay(c.pagamento);
  return db.transaction(async (tx) => {
    const credito = await creditarCarregamento(tx, { topupId, estadosEmCurso: ["revisao_manual"], notaCreditado: `Creditado após revisão manual (${texto.slice(0, 200)}).`, notaContaInativa: "Conta inativa: NÃO creditado. Tratar manualmente." });
    if (credito.estado === "ja_processado") throw new ErroPagamentos(409, "ja_tratado", "Este carregamento já foi tratado por outra via (não foi creditado outra vez).");
    if (credito.estado === "revisao_manual") throw new ErroPagamentos(409, "conta_inativa", "A conta do utilizador está inativa: reativa-a antes de creditar.");
    const agora = new Date();
    await tx.update(pagamentosExternosTable).set({ estado: "completed", estadoFornecedor: "completed", idExterno: n.idExterno, pagoEm: agora, atualizadoEm: agora,
      feeCentimos: n.fee === undefined ? null : Math.round(n.fee * 100), netCentimos: n.net === undefined ? null : Math.round(n.net * 100), feePercent: n.feePercent === undefined ? null : n.feePercent.toFixed(2) })
      .where(and(eq(pagamentosExternosTable.topupRequestId, topupId), sql`(${pagamentosExternosTable.idExterno} IS NULL OR ${pagamentosExternosTable.idExterno} = ${n.idExterno})`));
    await auditar(tx, adminId, ip, ACAO_CREDITAR, "topup", topupId, { fornecedor: "sellorapay", idExterno: n.idExterno, valor: credito.valor, userId: credito.userId, motivoRevisao: reg.motivo, justificacao: texto,
      before: { saldo: credito.saldoAntes }, after: { saldo: credito.saldoDepois } });
    await notificarSistema(tx, credito.userId, `O teu carregamento de ${kz(credito.valor)} foi creditado. O saldo já está na tua carteira.`);
    return { creditado: true as const, topupId, valor: credito.valor, saldoAntes: credito.saldoAntes, saldoDepois: credito.saldoDepois };
  });
}

/** «Rejeitar»: só para itens ainda em revisão (nunca desfaz um crédito já feito). */
export async function rejeitarRevisao(adminId: number, ip: string | null, topupId: number, justificacao: unknown) {
  const texto = validarJustificacao(justificacao);
  if ((await fornecedorDoPedido(topupId)) === "kursipay") return rejeitarRevisaoKursipay(adminId, ip, topupId, texto);
  await verificarElegivel(topupId, adminId);
  return db.transaction(async (tx) => {
    const [pedido] = await tx.select({ userId: topupRequestsTable.userId, amount: topupRequestsTable.amount }).from(topupRequestsTable).where(eq(topupRequestsTable.id, topupId)).for("update").limit(1);
    const [r] = await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoPor: adminId, processadoEm: new Date(), notas: `Rejeitado após revisão manual: ${texto.slice(0, 300)}` })
      .where(and(eq(topupRequestsTable.id, topupId), eq(topupRequestsTable.status, "revisao_manual"), eq(topupRequestsTable.paymentMethod, "sellorapay"))).returning({ userId: topupRequestsTable.userId, amount: topupRequestsTable.amount });
    if (!r || !pedido) throw new ErroPagamentos(409, "ja_tratado", "Este carregamento já foi tratado (nada foi alterado).");
    await auditar(tx, adminId, ip, ACAO_REJEITAR, "topup", topupId, { fornecedor: "sellorapay", valor: Number(r.amount), userId: r.userId, justificacao: texto });
    await notificarSistema(tx, r.userId, `O teu pedido de carregamento de ${kz(Number(r.amount))} foi analisado e não foi creditado.`);
    return { rejeitado: true as const, topupId };
  });
}

// ── «A rever» da kursiPay (PR 12) ─────────────────────────────────────────────────────────────────────────────────
// Mesmo padrão da Sellorapay: só o superadmin decide, com justificação; «Creditar» reconfirma por GET que está pago e credita UMA vez pela reclamação atómica; «Rejeitar» é decisão final.
// O motivo da revisão vem da auditoria (não há coluna: sem migração).
async function fornecedorDoPedido(topupId: number): Promise<string | null> {
  const [r] = await db.select({ f: topupRequestsTable.paymentMethod }).from(topupRequestsTable).where(eq(topupRequestsTable.id, topupId)).limit(1);
  return r?.f ?? null;
}

interface RegistoKp { id: number; userId: number; username: string; contaAtiva: boolean; valor: number; referencia: string; status: string; criadoEm: Date; processadoEm: Date | null;
  kursipayId: string | null; estadoLocal: string; valorCentimos: number; ambiente: string; modo: string; metodo: string | null }
async function lerRegistoKursipay(q: Q, topupId: number): Promise<RegistoKp | null> {
  const [r] = await q.select({ id: topupRequestsTable.id, userId: topupRequestsTable.userId, username: usersTable.username, contaAtiva: usersTable.ativo, valor: topupRequestsTable.amount, referencia: topupRequestsTable.reference,
    status: topupRequestsTable.status, criadoEm: topupRequestsTable.criadoEm, processadoEm: topupRequestsTable.processadoEm, kursipayId: kursipayPagamentosTable.kursipayId, estadoLocal: sql<string>`coalesce(${kursipayPagamentosTable.estado}, 'sem_registo')`,
    valorCentimos: sql<number>`coalesce(${kursipayPagamentosTable.valorCentimos}, round(${topupRequestsTable.amount} * 100))::bigint`, ambiente: sql<string>`coalesce(${kursipayPagamentosTable.ambiente}, 'production')`, modo: sql<string>`coalesce(${kursipayPagamentosTable.modo}, 'hospedado')`, metodo: kursipayPagamentosTable.metodo })
    .from(topupRequestsTable).innerJoin(usersTable, eq(topupRequestsTable.userId, usersTable.id)).leftJoin(kursipayPagamentosTable, eq(kursipayPagamentosTable.topupRequestId, topupRequestsTable.id))
    .where(and(eq(topupRequestsTable.id, topupId), eq(topupRequestsTable.paymentMethod, "kursipay"))).limit(1);
  return r ? { ...r, valor: Number(r.valor), valorCentimos: Number(r.valorCentimos) } : null;
}
async function motivoKursipay(topupId: number, kursipayId: string | null): Promise<string | null> {
  const [a] = await db.select({ m: sql<string | null>`details->>'motivo'` }).from(auditLogTable).where(and(eq(auditLogTable.action, ACAO_REVISAO), eq(auditLogTable.targetType, "topup"), eq(auditLogTable.targetId, topupId))).orderBy(desc(auditLogTable.id)).limit(1);
  if (a?.m) return a.m;
  if (!kursipayId) return null;
  const [e] = await db.select({ r: kursipayEventosTable.resultado }).from(kursipayEventosTable).where(and(eq(kursipayEventosTable.kursipayPagamentoId, kursipayId), sql`${kursipayEventosTable.resultado} like 'revisao\_%'`)).orderBy(desc(kursipayEventosTable.recebidoEm)).limit(1);
  return e ? e.r.replace(/^revisao_/, "") : null;
}

export type ConsultaKursipay = { ok: true; pagamento: PagamentoKursipay } | { ok: false; codigo: string; mensagem: string };
/** Consulta de LEITURA à kursiPay: GET /payments/{id}; sem id gravado, procura pela nossa referência nos pagamentos mais recentes. */
export async function consultarKursipay(reg: Pick<RegistoKp, "kursipayId" | "referencia" | "criadoEm">): Promise<ConsultaKursipay> {
  const cfg = lerConfigKursipay();
  if (!cfg) return { ok: false, codigo: "sem_configuracao", mensagem: "Faltam a chave e/ou o segredo do webhook da kursiPay no servidor." };
  try {
    if (reg.kursipayId) return { ok: true, pagamento: await obterPagamentoKursipay(cfg, reg.kursipayId) };
    const p = await procurarKursipayPorReferencia(cfg, reg.referencia, reg.criadoEm);
    return p ? { ok: true, pagamento: p } : { ok: false, codigo: "sem_pagamento", mensagem: "A kursiPay não tem nenhum pagamento com a nossa referência (nas páginas mais recentes)." };
  } catch (e) {
    const k = e instanceof KursipayErro ? e : null;
    return { ok: false, codigo: "consulta_falhou", mensagem: k?.http === 404 ? "A kursiPay não encontrou este pagamento." : "Não foi possível consultar a kursiPay agora. Tenta de novo dentro de instantes." };
  }
}

/** A regra de «Creditar» na kursiPay: «paid», MESMA referência, MESMO valor, moeda AOA, ambiente de PRODUÇÃO (o do servidor) e (se houver) o mesmo id ligado ao carregamento. */
export function avaliarCreditoKursipay(reg: Pick<RegistoKp, "valor" | "referencia" | "kursipayId" | "status" | "valorCentimos">, p: PagamentoKursipay, ambienteServidor: string): { podeCreditar: boolean; motivoNaoCreditar: string | null } {
  const nao = (m: string) => ({ podeCreditar: false, motivoNaoCreditar: m });
  if (reg.status !== "revisao_manual") return nao("Este carregamento já não está em revisão.");
  if (p.status !== "paid") return nao(`A kursiPay não confirma o pagamento como pago (estado atual: ${p.status}).`);
  if (p.environment !== ambienteServidor) return nao(`O pagamento é do ambiente «${p.environment}» e o servidor está em «${ambienteServidor}»: não se credita.`);
  if (ambienteServidor !== "production") return nao("O ambiente não é de produção: não se credita dinheiro de testes por esta via.");
  if (p.amount.currency !== "AOA") return nao("A moeda do pagamento não é AOA.");
  if (p.externalReference !== reg.referencia) return nao("A referência devolvida pela kursiPay não coincide com a nossa.");
  if (p.amount.amount !== reg.valorCentimos) return nao(`O valor pago na kursiPay (${(p.amount.amount / 100).toLocaleString("pt-PT")} Kz) não coincide com o do carregamento (${reg.valor.toLocaleString("pt-PT")} Kz): trata-se à mão (ajuste de saldo auditado).`);
  if (reg.kursipayId !== null && reg.kursipayId !== p.id) return nao("O pagamento da kursiPay não é o que está ligado a este carregamento.");
  return { podeCreditar: true, motivoNaoCreditar: null };
}

async function detalheKursipay(topupId: number) {
  const reg = await lerRegistoKursipay(db, topupId);
  if (!reg) return null;
  const motivo = await motivoKursipay(topupId, reg.kursipayId);
  const nosso = { id: reg.id, fornecedor: "kursipay", userId: reg.userId, username: reg.username, contaAtiva: reg.contaAtiva, valor: reg.valor, referencia: reg.referencia, status: reg.status, estadoLocal: reg.estadoLocal,
    motivo, motivoTexto: textoMotivo(motivo), idExterno: reg.kursipayId, criadoEm: reg.criadoEm.toISOString(), emRevisaoDesde: reg.processadoEm?.toISOString() ?? null };
  const decidivel = reg.status === "revisao_manual";
  const c = await consultarKursipay(reg);
  if (!c.ok) return { nosso, podeDecidir: decidivel, nota: null, consulta: { ok: false as const, codigo: c.codigo, mensagem: c.mensagem }, podeCreditar: false, motivoNaoCreditar: c.mensagem };
  const p = c.pagamento, cfg = lerConfigKursipay();
  const diferencas: Diferenca[] = [
    { campo: "Estado", nosso: reg.estadoLocal, fornecedor: p.status, igual: null },
    { campo: "Valor (Kz)", nosso: reg.valor, fornecedor: p.amount.amount / 100, igual: p.amount.amount === reg.valorCentimos },
    { campo: "Referência", nosso: reg.referencia, fornecedor: p.externalReference ?? null, igual: p.externalReference === reg.referencia },
    { campo: "Ambiente", nosso: cfg?.ambiente ?? reg.ambiente, fornecedor: p.environment, igual: p.environment === (cfg?.ambiente ?? reg.ambiente) },
    { campo: "Moeda", nosso: "AOA", fornecedor: p.amount.currency, igual: p.amount.currency === "AOA" },
    { campo: "Identificador no fornecedor", nosso: reg.kursipayId, fornecedor: p.id, igual: reg.kursipayId === null ? null : reg.kursipayId === p.id },
  ];
  const fee = lerComissaoKursipay(p);
  return { nosso, podeDecidir: decidivel, nota: null,
    consulta: { ok: true as const, diferencas, fornecedor: { estado: p.status, valor: p.amount.amount / 100, referencia: p.externalReference ?? null, moeda: p.amount.currency, livemode: p.environment === "production", metodo: p.method ?? null,
      fee: fee.taxaFee === null ? null : Number(fee.taxaFee), net: fee.valorNet === null ? null : Number(fee.valorNet), feePercent: fee.taxaPercent === null ? null : Number(fee.taxaPercent) } },
    ...avaliarCreditoKursipay(reg, p, cfg?.ambiente ?? reg.ambiente) };
}

async function verificarElegivelKursipay(topupId: number, adminId: number): Promise<RegistoKp> {
  const reg = await lerRegistoKursipay(db, topupId);
  if (!reg) throw new ErroPagamentos(404, "nao_encontrado", "Carregamento não encontrado ou não é da kursiPay.");
  if (reg.userId === adminId) throw new ErroPagamentos(403, "proprio_pedido", "Não podes decidir o teu próprio carregamento.");
  if (reg.status !== "revisao_manual") throw new ErroPagamentos(409, "ja_tratado", "Este carregamento já não está em revisão (já foi tratado).");
  return reg;
}

/** «Creditar» (kursiPay): reconfirma por GET (só avança com «paid» e dados coincidentes, em produção) e credita UMA vez (reclamação atómica; duplo clique e corrida com o webhook seguros). */
async function creditarRevisaoKursipay(adminId: number, ip: string | null, topupId: number, texto: string) {
  const reg = await verificarElegivelKursipay(topupId, adminId);
  const cfg = lerConfigKursipay();
  if (!cfg) throw new ErroPagamentos(503, "sem_configuracao", "Faltam a chave e/ou o segredo do webhook da kursiPay no servidor.");
  const c = await consultarKursipay(reg);
  if (!c.ok) throw new ErroPagamentos(502, "consulta_falhou", c.mensagem);
  const av = avaliarCreditoKursipay(reg, c.pagamento, cfg.ambiente);
  if (!av.podeCreditar) throw new ErroPagamentos(409, "nao_confirmado", av.motivoNaoCreditar ?? "A kursiPay não confirma este pagamento.");
  const p = c.pagamento, taxa = lerComissaoKursipay(p), motivo = await motivoKursipay(topupId, reg.kursipayId);
  return db.transaction(async (tx) => {
    const credito = await creditarCarregamento(tx, { topupId, estadosEmCurso: ["revisao_manual"], notaCreditado: `Creditado após revisão manual (${texto.slice(0, 200)}).`, notaContaInativa: "Conta inativa: NÃO creditado. Tratar manualmente." });
    if (credito.estado === "ja_processado") throw new ErroPagamentos(409, "ja_tratado", "Este carregamento já foi tratado por outra via (não foi creditado outra vez).");
    if (credito.estado === "revisao_manual") throw new ErroPagamentos(409, "conta_inativa", "A conta do utilizador está inativa: reativa-a antes de creditar.");
    const agora = new Date();
    await tx.update(kursipayPagamentosTable).set({ estado: "paid", kursipayId: p.id, pagoEm: agora, atualizadoEm: agora }).where(and(eq(kursipayPagamentosTable.topupRequestId, topupId), sql`(${kursipayPagamentosTable.kursipayId} IS NULL OR ${kursipayPagamentosTable.kursipayId} = ${p.id})`));
    await tx.update(topupRequestsTable).set({ fornecedor: "kursipay", ...(taxa.taxaFee !== null ? { taxaFee: taxa.taxaFee } : {}), ...(taxa.valorNet !== null ? { valorNet: taxa.valorNet } : {}), ...(taxa.taxaPercent !== null ? { taxaPercent: taxa.taxaPercent } : {}) }).where(eq(topupRequestsTable.id, topupId));
    await auditar(tx, adminId, ip, ACAO_CREDITAR, "topup", topupId, { fornecedor: "kursipay", idExterno: p.id, valor: credito.valor, userId: credito.userId, motivoRevisao: motivo, justificacao: texto,
      before: { saldo: credito.saldoAntes }, after: { saldo: credito.saldoDepois } });
    await notificarSistema(tx, credito.userId, `O teu carregamento de ${kz(credito.valor)} foi creditado. O saldo já está na tua carteira.`);
    return { creditado: true as const, topupId, valor: credito.valor, saldoAntes: credito.saldoAntes, saldoDepois: credito.saldoDepois };
  });
}

/** «Rejeitar» (kursiPay): só para itens ainda em revisão; decisão FINAL (o pagamento fica «rejeitado_admin»: nem o webhook nem o varredor o voltam a creditar). Nunca desfaz um crédito. */
async function rejeitarRevisaoKursipay(adminId: number, ip: string | null, topupId: number, texto: string) {
  await verificarElegivelKursipay(topupId, adminId);
  return db.transaction(async (tx) => {
    await tx.select({ id: topupRequestsTable.id }).from(topupRequestsTable).where(eq(topupRequestsTable.id, topupId)).for("update");
    const [r] = await tx.update(topupRequestsTable).set({ status: "rejeitado", processadoPor: adminId, processadoEm: new Date(), notas: `Rejeitado após revisão manual: ${texto.slice(0, 300)}` })
      .where(and(eq(topupRequestsTable.id, topupId), eq(topupRequestsTable.status, "revisao_manual"), eq(topupRequestsTable.paymentMethod, "kursipay"))).returning({ userId: topupRequestsTable.userId, amount: topupRequestsTable.amount });
    if (!r) throw new ErroPagamentos(409, "ja_tratado", "Este carregamento já foi tratado (nada foi alterado).");
    await tx.update(kursipayPagamentosTable).set({ estado: ESTADO_REJEITADO_ADMIN, atualizadoEm: new Date() }).where(eq(kursipayPagamentosTable.topupRequestId, topupId));
    await auditar(tx, adminId, ip, ACAO_REJEITAR, "topup", topupId, { fornecedor: "kursipay", valor: Number(r.amount), userId: r.userId, justificacao: texto });
    await notificarSistema(tx, r.userId, `O teu pedido de carregamento de ${kz(Number(r.amount))} foi analisado e não foi creditado.`);
    return { rejeitado: true as const, topupId };
  });
}

export { ehFornecedor };
