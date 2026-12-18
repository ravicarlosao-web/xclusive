/**
 * Tipo REAL de um ficheiro enviado: lê os primeiros bytes («magic numbers»), sem confiar no nome nem no cabeçalho `Content-Type` do pedido.
 * Só o /api/upload usa isto. Devolve a família e o tipo MIME certo, ou `heic` (formato de foto do iPhone, que o servidor não aceita), ou `null`.
 */
export type TipoReal =
  | { familia: "imagem"; mime: "image/jpeg" | "image/png" | "image/gif" | "image/webp" }
  | { familia: "video"; mime: "video/mp4" | "video/quicktime" | "video/webm" }
  | { familia: "heic" };

/** Bytes de cabeçalho suficientes para decidir (a «ftyp» do MP4/MOV/HEIC lê-se até ao byte 12 + marcas). */
export const BYTES_CABECALHO = 32;

export function detetarTipoReal(b: Buffer): TipoReal | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { familia: "imagem", mime: "image/jpeg" };
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { familia: "imagem", mime: "image/png" };
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1"))) return { familia: "imagem", mime: "image/gif" };
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return { familia: "imagem", mime: "image/webp" };
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { familia: "video", mime: "video/webm" };
  if (b.length >= 12 && b.subarray(4, 8).toString("latin1") === "ftyp") {
    const marca = b.subarray(8, 12).toString("latin1");
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|heif)$/.test(marca)) return { familia: "heic" };
    if (marca === "qt  ") return { familia: "video", mime: "video/quicktime" };
    return { familia: "video", mime: "video/mp4" };   // isom, mp41, mp42, avc1, M4V, 3gp… (o servidor recodifica sempre para MP4)
  }
  return null;
}

/** Erro de tipo: a rota responde 415 com esta mensagem em português (nunca o erro genérico). */
export class ErroTipoFicheiro extends Error {
  readonly status = 415;
  readonly codigo = "tipo_nao_suportado";
  constructor(readonly ficheiro: string, readonly heic: boolean) {
    const nome = nomeCurto(ficheiro);
    super(heic
      ? `A foto "${nome}" está em formato HEIC/HEIF, que não é suportado. Converte-a para JPG (ou escolhe outra foto) e tenta de novo.`
      : `O ficheiro "${nome}" não é uma imagem ou vídeo suportado. Usa JPG, PNG, WEBP, GIF, MP4, MOV ou WEBM.`);
    this.name = "ErroTipoFicheiro";
  }
}
export function nomeCurto(n: string): string { const s = String(n ?? "").replace(/[\u0000-\u001f"]/g, "").trim(); return s.length > 60 ? s.slice(0, 57) + "…" : s || "sem nome"; }

/** Ficheiro acima do limite de tamanho: a rota responde 413 em português (nunca o erro genérico). Nunca leva caminhos nem detalhes internos. */
export class ErroTamanhoFicheiro extends Error {
  readonly status = 413;
  readonly codigo = "ficheiro_demasiado_grande";
  constructor(readonly ficheiro: string, readonly mime: string, /** Limite que se aplica a ESTE ficheiro (imagem ≠ vídeo). */ readonly limiteMb?: number) { super("ficheiro demasiado grande"); this.name = "ErroTamanhoFicheiro"; }
}

/** Envio parado (sem bytes durante o tempo de inatividade): 408 em português. */
export class ErroInatividade extends Error { readonly status = 408; readonly codigo = "envio_parado"; constructor() { super("envio parado"); this.name = "ErroInatividade"; } }
/** Sem espaço temporário no servidor: 503 em português (sem detalhes). */
export class ErroSemEspaco extends Error { readonly status = 503; readonly codigo = "sem_espaco_temporario"; constructor() { super("sem espaço temporário"); this.name = "ErroSemEspaco"; } }
/** A conversão do vídeo (FFmpeg) passou do tempo-limite e foi terminada: 422 em português (PR 30). */
export class ErroConversaoVideo extends Error { readonly status = 422; readonly codigo = "conversao_demorou_demais"; constructor() { super("conversão de vídeo demorou demais"); this.name = "ErroConversaoVideo"; } }
/** A imagem não pôde ser processada (corrompida, formato estranho, tempo-limite): 422 em português. Nunca se guarda o original sem tratar. */
export class ErroImagemInvalida extends Error { readonly status = 422; readonly codigo = "imagem_invalida"; constructor(readonly motivo = "") { super("imagem não processável"); this.name = "ErroImagemInvalida"; } }
/** Imagem com pixéis a mais (bomba de descompressão): 413 em português. */
export class ErroImagemGrande extends Error { readonly status = 413; readonly codigo = "imagem_dimensoes_excessivas"; constructor() { super("imagem com dimensões excessivas"); this.name = "ErroImagemGrande"; } }
/** O módulo de imagens não está disponível no servidor: 503 (a imagem é recusada, nunca guardada sem tratar). */
export class ErroImagemIndisponivel extends Error { readonly status = 503; readonly codigo = "imagem_indisponivel"; constructor(readonly causa?: unknown) { super("processamento de imagens indisponível"); this.name = "ErroImagemIndisponivel"; } }
/** Fila de recodificação cheia: 503 em português. */
export class ErroServidorOcupado extends Error { readonly status = 503; readonly codigo = "servidor_ocupado"; constructor() { super("servidor ocupado"); this.name = "ErroServidorOcupado"; } }
