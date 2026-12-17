import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(import.meta.dirname, "../../.env") });
dotenv.config();

import app from "./app";
import { logger } from "./lib/logger";
import { initSocket } from "./lib/socket";
import { startSubscriptionExpiryJob } from "./lib/subscriptionExpiry";
import { startReportEscalationJob } from "./lib/reportEscalation";
import { startBoasVindasJob } from "./lib/boasVindas";
import { avisarConfigEmail } from "./lib/email";
import { avisoChaveTotp } from "./lib/totpCripto";
import { avisoConfigKursipay } from "./lib/kursipay";
import { avisoConfigSellorapay } from "./lib/sellorapay";
import { iniciarVarredorPagamentos } from "./lib/pagamentos/varredor";
import { iniciarVarredorKursipay } from "./lib/kursipayVarredor";
import { iniciarVarredorColab } from "./lib/colab";
import { garantirAmbienteArranque } from "./lib/ambienteArranque";
import { verificarLimitesAuthArranque } from "./lib/limitesAuth";

// Falhas não tratadas: regista (o hook do logger redige erros de BD: sem query nem parâmetros) e TERMINA com
// código 1 após um pequeno atraso para o log sair; o PM2 reinicia. Nunca engole o erro e continua.
let aTerminar = false;
function terminarPorFalha(): void {
  if (aTerminar) return;
  aTerminar = true;
  setTimeout(() => process.exit(1), 500);
}
process.on("unhandledRejection", (reason) => {
  // Se o motivo não for um Error, só o tipo é registado (o valor pode conter dados).
  const err = reason instanceof Error ? reason : new Error(`Promessa rejeitada sem tratamento (valor do tipo ${typeof reason})`);
  logger.fatal({ err }, "Promessa rejeitada sem tratamento: a terminar");
  terminarPorFalha();
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Exceção não tratada: a terminar");
  terminarPorFalha();
});

if (!process.env.NODE_ENV) {
  // Falha fechada: sem NODE_ENV o servidor corre como produção (nunca como desenvolvimento).
  process.env.NODE_ENV = "production";
  logger.warn("NODE_ENV não definido — a assumir 'production'. Define NODE_ENV=development só em desenvolvimento local.");
}

// Em produção, sem as variáveis obrigatórias (ex.: BAN_HASH_PEPPER) a API não arranca (sai com código 1).
garantirAmbienteArranque();
// Email: só avisa (nunca falha) se EMAIL_TRANSPORTE=smtp e faltar configuração; lista NOMES de variáveis, nunca valores.
avisarConfigEmail();
// TOTP de admin (A4a): sem a chave ADMIN_TOTP_CHAVE (32 bytes em base64) ou com ela inválida o servidor ARRANCA na mesma; só avisa (sem valores) e as operações TOTP respondem 503.
const avisoTotp = avisoChaveTotp();
if (avisoTotp) logger.warn({ codigo: "totp_chave" }, avisoTotp);
// kursiPay: sem as chaves (ou inválidas) o servidor arranca na mesma; só avisa (nomes das variáveis, nunca valores) e as rotas da kursiPay respondem 503.
const avisoKursipay = avisoConfigKursipay();
if (avisoKursipay) logger.warn({ codigo: "kursipay_config" }, avisoKursipay);
// Sellorapay: o mesmo (só os NOMES das variáveis em falta; as rotas respondem 503).
const avisoSellorapay = avisoConfigSellorapay();
if (avisoSellorapay) logger.warn({ codigo: "sellorapay_config" }, avisoSellorapay);

const rawPort = process.env["PORT"] || "8080";
const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = app.listen(port, () => {
  logger.info({ port }, "Server listening");
});

// Limites de autenticação: teste de escrita por tipo de contador (transação revertida). Se falhar, grita «LIMITES DE AUTENTICAÇÃO COM FALHA» mas NÃO impede o arranque (há limitador em memória).
void verificarLimitesAuthArranque().catch(() => { /* nunca impede o arranque */ });

// Inicializar Socket.io (partilha a mesma porta do HTTP)
initSocket(server);

// Intervalos efetivos dos jobs (só valores numéricos, em ms; mesma regra de validação dos jobs).
logger.info(
  {
    subscriptionExpiryIntervalMs: Number(process.env.SUBSCRIPTION_EXPIRY_INTERVAL_MS) || 5 * 60 * 1000,
    reportEscalationIntervalMs: Number(process.env.REPORT_ESCALATION_INTERVAL_MS) || 5 * 60 * 1000,
  },
  "Intervalos dos jobs periódicos (ms)",
);

// Expira subscrições vencidas e notifica (nunca cobra; renovação é manual)
startSubscriptionExpiryJob();

// Avisa os admins de denúncias urgentes por tratar (1 h e 24 h); idempotente e com lock
startReportEscalationJob();
startBoasVindasJob();
// Varredor de pagamentos externos (Sellorapay): liga e confirma pagamentos «em verificação» e apanha o pagamento tardio; sem Sellorapay configurada não faz nada.
iniciarVarredorPagamentos();
// Varredor da kursiPay (PR 12): resolve os pedidos «em verificação», apanha o pagamento tardio e fecha localmente os pendentes antigos; sem kursiPay configurada não faz nada.
iniciarVarredorKursipay();
// Varredor dos convites de colaboração vencidos (PR 23): devolve a publicação à autora como rascunho; corre mesmo com a funcionalidade desligada (não deixa convites presos).
iniciarVarredorColab();

// Aumentar os limites de tempo do servidor Node.js para suportar uploads de ficheiros até 500MB (40 minutos / 2400s):
server.requestTimeout = 40 * 60 * 1000; // 2.400.000 ms (alinhado com o Nginx a 2400s)
server.timeout = 40 * 60 * 1000;        // 40 minutos de timeout de inactividade do socket
server.headersTimeout = 65 * 1000;      // 65 segundos para recepção dos headers HTTP
server.keepAliveTimeout = 60 * 1000;    // 60 segundos de keep-alive
