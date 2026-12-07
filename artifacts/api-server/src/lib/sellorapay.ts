/**
 * Sellorapay (gateway de pagamento direto: Multicaixa Express e Referência Multicaixa): configuração, cliente HTTP e verificação do webhook. SÓ ENTRADAS: nunca há reembolsos (a API não os tem).
 * A Sellorapay NÃO tem ambiente de testes: cada pagamento criado é DINHEIRO REAL. Por isso:
 *  • variáveis (só no ambiente da API, nunca no repositório nem em registos): SELLORAPAY_SECRET_KEY (sk_live_…) e SELLORAPAY_WEBHOOK_SECRET (whsec_…). Sem elas (ou inválidas) as rotas respondem 503;
 *  • a base da API só pode ser a oficial (https://api.sellorapay.com) ou, para testes, um servidor LOCAL (SELLORAPAY_API_BASE: 127.0.0.1 ou localhost); qualquer outro host é ignorado e usa-se a oficial;
 *  • com NODE_ENV=test o host oficial é RECUSADO (a configuração fica inválida): nenhum teste pode falar com a Sellorapay real.
 * Nada aqui regista chaves, telefones, corpos de pedido ou de resposta nem cabeçalhos de autorização: os erros só levam códigos e estados HTTP.
 *
 * CONTRATO (documentação da Sellorapay): valores em Kwanzas INTEIROS (amount, fee, net; 15000 = 15.000 Kz) e moeda «AOA»; o nosso modelo usa cêntimos, por isso a conversão (×100) faz-se UMA vez, em lib/pagamentos/valores.ts,
 * a partir dos valores normalizados em Kz. payment.reference é a NOSSA referência (XCL-…); a referência para pagar no ATM é next_action.reference (outra coisa, só para mostrar). Erros: { error: { code, message, fields? } }.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface ConfigSellorapay { chave: string; segredoWebhook: string; apiBase: string }

const API_OFICIAL = "https://api.sellorapay.com/api/gateway/v1";
export const TEMPO_CRIAR_EXPRESS_MS = 35_000;
export const TEMPO_PADRAO_MS = 15_000;
export const IDADE_MAX_ASSINATURA_S = 300;
export const FUTURO_TOLERADO_S = 5;

const RE_CHAVE = /^sk_live_[A-Za-z0-9_-]{16,}$/;
const RE_SEGREDO = /^whsec_[A-Za-z0-9_-]{16,}$/;
type Ambiente = Record<string, string | undefined>;

/** A base da API: a oficial ou um servidor LOCAL de testes (nunca um host arbitrário a quem se enviava a chave). */
function apiBaseDe(env: Ambiente): string {
  const bruto = (env.SELLORAPAY_API_BASE ?? "").trim().replace(/\/+$/, "");
  if (!bruto) return API_OFICIAL;
  if (/^https:\/\/api\.sellorapay\.com(\/api\/gateway\/v1)?$/.test(bruto)) return bruto.endsWith("/v1") ? bruto : API_OFICIAL;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d{2,5})?(\/api\/gateway\/v1)?$/.test(bruto)) return bruto.endsWith("/v1") ? bruto : `${bruto}/api/gateway/v1`;
  return API_OFICIAL;
}
const ehOficial = (base: string): boolean => base.startsWith("https://api.sellorapay.com");

/** A configuração válida, ou null (então as rotas respondem 503). Com NODE_ENV=test o host oficial é recusado. */
export function lerConfigSellorapay(env: Ambiente = process.env): ConfigSellorapay | null {
  const chave = env.SELLORAPAY_SECRET_KEY?.trim() ?? "", segredoWebhook = env.SELLORAPAY_WEBHOOK_SECRET?.trim() ?? "";
  if (!RE_CHAVE.test(chave) || !RE_SEGREDO.test(segredoWebhook)) return null;
  const apiBase = apiBaseDe(env);
  if (env.NODE_ENV === "test" && ehOficial(apiBase)) return null;
  return { chave, segredoWebhook, apiBase };
}
export const sellorapayDisponivel = (env: Ambiente = process.env): boolean => lerConfigSellorapay(env) !== null;

/** Aviso de arranque (só NOMES das variáveis, nunca valores). null = tudo bem. */
export function avisoConfigSellorapay(env: Ambiente = process.env): string | null {
  if (lerConfigSellorapay(env)) return null;
  const faltam: string[] = [];
  if (!RE_CHAVE.test(env.SELLORAPAY_SECRET_KEY?.trim() ?? "")) faltam.push("SELLORAPAY_SECRET_KEY");
  if (!RE_SEGREDO.test(env.SELLORAPAY_WEBHOOK_SECRET?.trim() ?? "")) faltam.push("SELLORAPAY_WEBHOOK_SECRET");
  if (faltam.length === 0 && env.NODE_ENV === "test") return "Sellorapay indisponível: com NODE_ENV=test o host oficial é recusado (use SELLORAPAY_API_BASE com um servidor local).";
  return `Sellorapay indisponível: ${faltam.join(" e ")} em falta ou inválida(s) (chave sk_live_…; segredo do webhook whsec_…): as rotas da Sellorapay respondem 503 e o resto da API funciona.`;
}

// ── Assinatura do webhook ────────────────────────────────────────────────────────────────────────
/**
 * X-Sellorapay-Signature: «t=<segundos Unix>,v1=<HMAC-SHA256 em hexadecimal de "<t>.<corpo exato>">». Verificação RÍGIDA: exatamente estas duas partes, t só dígitos, v1 hexadecimal de 64 caracteres,
 * comparação em tempo constante, carimbo com no máximo 300 s e nunca no futuro (além de 5 s de tolerância de relógio).
 */
export function verificarAssinaturaSellorapay(corpoCru: Buffer, cabecalho: unknown, segredo: string, agoraMs: number = Date.now()): boolean {
  if (typeof cabecalho !== "string" || cabecalho.length > 200 || !Buffer.isBuffer(corpoCru)) return false;
  const partes = cabecalho.split(",");
  if (partes.length !== 2) return false;
  let t: string | null = null, v1: string | null = null;
  for (const p of partes) {
    const m = /^(t|v1)=(.*)$/.exec(p);
    if (!m) return false;
    if (m[1] === "t") { if (t !== null) return false; t = m[2]; } else { if (v1 !== null) return false; v1 = m[2]; }
  }
  if (t === null || v1 === null || !/^\d{1,12}$/.test(t) || !/^[0-9a-fA-F]{64}$/.test(v1)) return false;
  const agoraS = Math.floor(agoraMs / 1000), ts = Number(t);
  if (agoraS - ts > IDADE_MAX_ASSINATURA_S || ts - agoraS > FUTURO_TOLERADO_S) return false;
  const esperado = createHmac("sha256", segredo).update(`${t}.`).update(corpoCru).digest();
  const recebido = Buffer.from(v1, "hex");
  return recebido.length === esperado.length && timingSafeEqual(recebido, esperado);
}

// ── Erros ────────────────────────────────────────────────────────────────────────────────────────
export type TipoErroSellorapay = "rede" | "timeout" | "http" | "resposta_invalida";
export class SellorapayErro extends Error {
  /** `http` = estado HTTP devolvido (0 = sem resposta); `codigo` só um código curto (nunca texto do corpo). */
  constructor(public readonly tipo: TipoErroSellorapay, public readonly http: number, public readonly codigo: string, public readonly retryAfterS?: number) { super(`Sellorapay: ${tipo}/${http}/${codigo}`); this.name = "SellorapayErro"; }
  /** Nada indica que o fornecedor tenha criado alguma coisa (recusa clara do pedido): 400, 401, 403, 404, 422 e semelhantes (não 409, não 429, não 5xx). */
  get recusaDefinitiva(): boolean { return this.tipo === "http" && this.http >= 400 && this.http < 500 && this.http !== 409 && this.http !== 429; }
  /** 403 gateway_disabled | account_not_authorized | integration_suspended (e 401): a conta/integração não pode criar pagamentos: mensagem neutra ao utilizador e alerta aos administradores. */
  get contaIndisponivel(): boolean { return this.tipo === "http" && (this.http === 401 || this.http === 403); }
  /** 409 idempotency_conflict: também significa «pedido igual ainda em processamento»: NUNCA é uma falha; fica «em verificação». */
  get conflito(): boolean { return this.tipo === "http" && this.http === 409; }
  get limite(): boolean { return this.tipo === "http" && this.http === 429; }
  /** O resultado é desconhecido: o fornecedor pode ter criado o pagamento (rede, timeout, 5xx, 2xx ilegível, conflito de idempotência). */
  get emDuvida(): boolean { return !this.recusaDefinitiva && !this.limite; }
}

// ── Cliente HTTP ───────────────────────────────────────────────────────────────────────────────────
interface OpcPedido { corpo?: unknown; idempotencyKey?: string; timeoutMs?: number; repetir?: boolean; /** false = um timeout nunca se repete (a criação já esperou muito; o resultado fica «em dúvida») */ repetirTimeout?: boolean }
const dorme = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * No máximo UMA repetição, só em falha de rede/5xx, e SEMPRE com o mesmo corpo e a mesma Idempotency-Key. Um timeout NÃO se repete quando o pedido já esperou muito (criação do Express): o
 * resultado fica «em dúvida» e é o varredor que o resolve. 429: nunca se repete aqui (respeita-se o Retry-After lá em cima).
 */
async function pedir(cfg: ConfigSellorapay, metodo: "GET" | "POST", caminho: string, opc: OpcPedido = {}): Promise<{ json: unknown; http: number; repetido: boolean }> {
  const tempo = opc.timeoutMs ?? TEMPO_PADRAO_MS, podeRepetir = opc.repetir !== false;
  let ultimo: SellorapayErro | null = null;
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      const res = await fetch(`${cfg.apiBase}${caminho}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${cfg.chave}`, ...(opc.corpo !== undefined ? { "Content-Type": "application/json" } : {}), ...(opc.idempotencyKey ? { "Idempotency-Key": opc.idempotencyKey } : {}) },
        ...(opc.corpo !== undefined ? { body: JSON.stringify(opc.corpo) } : {}),
        signal: AbortSignal.timeout(tempo),
      });
      const texto = await res.text();
      let json: unknown = null; try { json = JSON.parse(texto); } catch { /* corpo não-JSON */ }
      const repetido = (res.headers.get("idempotent-replayed") ?? "").toLowerCase() === "true";
      if (res.ok) { if (json === null) throw new SellorapayErro("resposta_invalida", res.status, "corpo_nao_json"); return { json, http: res.status, repetido }; }
      const codigo = lerCodigoErro(json, res.status);
      const ra = Number(res.headers.get("retry-after"));
      const e = new SellorapayErro("http", res.status, codigo, Number.isFinite(ra) && ra > 0 ? Math.ceil(ra) : undefined);
      if (res.status >= 500 && tentativa === 0 && podeRepetir) { ultimo = e; await dorme(300); continue; }
      throw e;
    } catch (err) {
      if (err instanceof SellorapayErro) throw err;
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      ultimo = new SellorapayErro(timeout ? "timeout" : "rede", 0, timeout ? "tempo_limite" : "falha_de_rede");
      if (tentativa === 0 && podeRepetir && !(timeout && opc.repetirTimeout === false)) { await dorme(300); continue; }
      throw ultimo;
    }
  }
  throw ultimo ?? new SellorapayErro("rede", 0, "falha_de_rede");
}

// ── Leitura dos pagamentos (contrato da documentação; sem suposições) ───────────────────────────────────
/**
 * O objeto `payment` do contrato: { id (UUID), object: "payment", status, amount, currency: "AOA", fee, net, fee_percent, method, reference (A NOSSA), description, customer, metadata, next_action, livemode, created_at, paid_at,
 * updated_at, failure_message }. Valores em Kz INTEIROS. `next_action` só existe em pending: Express { type: "approve_in_app", phone }, Referência { type: "reference_processing" } e, 12 a 20 s depois,
 * { type: "pay_reference", entity, reference, expires_at } (a `reference` AQUI é a do ATM, diferente de `payment.reference`).
 */
export interface PagamentoSellorapay {
  id: string; status: string; amount: number | null; currency: string | null;
  /** payment.reference: a NOSSA referência interna (XCL-…). */
  reference: string | null;
  /** true | false só se o fornecedor o disser; undefined = não veio. */ livemode: boolean | undefined; method: string | null;
  /** Kz inteiros (ou ausentes: null no contrato antes de pago). */ fee?: number; net?: number; feePercent?: number;
  /** next_action.type, se houver. */ acao?: string;
  /** Só com next_action.type = pay_reference: dados para mostrar ao utilizador (nunca decidem um crédito). */ entidade?: string; referenciaMulticaixa?: string; validaAte?: Date;
  referenciaEmProcessamento: boolean;
}
const RE_ID_PAGAMENTO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (x: unknown): Record<string, unknown> | null => (x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const kzInteiro = (x: unknown): number | undefined => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : undefined);
const STATUS = ["pending", "completed", "failed", "expired"];

/** O objeto `payment` (resposta do POST e do GET, item da lista, ou o `data` de um evento). null = ilegível (sem id UUID). */
export function lerPagamento(bruto: unknown): PagamentoSellorapay | null {
  const o = obj(bruto); if (!o) return null;
  const id = typeof o.id === "string" ? o.id : "";
  if (!RE_ID_PAGAMENTO.test(id)) return null;
  const acao = obj(o.next_action), tipoAcao = typeof acao?.type === "string" ? acao.type : undefined;
  const entidade = tipoAcao === "pay_reference" && typeof acao?.entity === "string" ? acao.entity.replace(/\s/g, "") : "", refAtm = tipoAcao === "pay_reference" && typeof acao?.reference === "string" ? acao.reference.replace(/\s/g, "") : "";
  const validade = tipoAcao === "pay_reference" && typeof acao?.expires_at === "string" ? Date.parse(acao.expires_at) : NaN;
  const status = typeof o.status === "string" && STATUS.includes(o.status) ? o.status : "";
  return {
    id, status, amount: typeof o.amount === "number" && Number.isSafeInteger(o.amount) && o.amount > 0 ? o.amount : null, currency: typeof o.currency === "string" ? o.currency : null,
    reference: typeof o.reference === "string" ? o.reference.slice(0, 100) : null, livemode: typeof o.livemode === "boolean" ? o.livemode : undefined, method: typeof o.method === "string" ? o.method.slice(0, 40) : null,
    fee: kzInteiro(o.fee), net: kzInteiro(o.net), feePercent: typeof o.fee_percent === "number" && Number.isFinite(o.fee_percent) && o.fee_percent >= 0 ? o.fee_percent : undefined,
    ...(tipoAcao ? { acao: tipoAcao } : {}),
    ...(/^\d{3,10}$/.test(entidade) ? { entidade } : {}), ...(/^\d{6,20}$/.test(refAtm) ? { referenciaMulticaixa: refAtm } : {}), ...(Number.isFinite(validade) ? { validaAte: new Date(validade) } : {}),
    referenciaEmProcessamento: tipoAcao === "reference_processing",
  };
}

/** Envelope do webhook: { id: "evt_…", type, created_at, livemode, data: { …payment… } }. null = não é um envelope legível (sem id evt_ ou sem tipo). */
export interface EnvelopeSellorapay { id: string; tipo: string; livemode: boolean | undefined; pagamento: PagamentoSellorapay | null }
export function lerEnvelope(bruto: unknown): EnvelopeSellorapay | null {
  const o = obj(bruto); if (!o) return null;
  const id = typeof o.id === "string" ? o.id : "", tipo = typeof o.type === "string" ? o.type : "";
  if (!/^evt_[A-Za-z0-9_-]{1,90}$/.test(id) || !/^[a-z_]+(\.[a-z_]+)?$/.test(tipo)) return null;
  return { id, tipo, livemode: typeof o.livemode === "boolean" ? o.livemode : undefined, pagamento: tipo.startsWith("payment.") ? lerPagamento(o.data) : null };
}

/** Código do erro: { error: { code, message, fields? } } → só o `code` (curto, sem texto livre); senão http_<estado>. */
export function lerCodigoErro(json: unknown, http: number): string {
  const c = obj(obj(json)?.error)?.code;
  return typeof c === "string" && /^[a-z_]{1,40}$/.test(c) ? c : `http_${http}`;
}

/** Lista de GET /payments: { data: [payment…], pagination: { page, per_page, total, has_more } }. null = ilegível. */
export function lerLista(json: unknown): { pagamentos: PagamentoSellorapay[]; temMais: boolean } | null {
  const o = obj(json); if (!o || !Array.isArray(o.data)) return null;
  return { pagamentos: o.data.map(lerPagamento).filter((x): x is PagamentoSellorapay => x !== null), temMais: obj(o.pagination)?.has_more === true };
}

export interface MetodosSellorapay { express: boolean | null; referencia: boolean | null; minimoKz: number | null }
/** GET /methods: { data: [ { id: "multicaixa_express"|"reference", name, available, requires_phone, min_amount, currency } ] } (null = não se sabe). */
export function lerMetodos(json: unknown): MetodosSellorapay {
  const r: MetodosSellorapay = { express: null, referencia: null, minimoKz: null };
  const lista = obj(json)?.data; if (!Array.isArray(lista)) return r;
  for (const x of lista) {
    const m = obj(x); if (!m || typeof m.available !== "boolean") continue;
    if (m.id === "multicaixa_express") r.express = m.available; else if (m.id === "reference") r.referencia = m.available;
    const min = kzInteiro(m.min_amount); if (min !== undefined) r.minimoKz = r.minimoKz === null ? min : Math.max(r.minimoKz, min);
  }
  return r;
}

export type MetodoSellorapay = "multicaixa_express" | "reference";
/** Criação: 35 s no Express (o fornecedor pode demorar ~25 s), 15 s na Referência. SELLORAPAY_TEMPO_CRIAR_MS só serve para os testes (300 a 60 000 ms; fora disto ignora-se). */
function tempoCriarMs(metodo: MetodoSellorapay): number { const n = Number(process.env.SELLORAPAY_TEMPO_CRIAR_MS); return Number.isFinite(n) && n >= 300 && n <= 60_000 ? n : metodo === "multicaixa_express" ? TEMPO_CRIAR_EXPRESS_MS : TEMPO_PADRAO_MS; }
export interface PedidoCriarSellorapay { valorKz: number; referencia: string; metodo: MetodoSellorapay; telefone9?: string; idempotencyKey: string }

/** POST /payments: SÓ o necessário (valor inteiro em Kz, método, o telefone de 9 dígitos no Express, a NOSSA referência e uma descrição neutra; nenhum dado pessoal além do telefone, que não se guarda). */
export async function criarPagamentoSellorapay(cfg: ConfigSellorapay, p: PedidoCriarSellorapay): Promise<{ pagamento: PagamentoSellorapay; repetido: boolean }> {
  if (!Number.isSafeInteger(p.valorKz) || p.valorKz <= 0) throw new SellorapayErro("http", 0, "valor_invalido");
  if (p.metodo === "multicaixa_express" && !/^9\d{8}$/.test(p.telefone9 ?? "")) throw new SellorapayErro("http", 0, "telefone_invalido");
  if (p.idempotencyKey.length < 8 || p.idempotencyKey.length > 100) throw new SellorapayErro("http", 0, "chave_invalida");
  const { json, http, repetido } = await pedir(cfg, "POST", "/payments", {
    idempotencyKey: p.idempotencyKey, timeoutMs: tempoCriarMs(p.metodo), repetirTimeout: false,
    corpo: { amount: p.valorKz, method: p.metodo, ...(p.metodo === "multicaixa_express" ? { phone: p.telefone9 } : {}), reference: p.referencia, description: "Carregamento de saldo" },
  });
  const pagamento = lerPagamento(json); if (!pagamento) throw new SellorapayErro("resposta_invalida", http, "pagamento_ilegivel");
  return { pagamento, repetido };
}

/** GET /payments/{id}: a confirmação autoritativa (o corpo de um webhook nunca decide um crédito). */
export async function obterPagamentoSellorapay(cfg: ConfigSellorapay, id: string, opc: { timeoutMs?: number; repetir?: boolean } = {}): Promise<PagamentoSellorapay> {
  if (!RE_ID_PAGAMENTO.test(id)) throw new SellorapayErro("http", 0, "id_invalido");
  const { json, http } = await pedir(cfg, "GET", `/payments/${encodeURIComponent(id)}`, opc);
  const p = lerPagamento(json); if (!p) throw new SellorapayErro("resposta_invalida", http, "pagamento_ilegivel");
  if (p.id !== id) throw new SellorapayErro("resposta_invalida", http, "id_diferente");
  return p;
}

/** GET /payments?reference=…: encontra o pagamento criado com a NOSSA referência (quando a resposta à criação se perdeu). Lista vazia = o fornecedor não criou nada. Percorre as páginas (has_more). */
export async function listarPagamentosPorReferencia(cfg: ConfigSellorapay, referencia: string): Promise<PagamentoSellorapay[]> {
  if (!/^XCL-[A-Z0-9]{8}$/.test(referencia)) throw new SellorapayErro("http", 0, "referencia_invalida");
  const todos: PagamentoSellorapay[] = [];
  for (let pagina = 1; pagina <= 5; pagina++) {
    const { json, http } = await pedir(cfg, "GET", `/payments?reference=${encodeURIComponent(referencia)}&per_page=100&page=${pagina}`);
    const l = lerLista(json); if (!l) throw new SellorapayErro("resposta_invalida", http, "lista_ilegivel");
    todos.push(...l.pagamentos);
    if (!l.temMais) break;
  }
  return todos.filter((x) => x.reference === referencia);
}

/** GET /methods → métodos disponíveis e o mínimo (null = não se sabe). */
export async function obterMetodosSellorapay(cfg: ConfigSellorapay): Promise<MetodosSellorapay> {
  const { json } = await pedir(cfg, "GET", "/methods");
  return lerMetodos(json);
}
