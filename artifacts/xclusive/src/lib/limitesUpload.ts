/**
 * Limites de tamanho dos ficheiros enviados: UMA só fonte para o cliente (publicar, avatar, capa).
 * `LIMITE_UPLOAD_MB` (vídeo) e `LIMITE_IMAGEM_MB` repetem os do servidor (routes/upload.ts: vídeo 500 MB, imagem 25 MB, 10 ficheiros por pedido); quem muda um muda o outro.
 */
export const LIMITE_UPLOAD_MB = 500;
export const LIMITE_IMAGEM_MB = 25;
export const LIMITE_UPLOAD_BYTES = LIMITE_UPLOAD_MB * 1024 * 1024;
/** O limite que se aplica a este ficheiro: imagens têm o seu, mais baixo; o resto segue o do vídeo. */
export const limiteDoFicheiroMb = (tipo: string): number => (tipo.startsWith('image/') ? LIMITE_IMAGEM_MB : LIMITE_UPLOAD_MB);
export const MAX_FICHEIROS_UPLOAD = 10;
/** A capa (banner do perfil) tem um limite próprio, mais baixo, só validado no cliente. */
export const LIMITE_CAPA_MB = 5;

/** «620 MB» (arredondado para cima, mínimo 1). */
export function tamanhoEmMb(bytes: number): string { return `${Math.max(1, Math.ceil(bytes / (1024 * 1024)))} MB`; }

/** Se o ficheiro passa o limite: «O vídeo "nome" tem 620 MB e o limite é 500 MB.»; senão null. A mesma frase do servidor, para o ficheiro nunca sair do aparelho. */
export function avisoFicheiroGrande(f: { name: string; size: number; type: string }, limiteMb: number = limiteDoFicheiroMb(f.type)): string | null {
  if (f.size <= limiteMb * 1024 * 1024) return null;
  const tipo = f.type.startsWith('video/') ? 'O vídeo' : f.type.startsWith('image/') ? 'A imagem' : 'O ficheiro';
  const nome = f.name.length > 60 ? `${f.name.slice(0, 57)}…` : f.name;
  return `${tipo} "${nome}" tem ${tamanhoEmMb(f.size)} e o limite é ${limiteMb} MB.`;
}
