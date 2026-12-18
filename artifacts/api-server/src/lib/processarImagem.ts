/**
 * Otimização de imagens no envio (PR «Otimizar imagens»).
 *
 * Cada imagem enviada (publicações, stories, avatar, capa, mensagens; zona pública e privada `paid/`) é:
 *  - rodada conforme a orientação EXIF (a foto fica «de pé» mesmo sem os metadados);
 *  - limpa de TODOS os metadados (EXIF, GPS, IPTC, XMP, perfil de cor embutido…): o sharp só os mantém com `withMetadata()`, que não usamos;
 *  - reduzida para um máximo de 1600 px no lado maior (avatar: 512 px), NUNCA ampliada;
 *  - convertida para WebP (qualidade 80; PNG com transparência mantém a transparência).
 * Só a versão otimizada é guardada. Se o processamento falhar, a imagem é RECUSADA (nunca se guarda o original sem tratar).
 *
 * Fora daqui ficam GIFs (animados), WebP animados e PNG animados (mantidos tal e qual), vídeos, KYC e comprovativos (não passam por /upload).
 *
 * Robustez: `limitInputPixels` (bombas de descompressão), no máximo 2 processamentos em simultâneo (os restantes esperam), tempo-limite por imagem.
 * O módulo nativo (sharp) carrega-se na primeira utilização: se faltar no servidor, o envio de imagens é recusado com 503, o resto da API arranca na mesma.
 */
import fs from "node:fs";
import { ErroImagemInvalida, ErroImagemGrande, ErroImagemIndisponivel } from "./tipoFicheiro";

export type UsoImagem = "geral" | "avatar" | "capa";

export const LADO_MAXIMO: Record<UsoImagem, number> = { geral: 1600, avatar: 512, capa: 1600 };
export const QUALIDADE_WEBP = 80;

const numero = (v: string | undefined, def: number, min: number): number => { const n = Number(v); return Number.isFinite(n) && n >= min ? n : def; };
/** 100 megapixéis: cobre fotos de telemóvel de 108 MP; acima disto é quase de certeza uma bomba de descompressão. */
const MAX_PIXEIS = numero(process.env.IMAGEM_MAX_PIXEIS, 100_000_000, 1);
const MAX_SIMULTANEAS = 2;
const TEMPO_LIMITE_MS = numero(process.env.IMAGEM_TEMPO_LIMITE_MS, 30_000, 1);
/** Só para testes: atraso artificial dentro do processamento e ficheiro onde se regista início/fim (+/-) para medir a simultaneidade máxima. */
const ATRASO_TESTE_MS = numero(process.env.IMAGEM_ATRASO_TESTE_MS, 0, 0);
const REGISTO_TESTE = process.env.IMAGEM_REGISTO_CONCORRENCIA;

type Sharp = typeof import("sharp").default;
let sharpPromessa: Promise<Sharp> | null = null;
function carregarSharp(): Promise<Sharp> {
  sharpPromessa ??= import("sharp").then((m) => {
    const s = ((m as any).default ?? m) as Sharp;
    s.concurrency(1);     // uma tarefa de cada vez em cada thread: com 2 imagens em simultâneo, no máximo 2 threads de pixels
    s.cache({ memory: 32, files: 0, items: 20 });
    return s;
  }).catch((e) => { sharpPromessa = null; throw new ErroImagemIndisponivel(e); });
  return sharpPromessa;
}

// ── Semáforo: no máximo 2 imagens a processar; as outras esperam a vez (FIFO) ──
let ativas = 0;
const espera: Array<() => void> = [];
async function entrar(): Promise<void> {
  if (ativas < MAX_SIMULTANEAS) { ativas++; return; }
  await new Promise<void>((resolve) => espera.push(resolve));   // a vaga é passada diretamente a quem espera (ativas não desce)
}
function sair(): void {
  const proximo = espera.shift();
  if (proximo) proximo(); else ativas--;
}
export function estadoProcessamento(): { ativas: number; emEspera: number } { return { ativas, emEspera: espera.length }; }
const registar = (sinal: "+" | "-") => { if (REGISTO_TESTE) { try { fs.appendFileSync(REGISTO_TESTE, `${sinal} ${Date.now()}\n`); } catch { /* só testes */ } } };

export interface ResultadoImagem {
  /** `true` = o ficheiro de saída não foi criado (GIF, WebP/PNG animado): guardar o original tal e qual. */
  mantida: boolean;
  largura?: number;
  altura?: number;
  bytes?: number;
}

/** PNG animado (APNG): o bloco `acTL` vem antes dos dados de imagem, logo nos primeiros bytes. */
function pngAnimado(cab: Buffer): boolean { return cab.length > 40 && cab.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && cab.includes(Buffer.from("acTL")); }

async function lerInicio(ficheiro: string, n = 512): Promise<Buffer> {
  const fh = await fs.promises.open(ficheiro, "r");
  try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, 0); return b.subarray(0, bytesRead); } finally { await fh.close(); }
}

/**
 * Otimiza `entrada` para `saida` (WebP). Devolve `mantida: true` (sem criar `saida`) para formatos animados.
 * Lança ErroImagemInvalida (422), ErroImagemGrande (413) ou ErroImagemIndisponivel (503).
 */
export async function otimizarImagem(entrada: string, saida: string, uso: UsoImagem = "geral"): Promise<ResultadoImagem> {
  const cab = await lerInicio(entrada);
  // Decide-se pelos BYTES (nunca pelo tipo declarado no pedido: dizer «image/gif» não pode servir para fugir à otimização)
  if (cab.subarray(0, 3).toString("latin1") === "GIF" || pngAnimado(cab)) return { mantida: true };

  const sharp = await carregarSharp();
  await entrar();
  registar("+");
  try {
    if (ATRASO_TESTE_MS) await new Promise((r) => setTimeout(r, ATRASO_TESTE_MS));
    const abrir = () => sharp(entrada, { limitInputPixels: MAX_PIXEIS, sequentialRead: true, animated: true });
    const meta = await abrir().metadata().catch((e: unknown) => { throw traduzir(e); });
    if ((meta.pages ?? 1) > 1) return { mantida: true };   // WebP animado
    const lado = LADO_MAXIMO[uso];
    const trabalho = sharp(entrada, { limitInputPixels: MAX_PIXEIS, sequentialRead: true })
      .rotate()                                                     // orientação EXIF → pixels; depois o EXIF desaparece
      .resize({ width: lado, height: lado, fit: "inside", withoutEnlargement: true })
      .webp({ quality: QUALIDADE_WEBP, effort: 4 })                 // sem withMetadata(): nada de EXIF/GPS/ICC
      .timeout({ seconds: Math.max(1, Math.ceil(TEMPO_LIMITE_MS / 1000)) });
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const limite = new Promise<never>((_, rej) => { relogio = setTimeout(() => rej(new ErroImagemInvalida("tempo-limite")), TEMPO_LIMITE_MS + 2000); });
    try {
      const info = await Promise.race([trabalho.toFile(saida), limite]);
      return { mantida: false, largura: info.width, altura: info.height, bytes: info.size };
    } finally { clearTimeout(relogio); }
  } catch (e) {
    await fs.promises.unlink(saida).catch(() => undefined);
    if (e instanceof ErroImagemInvalida || e instanceof ErroImagemGrande || e instanceof ErroImagemIndisponivel) throw e;
    throw traduzir(e);
  } finally {
    registar("-");
    sair();
  }
}

function traduzir(e: unknown): Error {
  const msg = String((e as Error)?.message ?? e);
  if (/pixel limit/i.test(msg)) return new ErroImagemGrande();
  return new ErroImagemInvalida(msg);
}
