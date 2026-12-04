/**
 * Limites de tamanho dos ficheiros enviados: UMA só fonte para o cliente (publicar, avatar, capa).
 * `LIMITE_UPLOAD_MB` repete o do servidor (routes/upload.ts, 500 MB por ficheiro, 10 ficheiros por pedido); quem muda um muda o outro.
 */
export const LIMITE_UPLOAD_MB = 500;
export const LIMITE_UPLOAD_BYTES = LIMITE_UPLOAD_MB * 1024 * 1024;
export const MAX_FICHEIROS_UPLOAD = 10;
/** A capa (banner do perfil) tem um limite próprio, mais baixo, só validado no cliente. */
export const LIMITE_CAPA_MB = 5;

/** «620 MB» (arredondado para cima, mínimo 1). */
export function tamanhoEmMb(bytes: number): string { return `${Math.max(1, Math.ceil(bytes / (1024 * 1024)))} MB`; }

/** Se o ficheiro passa o limite: «O vídeo "nome" tem 620 MB e o limite é 500 MB.»; senão null. A mesma frase do servidor, para o ficheiro nunca sair do aparelho. */
export function avisoFicheiroGrande(f: { name: string; size: number; type: string }, limiteMb: number = LIMITE_UPLOAD_MB): string | null {
  if (f.size <= limiteMb * 1024 * 1024) return null;
  const tipo = f.type.startsWith('video/') ? 'O vídeo' : f.type.startsWith('image/') ? 'A imagem' : 'O ficheiro';
  const nome = f.name.length > 60 ? `${f.name.slice(0, 57)}…` : f.name;
  return `${tipo} "${nome}" tem ${tamanhoEmMb(f.size)} e o limite é ${limiteMb} MB.`;
}
