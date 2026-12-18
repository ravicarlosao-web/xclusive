/**
 * POST /api/upload
 * Recebe ficheiros multipart (imagens e vídeos), envia-os para Bunny Storage e devolve URLs BunnyCDN.
 * Máximo: 10 ficheiros, 500 MB cada.
 */

import { Router, type RequestHandler } from "express";
import multer from "multer";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { BYTES_CABECALHO, detetarTipoReal, ErroConversaoVideo, ErroImagemGrande, ErroImagemIndisponivel, ErroImagemInvalida, ErroInatividade, ErroSemEspaco, ErroServidorOcupado, ErroTamanhoFicheiro, ErroTipoFicheiro, nomeCurto } from "../lib/tipoFicheiro";
import { requireAuth, type AuthRequest } from "../lib/auth";
import { logger } from "../lib/logger";
import { otimizarImagem, type UsoImagem } from "../lib/processarImagem";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  createStorageKey,
  deleteFile,
  deletePrivate,
  getPublicUrl,
  isPaidKey,
  isPrivateStorageConfigured,
  isStorageConfigured,
  uploadFileStream,
  uploadPrivateStream,
  urlMedia,
} from "../lib/storage";

const router = Router();
/** Tamanho máximo de cada ficheiro. Em produção são 500 MB; `UPLOAD_MAX_MB` existe só para os testes não precisarem de ficheiros enormes. */
const LIMITE_PADRAO_MB = 500;
const LIMITE_MB = Number(process.env.UPLOAD_MAX_MB) > 0 ? Number(process.env.UPLOAD_MAX_MB) : LIMITE_PADRAO_MB;
const MAX_UPLOAD_SIZE_BYTES = LIMITE_MB * 1024 * 1024;
const MAX_FICHEIROS = 10;
/**
 * Imagens: 25 MB (as fotos de telemóvel pesam 2–12 MB em JPEG; 25 MB cobre as de 108 MP e as capturas PNG grandes). Nunca acima do limite geral.
 * `UPLOAD_MAX_IMAGEM_MB` existe para afinar/testar; por omissão 25. Vídeos: o limite geral (500 MB). Capa (5 MB) e imagem de mensagem (10 MB) têm os seus limites noutros sítios.
 */
const LIMITE_IMAGEM_PADRAO_MB = 25;
const LIMITE_IMAGEM_MB = Math.min(LIMITE_MB, Number(process.env.UPLOAD_MAX_IMAGEM_MB) > 0 ? Number(process.env.UPLOAD_MAX_IMAGEM_MB) : LIMITE_IMAGEM_PADRAO_MB);
const MAX_IMAGEM_BYTES = LIMITE_IMAGEM_MB * 1024 * 1024;
const limiteMbDe = (mime: string): number => (mime.startsWith("video/") ? LIMITE_MB : LIMITE_IMAGEM_MB);
/** Sem um único byte durante este tempo, o envio é cortado e o temporário apagado (ligações paradas não prendem disco). */
const INATIVIDADE_MS = Number(process.env.UPLOAD_INATIVIDADE_MS) > 0 ? Number(process.env.UPLOAD_INATIVIDADE_MS) : 120_000;
/** Pedidos de envio em curso: por utilizador e por IP (contadores em memória, libertados sempre no fim do pedido). */
const MAX_SIMULTANEOS_UTILIZADOR = Number(process.env.UPLOAD_MAX_SIMULTANEOS) > 0 ? Number(process.env.UPLOAD_MAX_SIMULTANEOS) : 3;
const MAX_SIMULTANEOS_IP = Number(process.env.UPLOAD_MAX_SIMULTANEOS_IP) > 0 ? Number(process.env.UPLOAD_MAX_SIMULTANEOS_IP) : 10;

const ALLOWED_MIME = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif",
  "video/mp4", "video/quicktime", "video/webm",
]);

interface CustomMulterFile extends Express.Multer.File {
  storageKey?: string;
  streamBytes?: number;
}

const UPLOAD_TMP_DIR = process.env.UPLOAD_TMP_DIR || os.tmpdir();
try { fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true }); } catch { /* o primeiro envio falha com erro claro se a pasta não for escrevível */ }

/** Só ficheiros temporários NOSSOS (nome exato `xclusive_<uuid>_raw.<ext>` / `_faststart.mp4`), só nesta pasta e só se forem antigos. */
const NOME_TEMPORARIO = /^xclusive_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_(raw\.[a-z0-9]+|faststart\.mp4)$/;
export async function limparTemporariosAntigos(maxIdadeMs = 60 * 60 * 1000): Promise<number> {
  let apagados = 0;
  try {
    for (const nome of await fs.promises.readdir(UPLOAD_TMP_DIR)) {
      if (!NOME_TEMPORARIO.test(nome)) continue;
      const caminho = path.join(UPLOAD_TMP_DIR, nome);
      try {
        const st = await fs.promises.lstat(caminho);
        if (st.isFile() && Date.now() - st.mtimeMs > maxIdadeMs) { await fs.promises.unlink(caminho); apagados++; }
      } catch { /* já desapareceu */ }
    }
  } catch { /* pasta ilegível: nada a limpar */ }
  if (apagados > 0) logger.info({ apagados }, "Temporários de upload antigos removidos");
  return apagados;
}
void limparTemporariosAntigos();                                   // ao arrancar
setInterval(() => { void limparTemporariosAntigos(); }, 30 * 60 * 1000).unref();   // e de meia em meia hora

/**
 * Checks if there is enough free disk space in the temporary directory.
 * Requires at least 2.5x the requested file buffer size + 500 MB safety buffer.
 */
async function checkAvailableDiskSpace(requiredBytes: number): Promise<boolean> {
  try {
    if (typeof fs.promises.statfs === "function") {
      const stats = await fs.promises.statfs(UPLOAD_TMP_DIR);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      const minRequired = requiredBytes * 2.5 + 500 * 1024 * 1024;
      return freeBytes >= minRequired;
    }
    return true;
  } catch {
    return true;
  }
}

class TranscodeQueue {
  private queue: Array<() => void> = [];
  private active = 0;
  private maxActive = 1;
  private maxQueue = 3;
  /** Vídeos de cada pedido (`dono`) que estão a converter ou à espera: um pedido já admitido (um carrossel com vários vídeos) não é recusado a meio. */
  private porDono = new Map<object, number>();

  /**
   * `dono` = o pedido de envio. A fila cheia recusa (503) um pedido NOVO; mas um pedido que já tem vídeos na fila (um carrossel de até 10 ficheiros num só envio)
   * continua a ser aceite: os restantes vídeos esperam a sua vez. Antes, com 5 ou mais vídeos no mesmo envio o 5.º dava «servidor ocupado» mesmo sem mais ninguém a usá-lo.
   */
  async enqueue<T>(task: () => Promise<T>, dono?: object): Promise<T> {
    if (this.queue.length >= this.maxQueue && !(dono && (this.porDono.get(dono) ?? 0) > 0)) {
      throw new ErroServidorOcupado();
    }
    if (dono) this.porDono.set(dono, (this.porDono.get(dono) ?? 0) + 1);

    return new Promise<T>((resolve, reject) => {
      const run = async () => {
        this.active++;
        try {
          const result = await task();
          resolve(result);
        } catch (e) {
          reject(e);
        } finally {
          this.active--;
          if (dono) { const n = (this.porDono.get(dono) ?? 1) - 1; if (n > 0) this.porDono.set(dono, n); else this.porDono.delete(dono); }
          this.next();
        }
      };

      if (this.active < this.maxActive) {
        run();
      } else {
        this.queue.push(run);
      }
    });
  }

  next() {
    if (this.active < this.maxActive && this.queue.length > 0) {
      const task = this.queue.shift();
      if (task) task();
    }
  }
  
  getStatus() {
    return { active: this.active, queued: this.queue.length };
  }
}

const videoQueue = new TranscodeQueue();

/**
 * Transcodes video to H.264, scales to max 1080p, applies CRF compression,
 * and relocates the moov atom with +faststart.
 */
/**
 * Tempo-limite da conversão (PR 30): 20 minutos por vídeo, contados desde que o FFmpeg arranca (não conta a espera na fila). Passado esse tempo o processo é MORTO (SIGKILL),
 * e o envio falha com ErroConversaoVideo (422 em português; `terminar` apaga os temporários, entrada e saída parcial): um FFmpeg encravado nunca prende a fila nem o CPU da API.
 * `VIDEO_TRANSCODE_TIMEOUT_MS` só existe para os testes (aceita 100 ms a 2 h; fora disso vale o padrão).
 */
const FFMPEG_TIMEOUT_PADRAO_MS = 20 * 60 * 1000;
const ffmpegTimeoutMs = (): number => { const n = Number(process.env.VIDEO_TRANSCODE_TIMEOUT_MS); return Number.isFinite(n) && n >= 100 && n <= 2 * 60 * 60 * 1000 ? n : FFMPEG_TIMEOUT_PADRAO_MS; };

function transcodeAndFaststart(inputPath: string, outputPath: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const crf = process.env.VIDEO_TRANSCODE_CRF || "23";
    const ffmpeg = spawn("ffmpeg", [
      "-y",
      "-i", inputPath,
      "-vf", "scale=w='min(iw,1920)':h='min(ih,1080)':force_original_aspect_ratio=decrease",
      "-c:v", "libx264",
      "-crf", crf,
      "-preset", "fast",
      "-c:a", "aac",
      "-movflags", "+faststart",
      outputPath,
    ]);

    let stderr = "", terminado = false;
    const relogio = setTimeout(() => {
      if (terminado) return; terminado = true;
      try { ffmpeg.kill("SIGKILL"); } catch { /* já terminou */ }
      logger.error({ codigo: "ffmpeg_timeout", limiteMs: ffmpegTimeoutMs() }, "FFmpeg: a conversão passou do tempo-limite e o processo foi terminado");
      reject(new ErroConversaoVideo());
    }, ffmpegTimeoutMs());
    relogio.unref?.();
    ffmpeg.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    ffmpeg.on("close", (code) => {
      clearTimeout(relogio); if (terminado) return; terminado = true;
      if (code === 0) {
        resolve(true);
      } else {
        logger.warn({ code, stderrBytes: stderr.length }, "FFmpeg transcode falhou; a usar vídeo original");
        resolve(false);
      }
    });

    ffmpeg.on("error", (err) => {
      clearTimeout(relogio); if (terminado) return; terminado = true;
      logger.warn({ err: (err as Error).message }, "FFmpeg não disponível no servidor; a enviar vídeo original");
      resolve(false);
    });
  });
}

/** Apaga um objecto na zona certa: "paid/..." → privada, restantes → pública. */
function removeObject(key: string): Promise<void> {
  return isPaidKey(key) ? deletePrivate(key) : deleteFile(key);
}

/** `?privado=1`: ficheiros de posts exclusivos vão para a zona privada (paid/<userId>/...). */
const isPrivateUpload = (req: { query: Record<string, unknown> }): boolean => req.query.privado === "1";

const requirePrivateUploadAccess: RequestHandler = async (req, res, next) => {
  if (!isPrivateUpload(req)) {
    next();
    return;
  }
  if (!isPrivateStorageConfigured()) {
    res.status(503).json({ error: "Armazenamento privado de media não está configurado." });
    return;
  }
  const [author] = await db
    .select({ tipoConta: usersTable.tipoConta, verificado: usersTable.verificado })
    .from(usersTable)
    .where(eq(usersTable.id, (req as AuthRequest).userId!));
  if (!author || author.tipoConta !== "criador" || !author.verificado) {
    res.status(403).json({ error: "Apenas criadores verificados podem publicar conteúdo exclusivo." });
    return;
  }
  next();
};

const requireStorage: RequestHandler = (req, res, next) => {
  if (isPrivateUpload(req)) {
    next();
    return;
  }
  if (!isStorageConfigured()) {
    res.status(503).json({ error: "Armazenamento de media não está configurado." });
    return;
  }
  next();
};

/** Lê só os primeiros bytes do ficheiro temporário (tipo real); nunca o ficheiro inteiro. */
async function lerCabecalho(caminho: string): Promise<Buffer> {
  const fh = await fs.promises.open(caminho, "r");
  try {
    const b = Buffer.alloc(BYTES_CABECALHO);
    const { bytesRead } = await fh.read(b, 0, BYTES_CABECALHO, 0);
    return b.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/**
 * Motor de armazenamento ÚNICO (imagens e vídeos): NENHUM ficheiro fica inteiro em memória.
 *  1. o corpo do pedido vai para um ficheiro temporário em disco (`UPLOAD_TMP_DIR`), com limite por tipo e corte por inatividade;
 *  2. o tipo REAL confirma-se lendo o início desse ficheiro (415 se não for o que diz ser);
 *  3. vídeos: FFmpeg (+faststart); imagens: seguem tal e qual;
 *  4. envia-se em stream para o armazenamento final (CDN) e o temporário é apagado SEMPRE (sucesso, falha, cancelamento, inatividade).
 * Em erro, o que já estava no destino é apagado (aqui e, para os ficheiros anteriores do mesmo pedido, pelo multer através de `_removeFile`).
 */
/** `?uso=avatar|capa` escolhe o tamanho máximo da imagem (avatar 512 px); sem isso, 1600 px. */
function usoDoPedido(req: unknown): UsoImagem {
  const u = String((req as { query?: Record<string, unknown> }).query?.uso ?? "");
  return u === "avatar" || u === "capa" ? u : "geral";
}

const discoStorage: multer.StorageEngine = {
  _handleFile: async (req, file, cb) => {
    const eVideo = file.mimetype.startsWith("video/");
    const limiteBytes = eVideo ? MAX_UPLOAD_SIZE_BYTES : MAX_IMAGEM_BYTES;
    if (!(await checkAvailableDiskSpace(limiteBytes))) { cb(new ErroSemEspaco()); return; }

    const uuid = randomUUID();
    const extensao = file.mimetype.split("/")[1] ?? "bin";
    const entrada = path.join(UPLOAD_TMP_DIR, `xclusive_${uuid}_raw.${extensao.replace(/[^a-z0-9]/gi, "") || "bin"}`);
    const saida = path.join(UPLOAD_TMP_DIR, `xclusive_${uuid}_faststart.mp4`);
    const privado = isPrivateUpload(req);
    const otimizada = path.join(UPLOAD_TMP_DIR, `xclusive_${uuid}_otimizada.webp`);
    const prefixoChave = privado ? `paid/${(req as AuthRequest).userId}` : `users/${(req as AuthRequest).userId}/media`;
    let chave = createStorageKey(prefixoChave, eVideo ? "mp4" : extensao);   // imagens otimizadas passam a `.webp` (mais abaixo)
    const uso = usoDoPedido(req);
    const apagarTemporarios = () => Promise.allSettled([fs.promises.unlink(entrada), fs.promises.unlink(saida), fs.promises.unlink(otimizada)].map((p) => p.catch(() => undefined)));

    const escrita = fs.createWriteStream(entrada);
    let bytes = 0, concluido = false, noDestino = false, relogio: ReturnType<typeof setTimeout> | undefined;
    const terminar = (err: Error | null, info?: Record<string, unknown>) => {
      if (concluido) return; concluido = true;
      clearTimeout(relogio); req.off("close", aoFecharPedido);
      if (err) {
        escrita.destroy();
        if (noDestino) void removeObject(chave).catch(() => undefined);
        void apagarTemporarios();
        cb(err);
      } else cb(null, info);
    };
    // O multer aborta com «LIMIT_FILE_SIZE» sem dizer qual foi o ficheiro: guarda-se aqui o que rebentou o limite (e quantos ficheiros já tinham começado)
    const marcarExcedeu = () => { const u = (req as any).__upload as { n: number; excedeu?: { nome: string; mime: string; n: number } } | undefined; if (u && !u.excedeu) u.excedeu = { nome: file.originalname, mime: file.mimetype, n: u.n }; };
    const rearmar = () => {
      clearTimeout(relogio);
      relogio = setTimeout(() => {
        // O multer só entrega o erro quando o pedido acaba de chegar, e um cliente parado nunca o acaba: responde-se já (e a ligação fecha) e só depois se limpa
        const res = (req as any).res as import("express").Response | undefined;
        if (res && !res.headersSent) { res.set("Connection", "close"); res.status(408).json({ error: "O envio ficou parado e foi cancelado. Tenta novamente.", codigo: "envio_parado" }); }
        terminar(new ErroInatividade());
      }, INATIVIDADE_MS);
      relogio.unref?.();
    };
    const aoFecharPedido = () => { if (!concluido && !(req as any).complete) terminar(new Error("Request aborted")); };   // cancelamento do cliente
    req.once("close", aoFecharPedido);
    rearmar();

    file.stream.on("data", (pedaco: Buffer) => {
      bytes += pedaco.length; rearmar();
      if (!eVideo && bytes > MAX_IMAGEM_BYTES) { marcarExcedeu(); terminar(new ErroTamanhoFicheiro(file.originalname, file.mimetype, LIMITE_IMAGEM_MB)); file.stream.unpipe(escrita); file.stream.resume(); }
    });
    file.stream.on("limit", () => { marcarExcedeu(); terminar(new ErroTamanhoFicheiro(file.originalname, file.mimetype, LIMITE_MB)); file.stream.unpipe(escrita); file.stream.resume(); });
    file.stream.on("error", (e) => terminar(e));
    escrita.on("error", (e) => terminar(e));
    file.stream.pipe(escrita);

    escrita.on("finish", async () => {
      clearTimeout(relogio);   // PR 30: o corpo já chegou todo; o relógio de inatividade (120 s) só vale ENQUANTO o cliente envia. Sem isto, qualquer conversão ou envio ao CDN com mais de 2 min dava «envio parado» (408) e o tempo-limite de 20 min do FFmpeg nunca chegava a valer.
      if (concluido) { void apagarTemporarios(); return; }
      try {
        const real = detetarTipoReal(await lerCabecalho(entrada));
        if (real?.familia !== (eVideo ? "video" : "imagem")) { terminar(new ErroTipoFicheiro(file.originalname, real?.familia === "heic")); return; }

        let origem = entrada;
        if (eVideo) {
          const otimizado = await videoQueue.enqueue(() => transcodeAndFaststart(entrada, saida), req);   // «Servidor ocupado» → 503
          if (otimizado) origem = saida;
        }
        let tipoMime = eVideo ? "video/mp4" : file.mimetype;
        if (!eVideo) {
          // Imagens: orientação EXIF aplicada, metadados (EXIF/GPS) removidos, máx. 1600 px (avatar 512), WebP. Falha → recusa (nunca se guarda o original sem tratar).
          const r = await otimizarImagem(entrada, otimizada, uso);
          if (!r.mantida) { origem = otimizada; tipoMime = "image/webp"; chave = createStorageKey(prefixoChave, "webp"); }
          else if (real.familia === "imagem") { tipoMime = real.mime; chave = createStorageKey(prefixoChave, real.mime.split("/")[1]!); }   // GIF / WebP / PNG animados: tal e qual, com o tipo REAL
        }
        if (concluido) { void apagarTemporarios(); return; }   // o cliente desistiu enquanto o FFmpeg/a otimização trabalhava
        const tamanho = (await fs.promises.stat(origem)).size;
        const leitura = fs.createReadStream(origem);
        noDestino = true;   // a partir daqui um erro tem de apagar o destino
        if (privado) await uploadPrivateStream(leitura, chave, tipoMime, undefined, tamanho); else await uploadFileStream(leitura, chave, tipoMime, undefined, tamanho);
        if (concluido) { void removeObject(chave).catch(() => undefined); void apagarTemporarios(); return; }
        const guardado = { path: chave, size: tamanho, storageKey: chave, streamBytes: tamanho };
        noDestino = false;
        void apagarTemporarios();
        terminar(null, guardado);
      } catch (e) {
        terminar(e as Error);
      }
    });
  },
  _removeFile: (_req, file, cb) => {
    const key = (file as CustomMulterFile).storageKey;
    if (key) {
      void removeObject(key).catch(() => undefined).finally(() => cb(null));
    } else {
      cb(null);
    }
  },
};

const upload = multer({
  storage: discoStorage,
  limits: { fileSize: MAX_UPLOAD_SIZE_BYTES, files: MAX_FICHEIROS },
  fileFilter: (req, file, cb) => {
    // Regista o ficheiro que está a ser lido: se o limite de tamanho rebentar, é este (o multer não diz o nome)
    const estado = ((req as any).__upload ??= { n: 0, nome: "", mime: "" }) as { n: number; nome: string; mime: string };
    estado.n++; estado.nome = file.originalname; estado.mime = file.mimetype;
    if (ALLOWED_MIME.has(file.mimetype)) return cb(null, true);
    cb(new ErroTipoFicheiro(file.originalname, /^image\/hei[cf]/i.test(file.mimetype) || /\.hei[cf]$/i.test(file.originalname)));
  },
});

/** «O vídeo "x" tem cerca de 620 MB e o limite é 500 MB.» (o tamanho só quando é fiável: um único ficheiro no pedido). */
function textoTamanho(req: { headers: Record<string, unknown> }, nome: string, mime: string, nFicheiros: number, limiteMb: number): string {
  const cl = Number(req.headers["content-length"]);
  const tipo = mime.startsWith("video/") ? "O vídeo" : mime.startsWith("image/") ? "A imagem" : "O ficheiro";
  if (nFicheiros === 1 && Number.isFinite(cl) && cl > 0) {
    const mb = Math.max(limiteMb + 1, Math.round((cl - 1024) / (1024 * 1024)));   // menos o cabeçalho multipart; nunca abaixo do limite
    return `${tipo} "${nomeCurto(nome)}" tem cerca de ${mb} MB e o limite é ${limiteMb} MB.`;
  }
  return `${tipo} "${nomeCurto(nome)}" é maior do que o limite de ${limiteMb} MB.`;
}

/**
 * Erros ao ler o envio → respostas em português, sem detalhes internos (o log do servidor guarda só o código, sem nomes de ficheiros):
 *  tipo recusado → 415; ficheiro acima do limite → 413; demasiados ficheiros, campo inesperado ou envio mal formado → 400;
 *  pedido interrompido pelo cliente → sem resposta nem ruído. Tudo o resto segue para o tratador global (500) como sempre.
 */
const receberFicheiros: RequestHandler = (req, res, next) => {
  upload.array("files", MAX_FICHEIROS)(req, res, (err?: unknown) => {
    if (!err) { next(); return; }
    const e = err as { code?: string; message?: string; field?: string };
    const responder = (status: number, corpo: Record<string, unknown>, aviso: string) => {
      (req as any).log?.warn({ rota: "/upload", codigo: corpo.codigo, status }, aviso);
      if (!res.headersSent) res.status(status).json(corpo);
    };
    if (err instanceof ErroTipoFicheiro) { responder(415, { error: err.message, codigo: err.codigo, ficheiro: err.ficheiro.slice(0, 120) }, "Ficheiro recusado: tipo não suportado"); return; }
    if (e.message === "Request aborted" || e.code === "ECONNRESET" || e.code === "ECONNABORTED" || !res.socket || res.socket.destroyed) {
      (req as any).log?.info({ rota: "/upload" }, "Envio interrompido pelo cliente");
      return;
    }
    if (err instanceof ErroTamanhoFicheiro || e.code === "LIMIT_FILE_SIZE") {
      const u = (req as any).__upload as { excedeu?: { nome: string; mime: string; n: number } } | undefined;
      const nome = err instanceof ErroTamanhoFicheiro ? err.ficheiro : (u?.excedeu?.nome ?? "");
      const mime = err instanceof ErroTamanhoFicheiro ? err.mime : (u?.excedeu?.mime ?? "");
      const limite = err instanceof ErroTamanhoFicheiro && err.limiteMb ? err.limiteMb : limiteMbDe(mime);
      responder(413, { error: textoTamanho(req, nome, mime, (req as any).__upload?.excedeu?.n ?? (req as any).__upload?.n ?? 0, limite), codigo: "ficheiro_demasiado_grande", ficheiro: nomeCurto(nome).slice(0, 120), limiteMb: limite }, "Ficheiro recusado: acima do limite de tamanho");
      return;
    }
    if (err instanceof ErroConversaoVideo) { responder(422, { error: "O vídeo demorou demasiado a ser processado e o envio foi cancelado. Tenta outra vez com um vídeo mais curto ou mais leve.", codigo: err.codigo }, "Envio recusado: a conversão do vídeo passou do tempo-limite"); return; }
    if (err instanceof ErroImagemInvalida) { responder(422, { error: "Não foi possível processar a imagem. Tenta outra.", codigo: err.codigo }, "Imagem recusada: não foi possível processar"); return; }
    if (err instanceof ErroImagemGrande) { responder(413, { error: "A imagem tem dimensões demasiado grandes. Tenta outra mais pequena.", codigo: err.codigo }, "Imagem recusada: demasiados pixéis"); return; }
    if (err instanceof ErroImagemIndisponivel) { (req as any).log?.error({ rota: "/upload" }, "Processamento de imagens indisponível no servidor"); responder(503, { error: "O servidor não consegue processar imagens neste momento. Tenta novamente daqui a pouco.", codigo: err.codigo }, "Imagem recusada: processamento indisponível"); return; }
    if (err instanceof ErroInatividade) { responder(408, { error: "O envio ficou parado e foi cancelado. Tenta novamente.", codigo: err.codigo }, "Envio recusado: sem dados durante demasiado tempo"); return; }
    if (err instanceof ErroSemEspaco || err instanceof ErroServidorOcupado) { responder(503, { error: err instanceof ErroServidorOcupado ? "O servidor está ocupado a processar vídeos. Tenta novamente daqui a alguns minutos." : "O servidor não consegue receber ficheiros neste momento. Tenta novamente daqui a pouco.", codigo: err.codigo }, "Envio recusado: servidor sem capacidade"); return; }
    if (e.code === "LIMIT_FILE_COUNT") { responder(400, { error: `Podes enviar no máximo ${MAX_FICHEIROS} ficheiros de cada vez.`, codigo: "demasiados_ficheiros" }, "Envio recusado: demasiados ficheiros"); return; }
    if (e.code === "LIMIT_UNEXPECTED_FILE" || (typeof e.code === "string" && e.code.startsWith("LIMIT_")) || /multipart|boundary|end of form|malformed/i.test(String(e.message ?? ""))) {
      responder(400, { error: "Não foi possível ler o envio. Atualiza a página e tenta novamente.", codigo: "envio_invalido" }, "Envio recusado: pedido inválido");
      return;
    }
    next(err as Error);
  });
};

/**
 * Envios em curso por utilizador (3) e por IP (10): contadores em memória (processo único), SEMPRE libertados no fim do pedido (sucesso, erro ou desconexão).
 * Acima do limite: 429 com Retry-After, antes de ler o corpo. Sem tabelas nem migração.
 */
const emCursoUtilizador = new Map<number, number>();
const emCursoIp = new Map<string, number>();
const subir = <K,>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);
const descer = <K,>(m: Map<K, number>, k: K) => { const n = (m.get(k) ?? 0) - 1; if (n > 0) m.set(k, n); else m.delete(k); };
const limitarEnviosEmCurso: RequestHandler = (req, res, next) => {
  const uid = (req as AuthRequest).userId!;
  const ip = req.ip ?? "desconhecido";
  const recusar = (texto: string) => {
    res.set("Retry-After", "10"); res.set("Connection", "close");
    (req as any).log?.warn({ rota: "/upload", codigo: "envios_em_curso" }, "Envio recusado: demasiados envios em curso");
    res.status(429).json({ error: texto, codigo: "envios_em_curso" });
  };
  if ((emCursoUtilizador.get(uid) ?? 0) >= MAX_SIMULTANEOS_UTILIZADOR) { recusar("Tens demasiados envios em curso. Espera que terminem."); return; }
  if ((emCursoIp.get(ip) ?? 0) >= MAX_SIMULTANEOS_IP) { recusar("Há demasiados envios em curso a partir desta ligação. Espera que terminem."); return; }
  subir(emCursoUtilizador, uid); subir(emCursoIp, ip);
  let libertado = false;
  const libertar = () => { if (libertado) return; libertado = true; descer(emCursoUtilizador, uid); descer(emCursoIp, ip); };
  res.once("close", libertar);   // `close` dispara SEMPRE (resposta enviada, erro ou cliente desligado)
  res.once("finish", libertar);
  next();
};

router.post(
  "/upload",
  requireAuth,
  limitarEnviosEmCurso,
  requirePrivateUploadAccess,
  requireStorage,
  receberFicheiros,
  async (req: AuthRequest, res): Promise<void> => {
    const privado = isPrivateUpload(req);
    if (!privado && !isStorageConfigured()) {
      res.status(503).json({ error: "Armazenamento de media não está configurado." });
      return;
    }

    const files = req.files as CustomMulterFile[];
    // O cliente cancelou ou perdeu a ligação enquanto o servidor ainda processava (ex.: a recodificar um vídeo): ninguém vai receber os URLs,
    // por isso os ficheiros já guardados seriam órfãos. Apaga-os e termina.
    const clienteSaiu = (): boolean => !res.socket || res.socket.destroyed;
    const chavesDe = (l: CustomMulterFile[]) => l.map((f) => f.storageKey || (f as any).path).filter((k): k is string => typeof k === "string" && k !== "");
    if (clienteSaiu()) {
      await Promise.allSettled(chavesDe(files ?? []).map((k) => removeObject(k)));
      return;
    }
    if (!files || files.length === 0) {
      res.status(400).json({ error: "Nenhum ficheiro enviado.", codigo: "sem_ficheiros" });
      return;
    }

    // Os ficheiros já foram guardados no destino pelo motor de armazenamento (em stream, a partir do disco).
    const uploaded = files.map((file) => {
      const key = file.storageKey || (file as any).path as string;
      const isVideo = file.mimetype.startsWith("video/");
      return {
        // Privado: pseudo-URL; a chave é validada (prefixo do autor) ao criar o post.
        // url = valor a GUARDAR (canónico, sem token); urlVisualizacao = URL assinado para MOSTRAR já.
        url: privado ? `private://${key}` : getPublicUrl(key),
        urlVisualizacao: privado ? urlMedia(key) : urlMedia(getPublicUrl(key)),
        tipo: isVideo ? "video" : "imagem",
        size: file.streamBytes ?? file.size ?? 0,
      };
    });
    res.on("close", () => { if (!res.writableFinished) void Promise.allSettled(chavesDe(files).map((k) => removeObject(k))); });   // a ligação caiu antes de a resposta chegar
    res.status(201).json({ files: uploaded });
  },
);

// PR 30: exige sessão (antes era público e mostrava a carga de vídeo do servidor a qualquer pessoa).
router.get("/upload/queue-status", requireAuth, (req, res) => {
  res.json(videoQueue.getStatus());
});

export default router;
