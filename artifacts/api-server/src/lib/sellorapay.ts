/**
 * Sellorapay (gateway de pagamento direto: Multicaixa Express e Referência Multicaixa): configuração, cliente HTTP e verificação do webhook. SÓ ENTRADAS: nunca há reembolsos (a API não os tem).
 * A Sellorapay NÃO tem ambiente de testes: cada pagamento criado é DINHEIRO REAL. Por isso:
 *  • variáveis (só no ambiente da API, nunca no repositório nem em registos): SELLORAPAY_SECRET_KEY (sk_live_…) e SELLORAPAY_WEBHOOK_SECRET (whsec_…). Sem elas (ou inválidas) as rotas respondem 503;
 *  • a base da API só pode ser a oficial (https://api.sellorapay.com) ou, para testes, um servidor LOCAL (SELLORAPAY_API_BASE: 127.0.0.1 ou localhost); qualquer outro host é ignorado e usa-se a oficial;
 *  • com NODE_ENV=test o host oficial é RECUSADO (a configuração fica inválida): nenhum teste pode falar com a Sellorapay real.
 * Nada aqui regista chaves, telefones, corpos de pedido ou de resposta nem cabeçalhos de autorização: os erros só levam códigos e estados HTTP.
 *
 * ASSUNÇÕES sobre o formato das respostas (a documentação foi dada em resumo; só um pagamento real de 2000 Kz as confirma): o pagamento vem no corpo, ou em `data`, com id, status, amount (inteiro em Kz),
 * reference (a NOSSA), livemode, fee, net, fee_percent e, na Referência, a entidade, a referência e a validade (expires_at). O dinheiro NUNCA depende de campos assumidos: sem livemode true, sem id, sem
 * amount inteiro ou sem a nossa reference, nada é creditado (vai para revisão).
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
      const bruto = (json as { error?: { code?: unknown } | string; code?: unknown } | null);
      const cod = typeof bruto?.error === "object" ? bruto?.error?.code : typeof bruto?.error === "string" ? bruto.error : bruto?.code;
      const codigo = (typeof cod === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(cod) ? cod : `http_${res.status}`);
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

// ── Leitura tolerante dos pagamentos ────────────────────────────────────────────────────────────────
export interface PagamentoSellorapay {
  id: string; status: string; amount: number | null; reference: string | null; /** true | false só se o fornecedor o disser; undefined = não veio. */ livemode: boolean | undefined; method: string | null;
  fee?: number; net?: number; feePercent?: number;
  entidade?: string; referenciaMulticaixa?: string; validaAte?: Date; referenciaEmProcessamento: boolean;
}
const RE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const obj = (x: unknown): Record<string, unknown> | null => (x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const num = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : undefined);

/** O pagamento a partir de uma resposta ou do objeto de um evento (corpo direto, `data`, `data.object` ou `payment`). null = ilegível (sem id). */
export function lerPagamento(bruto: unknown): PagamentoSellorapay | null {
  const raiz = obj(bruto); if (!raiz) return null;
  const o = obj(obj(raiz.data)?.object) ?? obj(raiz.data) ?? obj(raiz.payment) ?? raiz;
  const id = typeof o.id === "string" ? o.id : typeof o.id === "number" ? String(o.id) : "";
  if (!RE_ID.test(id)) return null;
  const det = obj(o.reference_details) ?? obj(o.reference_data) ?? obj(o.multicaixa) ?? obj(o.payment_reference) ?? o;
  const entidade = String(det.entity ?? det.entidade ?? o.entity ?? "").replace(/\s/g, ""), refMc = String(det.reference_number || det.referenceNumber || (det !== o ? det.reference : "") || o.reference_number || "").replace(/\s/g, "");
  const validade = typeof (o.expires_at ?? det.expires_at) === "string" ? Date.parse(String(o.expires_at ?? det.expires_at)) : NaN;
  const amount = typeof o.amount === "number" && Number.isSafeInteger(o.amount) && o.amount > 0 ? o.amount : null;
  const status = typeof o.status === "string" ? o.status.slice(0, 30) : "";
  return {
    id, status, amount, reference: typeof o.reference === "string" ? o.reference.slice(0, 100) : null, livemode: typeof o.livemode === "boolean" ? o.livemode : undefined, method: typeof o.method === "string" ? o.method.slice(0, 40) : null,
    fee: num(o.fee), net: num(o.net), feePercent: num(o.fee_percent ?? o.feePercent),
    ...(/^\d{3,10}$/.test(entidade) ? { entidade } : {}), ...(/^\d{6,20}$/.test(refMc) ? { referenciaMulticaixa: refMc } : {}), ...(Number.isFinite(validade) ? { validaAte: new Date(validade) } : {}),
    referenciaEmProcessamento: o.reference_processing === true || status === "reference_processing",
  };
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
  if (!RE_ID.test(id)) throw new SellorapayErro("http", 0, "id_invalido");
  const { json, http } = await pedir(cfg, "GET", `/payments/${encodeURIComponent(id)}`, opc);
  const p = lerPagamento(json); if (!p) throw new SellorapayErro("resposta_invalida", http, "pagamento_ilegivel");
  if (p.id !== id) throw new SellorapayErro("resposta_invalida", http, "id_diferente");
  return p;
}

/** GET /payments?reference=…: encontra o pagamento criado com a NOSSA referência (quando a resposta à criação se perdeu). Lista vazia = o fornecedor não criou nada. */
export async function listarPagamentosPorReferencia(cfg: ConfigSellorapay, referencia: string): Promise<PagamentoSellorapay[]> {
  if (!/^XCL-[A-Z0-9]{8}$/.test(referencia)) throw new SellorapayErro("http", 0, "referencia_invalida");
  const { json, http } = await pedir(cfg, "GET", `/payments?reference=${encodeURIComponent(referencia)}`);
  const raiz = obj(json);
  const lista = Array.isArray(json) ? json : Array.isArray(raiz?.data) ? raiz!.data : Array.isArray(raiz?.payments) ? raiz!.payments : Array.isArray(raiz?.items) ? raiz!.items : null;
  if (!lista) throw new SellorapayErro("resposta_invalida", http, "lista_ilegivel");
  return (lista as unknown[]).map((x) => lerPagamento(x)).filter((x): x is PagamentoSellorapay => x !== null && x.reference === referencia);
}

export interface MetodosSellorapay { express: boolean | null; referencia: boolean | null }
/** GET /methods → que métodos estão disponíveis (null = não se sabe). Formato tolerante: lista de {method|id|name, available|enabled|active}. */
export async function obterMetodosSellorapay(cfg: ConfigSellorapay): Promise<MetodosSellorapay> {
  const { json } = await pedir(cfg, "GET", "/methods");
  const raiz = obj(json);
  const lista = Array.isArray(json) ? json : Array.isArray(raiz?.data) ? raiz!.data : Array.isArray(raiz?.methods) ? raiz!.methods : [];
  const r: MetodosSellorapay = { express: null, referencia: null };
  for (const x of lista as unknown[]) {
    const m = obj(x); if (!m) continue;
    const nome = String(m.method ?? m.id ?? m.name ?? ""), disp = m.available ?? m.enabled ?? m.active;
    if (typeof disp !== "boolean") continue;
    if (nome === "multicaixa_express") r.express = disp; else if (nome === "reference") r.referencia = disp;
  }
  return r;
}
