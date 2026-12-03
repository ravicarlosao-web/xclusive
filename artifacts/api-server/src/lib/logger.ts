import pino from "pino";

const isProduction = process.env.NODE_ENV === "production";

// Erros de consulta à BD (drizzle e pg) trazem a query e os parâmetros (emails, ids, jti...) em query/params, na
// mensagem, em detail/where e na 1.ª linha da stack. Estes nunca vão para os logs: ficam o nome, o código e as
// linhas "at ...". Qualquer OUTRO erro passa intacto (mensagem, código e stack). Um hook (e não um serializer)
// porque o pino-http cria loggers filhos com o seu próprio serializer "err".
const MSG_ERRO_BD = "[REDIGIDO: erro de consulta à base de dados]";

type ErroComCausa = Error & { code?: unknown; severity?: unknown; cause?: unknown };

function eErroDeBD(err: unknown, profundidade = 0): boolean {
  if (!(err instanceof Error) || profundidade > 3) return false;
  const e = err as ErroComCausa;
  if ("query" in e || "params" in e || /^Failed query:/.test(e.message)) return true;
  // pg DatabaseError (erro vindo do servidor Postgres): tem severity e um código SQLSTATE.
  if (typeof e.severity === "string" && typeof e.code === "string") return true;
  return eErroDeBD(e.cause, profundidade + 1);
}

function codigoDoErro(err: unknown, profundidade = 0): string | undefined {
  if (!(err instanceof Error) || profundidade > 3) return undefined;
  const e = err as ErroComCausa;
  return typeof e.code === "string" ? e.code : codigoDoErro(e.cause, profundidade + 1);
}

function redigirErroDeBD(err: Error): Error {
  const redigido = new Error(MSG_ERRO_BD) as Error & { code?: string };
  redigido.name = err.name;
  const code = codigoDoErro(err);
  if (code) redigido.code = code;
  const frames = (err.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l));
  redigido.stack = [`${err.name}: ${MSG_ERRO_BD}`, ...frames].join("\n");
  return redigido;
}

// ── Serializador de erros (TODOS os logs, em todas as rotas) ───────────────────────────────────────────────────
// Um erro bruto pode arrastar dados do pedido: o do analisador de JSON traz o corpo CRU em `body`; um SyntaxError traz um excerto do texto na mensagem;
// o da BD traz a query e os parâmetros. Por isso NUNCA se escreve o erro bruto: só o tipo, o código, o estado, a mensagem LIMPA e as linhas «at …» da pilha.
// A limpeza apaga emails, tokens (JWT e sequências longas), «Bearer …» e valores de campos sensíveis (password, token, credential, authorization, cookie…).
const SENSIVEIS = "password|passwordAtual|novaPassword|senha|palavra[-_ ]?passe|token|credential|secret|authorization|cookie|refresh";
export function limparTexto(texto: string): string {
  return texto
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDIGIDO]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "[JWT]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/[A-Za-z0-9_-]{40,}/g, "[token]")
    .replace(new RegExp(`(["']?(?:${SENSIVEIS})["']?\\s*[:=]\\s*)("(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s,;}&]+)`, "gi"), "$1[REDIGIDO]");
}

const MSG_ERRO_CORPO = "[REDIGIDO: erro ao ler o corpo do pedido]";

/** O pino-http entrega ao serializador o erro JÁ convertido pelo serializador padrão (objeto simples com as propriedades enumeráveis, `body` incluído): aceita-se as duas formas. */
type ErroLido = { name: string; message: string; stack: string; code?: string; tipo?: string; status?: number; causa?: string; corpo: boolean; bd: boolean };
function lerErro(valor: unknown): ErroLido | null {
  if (valor === null || typeof valor !== "object") return null;
  const o = valor as Record<string, unknown>;
  if (!(valor instanceof Error) && typeof o.message !== "string" && typeof o.stack !== "string") return null;
  const str = (x: unknown) => (typeof x === "string" ? x : undefined);
  const name = str(o.name) ?? str(o.type) ?? "Error", message = str(o.message) ?? "", tipo = valor instanceof Error ? str(o.type) : undefined;
  const causa = o.cause && typeof o.cause === "object" ? str((o.cause as { code?: unknown }).code) : undefined;
  const bd = valor instanceof Error ? eErroDeBD(valor) : ("query" in o || "params" in o || /^Failed query:/.test(message) || (typeof o.severity === "string" && typeof o.code === "string"));
  const corpo = name === "SyntaxError" || "body" in o || "rawBody" in o || (typeof tipo === "string" && /^(entity|encoding|charset|request|parameters|stream)\./.test(tipo));
  return { name, message, stack: str(o.stack) ?? "", code: str(o.code), tipo, status: typeof o.status === "number" ? o.status : undefined, causa, corpo, bd };
}

export function serializarErro(valor: unknown): Record<string, unknown> | string {
  if (typeof valor === "string") return limparTexto(valor).slice(0, 300);
  const e = lerErro(valor);
  if (!e) return { tipo: valor === null ? "null" : typeof valor };
  const frames = e.stack.split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 20);
  return {
    type: e.name,
    ...(e.tipo ? { tipoDeErro: e.tipo } : {}),
    ...(e.status !== undefined ? { status: e.status } : {}),
    ...(e.code ? { code: e.code } : {}),
    ...(e.causa ? { causaCodigo: e.causa } : {}),
    message: e.bd ? MSG_ERRO_BD : e.corpo ? MSG_ERRO_CORPO : limparTexto(e.message).slice(0, 300),
    stack: [e.name, ...frames].join("\n"),
  };
}

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  serializers: { err: serializarErro },
  hooks: {
    logMethod(args, method) {
      const primeiro = args[0] as unknown;
      if (primeiro instanceof Error) {
        if (eErroDeBD(primeiro)) args[0] = redigirErroDeBD(primeiro) as never;
      } else if (primeiro && typeof primeiro === "object" && (primeiro as { err?: unknown }).err instanceof Error) {
        const o = primeiro as { err: Error };
        if (eErroDeBD(o.err)) args[0] = { ...o, err: redigirErroDeBD(o.err) } as never;
      }
      return method.apply(this, args as never);
    },
  },
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "res.headers['set-cookie']",
  ],
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
