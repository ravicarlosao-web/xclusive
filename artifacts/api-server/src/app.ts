import { kursipayWebhookHandler } from "./routes/kursipayWebhook";
import { sellorapayWebhookHandler } from "./routes/sellorapayWebhook";
import express, { type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { CORPO_MAX } from "./lib/carregamento";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger, serializarErro } from "./lib/logger";
import { responder429 } from "./lib/limitesAuth";
import { verifyToken } from "./lib/auth";

const app: Express = express();
app.set("trust proxy", 1);

// ─── Segurança: headers HTTP ──────────────────────────────────────────────────
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" }, // necessário para media URLs

    // HSTS — plataforma financeira requer 1 ano, subdomínios e preload
    //   • maxAge 31 536 000 s = 1 ano (mínimo exigido pelos browsers para preload)
    //   • includeSubDomains: protege api.xclusive.ao, cdn.xclusive.ao, etc.
    //   • preload: elegível para lista HSTS hardcoded do Chrome/Firefox/Safari
    //     (submeter em https://hstspreload.org após deploy em produção)
    strictTransportSecurity: {
      maxAge: 31_536_000,
      includeSubDomains: true,
      preload: true,
    },

    // CSP — este servidor devolve apenas JSON; directivas defensivas para
    // o caso de alguma resposta ser interpretada como HTML por um cliente:
    //   • sem 'unsafe-inline' em styleSrc
    //   • objectSrc 'none'  — bloqueia plugins legados (Flash, Silverlight)
    //   • baseUri 'self'    — previne ataques de injecção via <base href>
    //   • frameAncestors 'none' — equivalente a X-Frame-Options: DENY
    //   • upgradeInsecureRequests — força HTTPS em recursos mistos
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'"],
        frameSrc: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: [],
      },
    },

    // Permissions-Policy — declara explicitamente quais APIs do browser são
    // permitidas. Câmara é necessária para o fluxo KYC (/tornar-criador);
    // microfone e geolocalização não são usados na plataforma.
    // Cast to any: permissionsPolicy is supported at runtime but not yet
    // reflected in the current @types/helmet definitions.
    ...(({
      permissionsPolicy: {
        features: {
          camera: ["self"],
          microphone: [],
          geolocation: [],
          payment: [],
          usb: [],
          fullscreen: ["self"],
        },
      },
    }) as any),
  }),
);

// ─── CORS ─────────────────────────────────────────────────────────────────────
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map((o) => o.trim())
  : [];

app.use(
  cors({
    origin: (origin, callback) => {
      // Pedidos sem origin (curl, apps mobile, SSR) são sempre permitidos
      if (!origin) return callback(null, true);
      // Em desenvolvimento: permitir localhost e domínios Replit.
      // Opt-in explícito em NODE_ENV=development — qualquer outro valor
      // (incluindo undefined) aplica a lista branca de produção.
      if (process.env.NODE_ENV === "development") {
        if (
          origin.includes("localhost") ||
          origin.includes("127.0.0.1") ||
          origin.includes(".replit.dev") ||
          origin.includes(".repl.co") ||
          origin.includes(".kirk.replit.dev")
        ) {
          return callback(null, true);
        }
      }
      // Em produção: lista branca explícita via ALLOWED_ORIGINS
      if (allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error(`CORS: origem não permitida — ${origin}`));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// ─── Rate limiting ────────────────────────────────────────────────────────────
// Login, registo e recuperação: os limites a sério (por IP real e por conta/email, só falhas no login, só pedidos válidos no registo) estão em lib/limitesAuth.ts, na BD.
// Aqui ficam só TETOS contra inundações (em memória, por IP, contam todos os pedidos): muito acima do uso de uma rede móvel partilhada.
const tetoInundacao = (windowMs: number, max: number) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => {
    const fim = (req as unknown as { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime?.getTime() ?? Date.now() + windowMs;
    responder429(res, Math.max(1, Math.ceil((fim - Date.now()) / 1000)));
  },
});
const loginLimiter = tetoInundacao(15 * 60 * 1000, 600);      // 600 pedidos de login / 15 min / IP
const registerLimiter = tetoInundacao(60 * 60 * 1000, 200);   // 200 pedidos de registo / hora / IP (válidos ou não)

// Login com o Google: entrar 100 por IP em 15 minutos (PR 30: eram 10; as redes móveis partilham o IP; o que protege de verdade é a conta/identidade do Google); ligar/desligar 10 por IP em 15 minutos; criar conta 60 por hora por IP (CGNAT: as redes móveis partilham o IP; o que protege de verdade é o email/conta do Google); nonce, ligar/desligar e leitura com limites próprios.
const googleEntrarLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { error: "Demasiadas tentativas com o Google. Tenta novamente em 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
});
// Ligar e desligar o Google a uma conta (com sessão): ficam nos 10 por IP em 15 minutos de sempre (só «entrar» sobe).
const googleLigarLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: "Demasiadas tentativas com o Google. Tenta novamente em 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
});
const googleCompletarLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 60,
  message: { error: "Demasiados registos a partir deste IP. Tenta novamente em 1 hora." },
  standardHeaders: true,
  legacyHeaders: false,
});
const googleNonceLimiter = rateLimit({   // cada «entrar» pede um nonce: tem de acompanhar o limite de «entrar» (PR 30: 30 → 100 por IP em 15 min)
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { error: "Demasiados pedidos. Tenta novamente dentro de 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
});
const googleConfigLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: "Demasiados pedidos. Tenta novamente dentro de 1 minuto." },
  standardHeaders: true,
  legacyHeaders: false,
});

// Recuperação de palavra-passe: teto de inundação (100/15 min/IP, abaixo) + 60/hora por IP na BD (lib/limitesAuth.ts); redefinir: 10 tentativas por IP em 15 minutos.
const esqueciLimiter = tetoInundacao(15 * 60 * 1000, 100);   // 100 pedidos de recuperação / 15 min / IP (o limite a sério, 60/hora, está em lib/limitesAuth.ts)
const redefinirLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: "Demasiadas tentativas. Tenta novamente dentro de 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
});

// Verificação de email: pedir = 10 por IP e 5 por conta em 15 minutos (além dos 3/hora por endereço e do intervalo mínimo, na BD); confirmar = 20 por IP.
const verificarEmailPedirIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: "Demasiados pedidos. Tenta novamente dentro de 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
});
const verificarEmailPedirContaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { error: "Demasiados pedidos. Tenta novamente dentro de 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
});
const verificarEmailConfirmarLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: "Demasiadas tentativas. Tenta novamente dentro de 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: "Demasiadas tentativas de renovação de sessão. Tenta novamente em 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
});

// Helper: chave por userId, SÓ quando o JWT é verificado (assinatura e expiração, sem base de dados).
// Um token forjado, expirado, malformado, de refresh ou sem userId inteiro positivo NÃO escolhe a chave:
// cai no IP normalizado (req.ip respeita "trust proxy"), por isso não contorna o limite.
// A revogação não se verifica aqui (exigiria base de dados); o requireAuth rejeita-a depois.
function userIdKey(req: Parameters<typeof rateLimit>[0] extends { keyGenerator?: (req: infer R) => string } ? R : never): string {
  const auth = (req as any).headers?.authorization as string | undefined;
  if (auth?.startsWith("Bearer ")) {
    try {
      const payload = verifyToken(auth.slice(7));
      if (payload.type !== "refresh" && Number.isInteger(payload.userId) && payload.userId > 0) {
        return `user:${payload.userId}`;
      }
    } catch {
      // token inválido ou expirado: fallback abaixo
    }
  }
  return ipKeyGenerator((req as any).ip ?? "");
}

// Rate limiter por userId para operações financeiras (gorjetas).
const gorjetaLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minuto
  max: 10,
  message: { error: "Demasiadas gorjetas num curto espaço de tempo. Tenta novamente dentro de 1 minuto." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
});

// Alterar palavra-passe: 10 tentativas em 15 minutos por utilizador (a palavra-passe atual não se adivinha por força bruta)
const alterarPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: "Demasiadas tentativas. Tenta novamente dentro de 15 minutos." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
});

// Follow/unfollow — 60 acções/minuto por utilizador
const followLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: "Demasiadas acções de seguir num curto espaço de tempo. Tenta novamente dentro de 1 minuto." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
});

// Criação de posts — 10 posts/minuto por utilizador
const createPostLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { error: "Demasiados posts num curto espaço de tempo. Tenta novamente dentro de 1 minuto." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
});

// Votos em enquetes — 30 votos/minuto por utilizador
const votoLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: "Demasiados votos num curto espaço de tempo. Tenta novamente dentro de 1 minuto." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
});

// Envio de mensagens — 30 mensagens/minuto por utilizador
const sendMessageLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { error: "Demasiadas mensagens num curto espaço de tempo. Tenta novamente dentro de 1 minuto." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
});

// Poll da conversa aberta (GET /conversations/:id/messages?depois=…): 90 por minuto por utilizador, à parte do limite global (que também conta).
// Só actua nos pedidos com «depois»: a leitura normal da conversa não é afectada. Com o poll de 5 s (12/min por separador) cabem 7 separadores.
const pollMensagensLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  message: { error: "Demasiados pedidos. Abranda e tenta novamente." },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userIdKey,
  skip: (req) => (req as any).query?.depois === undefined,
});

// Limiter global para utilizadores autenticados — 300 req/min por userId.
// Defesa de profundidade: cobre endpoints não cobertos pelos limiters específicos.
const globalAuthLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  message: { error: "Demasiados pedidos. Abranda e tenta novamente." },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    // Só actua se houver um Bearer token — pedidos não autenticados ficam
    // cobertos pelo rate limiter global de IP configurado pelo proxy (Replit).
    const auth = (req as any).headers?.authorization as string | undefined;
    if (req.path === "/healthz") return true;   // PR 30: o verificador de disponibilidade nunca é limitado (montado em /api: o caminho é relativo)
    return !auth?.startsWith("Bearer ");
  },
  keyGenerator: userIdKey,
});

// Aplicar antes do router principal
app.use("/api/auth/login", loginLimiter);
app.use("/api/auth/register", registerLimiter);
app.use("/api/auth/refresh", refreshLimiter);
app.use("/api/auth/esqueci-password", esqueciLimiter);
app.use("/api/auth/redefinir-password", redefinirLimiter);
app.post("/api/auth/google", googleEntrarLimiter);
app.post("/api/auth/google/completar", googleCompletarLimiter);
app.post("/api/auth/google/nonce", googleNonceLimiter);
app.post("/api/auth/google/ligar", googleLigarLimiter);
app.delete("/api/auth/google", googleLigarLimiter);
app.get("/api/auth/google/config", googleConfigLimiter);
app.post("/api/auth/alterar-password", alterarPasswordLimiter);
app.post("/api/auth/verificar-email/pedir", verificarEmailPedirIpLimiter, verificarEmailPedirContaLimiter);
app.post("/api/auth/verificar-email/confirmar", verificarEmailConfirmarLimiter);
// Os limitadores contam SÓ as ações sensíveis (método + caminho); as leituras e as restantes escritas
// (likes, saves, comentários, PATCH /users/me) ficam sob o globalAuthLimiter.
app.post(
  [
    "/api/posts/:postId/gorjeta",
    "/api/live/:streamId/tip",
    "/api/conversations/:id/gorjeta",
    "/api/users/:username/mensagem-prioritaria",   // PR 21: mensagem prioritária (dinheiro): o mesmo limitador das gorjetas
    "/api/posts/:id/unlock",
    "/api/live/:streamId/ticket",
  ],
  gorjetaLimiter,
);
// Carregamento manual: 5 pedidos CRIADOS por hora e por utilizador (os recusados — validação, repetido, pendentes a mais — não gastam a quota).
const topupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { error: "Demasiados pedidos de carregamento numa hora. Tenta novamente mais tarde." },
  standardHeaders: true,
  legacyHeaders: false,
  skipFailedRequests: true,
  keyGenerator: userIdKey,
});
app.post("/api/wallet/topup", topupLimiter);
// Carregamento pela kursiPay: as mesmas regras (5 pedidos CRIADOS por hora e por utilizador; os recusados não gastam a quota).
app.post("/api/wallet/topup/kursipay", rateLimit({
  windowMs: 60 * 60 * 1000, max: 5, message: { error: "Demasiados pedidos de carregamento numa hora. Tenta novamente mais tarde." },
  standardHeaders: true, legacyHeaders: false, skipFailedRequests: true, keyGenerator: userIdKey,
}));
app.post("/api/users/:username/follow", followLimiter);
app.delete("/api/users/:username/follow", followLimiter);
app.post("/api/posts", createPostLimiter);
app.post("/api/posts/:id/enquete/voto", votoLimiter);
app.post(["/api/conversations", "/api/conversations/:id/messages"], sendMessageLimiter);
app.get("/api/conversations/:id/messages", pollMensagensLimiter);
app.use("/api", globalAuthLimiter);             // limiter global autenticado (defesa de profundidade)

// ─── Logging ──────────────────────────────────────────────────────────────────
app.use(
  pinoHttp({
    logger,
    serializers: {
      err: serializarErro,   // nunca o erro bruto (pode trazer o corpo do pedido): ver lib/logger.ts
      req(req) {
        // As rotas dos casos internos nunca aparecem nos logs (nem o nome nem o id do caso).
        const caminho = req.url?.split("?")[0];
        return { id: req.id, method: req.method, url: caminho && /^\/api\/admin\/menores(\/|$)/.test(caminho) ? "/api/admin/[reservado]" : caminho };
      },
      res(res) {
        return { statusCode: res.statusCode };
      },
    },
  }),
);

// ─── Body parsers (com limite explícito) ──────────────────────────────────────
// NOTA: /api/live/admission precisa do raw body (Buffer) para verificar a assinatura
// HMAC-SHA1 enviada pelo OvenMediaEngine no header X-OME-Signature. O middleware
// express.raw() é registado ANTES do express.json() global para esta rota específica,
// para que o body chegue ao handler como Buffer intacto (bytes exactos enviados pelo OME).
// Todas as outras rotas continuam a usar express.json() normalmente.
app.use("/api/live/admission", express.raw({ type: "application/json", limit: "1mb" }));
// Webhook da kursiPay: corpo CRU (a assinatura é sobre os bytes exatos) e limite pequeno; registado ANTES do express.json global. Sem limitador por IP (os IPs de origem não são públicos).
app.post("/api/webhooks/kursipay", express.raw({ type: () => true, limit: "64kb" }), kursipayWebhookHandler);
// Webhook da Sellorapay: o mesmo padrão (corpo CRU para a assinatura, limite pequeno, antes do express.json global, sem limitador por IP).
app.post("/api/webhooks/sellorapay", express.raw({ type: () => true, limit: "64kb" }), sellorapayWebhookHandler);
// O pedido de carregamento manual leva um comprovativo PDF (≤ ≈5 MB): corpo de 8 MB SÓ nesta rota (o resto continua com o limite global de 1 MB). Tem de vir ANTES do parser global.
app.post("/api/wallet/topup", express.json({ limit: CORPO_MAX }));
// KYC: 3 imagens JPEG de câmara (~0,2–0,7 MB cada, em base64 ~1,3×). 10 MB dá margem de ~3× ao tamanho real (antes valia o limite global, então de 50 MB).
app.use("/api/users/me/tornar-criador", express.json({ limit: "10mb" }));
// PR 30 (auditoria de lançamento): o limite GLOBAL do JSON passa de 50 MB a 1 MB. Antes, qualquer pedido anónimo (login, registo…) podia obrigar o processo a ler 50 MB para a memória.
// Inventário: nenhuma rota além das duas com limite próprio (acima: comprovativo PDF em base64, 8 MB; fotos do KYC em base64, 10 MB) recebe base64 nem texto grande: o maior campo de texto aceite
// pelas rotas é de 4000 caracteres (mensagens) e o resto são ids, URLs (≤ 1000) e números. Os ficheiros (imagens e vídeos) vão por /api/upload (multipart, com os seus limites), não em JSON.
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "2mb" }));
app.use(cookieParser());

// ─── Rotas ────────────────────────────────────────────────────────────────────
app.use("/api", router);

// ─── Error handler global ─────────────────────────────────────────────────────
// Deve ser o último middleware. Captura erros não tratados propagados via next(err)
// ou lançados em handlers async (Express 5 propaga automaticamente).
// Nunca expõe stack traces ao cliente — apenas loga internamente.
import type { ErrorRequestHandler } from "express";
// Erros que vêm do pedido (e não do servidor): respondem 4xx com mensagem genérica e NUNCA ecoam nem registam o conteúdo do pedido.
// Só se regista o tipo do erro, a rota (sem query) e o código. Cobre os erros do analisador do corpo (JSON inválido, corpo grande,
// codificação/charset não suportados, pedido abortado), caminhos mal codificados e a recusa do CORS.
const ERROS_DO_PEDIDO: Record<string, { status: number; error: string; codigo: string }> = {
  "entity.parse.failed": { status: 400, error: "Pedido inválido.", codigo: "corpo_invalido" },
  "entity.too.large": { status: 413, error: "O ficheiro é demasiado grande.", codigo: "corpo_demasiado_grande" },
  "encoding.unsupported": { status: 415, error: "Tipo de conteúdo não suportado.", codigo: "tipo_nao_suportado" },
  "charset.unsupported": { status: 415, error: "Tipo de conteúdo não suportado.", codigo: "tipo_nao_suportado" },
  "request.aborted": { status: 400, error: "Pedido interrompido.", codigo: "pedido_interrompido" },
  "request.size.invalid": { status: 400, error: "Pedido inválido.", codigo: "corpo_invalido" },
  "parameters.too.many": { status: 413, error: "O pedido é demasiado grande.", codigo: "corpo_demasiado_grande" },
  "stream.encoding.set": { status: 400, error: "Pedido inválido.", codigo: "corpo_invalido" },
};
function classificarErroDoPedido(err: unknown): { tipo: string; status: number; error: string; codigo: string } | null {
  const e = err as { type?: unknown; status?: unknown; statusCode?: unknown; name?: unknown; message?: unknown } | null;
  if (typeof e?.type === "string" && ERROS_DO_PEDIDO[e.type]) return { tipo: e.type, ...ERROS_DO_PEDIDO[e.type] };
  if (e?.status === 413) return { tipo: "entity.too.large", ...ERROS_DO_PEDIDO["entity.too.large"] };
  if (e?.name === "URIError") return { tipo: "uri.malformed", status: 400, error: "Pedido inválido.", codigo: "pedido_invalido" };
  if (typeof e?.message === "string" && e.message.startsWith("CORS:")) return { tipo: "cors", status: 403, error: "Origem não permitida.", codigo: "origem_nao_permitida" };
  const st = typeof e?.status === "number" ? e.status : typeof e?.statusCode === "number" ? e.statusCode : 0;
  if (st >= 400 && st < 500) return { tipo: "pedido." + st, status: st, error: "Pedido inválido.", codigo: "pedido_invalido" };
  return null;
}

const globalErrorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const doPedido = classificarErroDoPedido(err);
  if (doPedido) {
    (req as any).log?.warn({ tipo: doPedido.tipo, rota: String(req.path ?? "").slice(0, 200), codigo: doPedido.codigo, status: doPedido.status }, "Pedido recusado");
    if (!res.headersSent) res.status(doPedido.status).json({ error: doPedido.error, codigo: doPedido.codigo });
    return;
  }
  (req as any).log?.error({ err }, "Erro não tratado");   // o serializador (lib/logger.ts) limpa o erro
  if (!res.headersSent) {
    res.status(500).json({ error: "Erro interno." });
  }
};
app.use(globalErrorHandler);

export default app;
