/**
 * Reduz uma imagem NO TELEMÓVEL antes de a enviar (rede má: 8 fotos de 5 MB são 40 MB num pedido frágil).
 *  • Só JPEG, PNG e WebP com mais de ~1,5 MB OU com o lado maior acima de 1600 px. GIF, vídeo e tudo o resto passam intactos.
 *  • createImageBitmap com a orientação do EXIF aplicada → canvas → máx. 1600 px no lado maior (nunca aumenta) → WebP qualidade 0,85 (a transparência mantém-se).
 *  • Em QUALQUER dúvida envia o original: o browser não codifica WebP, a decodificação falha, o resultado não fica mais pequeno. O servidor continua a ser a autoridade
 *    e reprocessa sempre (orientação, metadados, tamanho, WebP).
 *  • Uma imagem de cada vez (o chamador espera por cada uma): em telemóveis fracos a memória não aguenta várias imagens decodificadas ao mesmo tempo.
 */
export const LIMITE_BYTES_REDUZIR = 1.5 * 1024 * 1024;
export const LADO_MAXIMO = 1600;
export const QUALIDADE_WEBP = 0.85;
const TIPOS_REDUZIVEIS = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface ResultadoReducao { file: File; reduzida: boolean; motivo?: string }

function tipoDe(file: File): string {
  if (file.type) return file.type.toLowerCase();
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  return ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : '';
}

async function abrirBitmap(file: File): Promise<ImageBitmap> {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions); }
  catch (e) { if (e instanceof TypeError) return await createImageBitmap(file); throw e; }   // browsers sem a opção (já aplicam o EXIF por omissão)
}

async function codificarWebp(bitmap: ImageBitmap, largura: number, altura: number): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(largura, altura), ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, largura, altura);
    return await c.convertToBlob({ type: 'image/webp', quality: QUALIDADE_WEBP });
  }
  const c = document.createElement('canvas'); c.width = largura; c.height = altura;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, largura, altura);
  return await new Promise<Blob | null>((resolve) => c.toBlob((b) => resolve(b), 'image/webp', QUALIDADE_WEBP));
}

export async function reduzirImagem(file: File): Promise<ResultadoReducao> {
  const original = (motivo: string): ResultadoReducao => ({ file, reduzida: false, motivo });
  if (!TIPOS_REDUZIVEIS.has(tipoDe(file))) return original('tipo');
  if (typeof createImageBitmap !== 'function') return original('sem_createImageBitmap');
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await abrirBitmap(file);
    const maior = Math.max(bitmap.width, bitmap.height);
    if (!(bitmap.width > 0 && bitmap.height > 0)) return original('sem_dimensoes');
    if (file.size <= LIMITE_BYTES_REDUZIR && maior <= LADO_MAXIMO) return original('ja_pequena');
    const escala = Math.min(1, LADO_MAXIMO / maior);   // nunca aumenta
    const largura = Math.max(1, Math.round(bitmap.width * escala)), altura = Math.max(1, Math.round(bitmap.height * escala));
    const blob = await codificarWebp(bitmap, largura, altura);
    if (!blob || blob.type !== 'image/webp') return original('sem_webp');          // o browser devolveu outro formato: não codifica WebP
    if (blob.size >= file.size) return original('ficou_maior');                    // nunca enviar maior que o original
    const nome = file.name.replace(/\.[a-z0-9]+$/i, '') + '.webp';
    return { file: new File([blob], nome, { type: 'image/webp', lastModified: file.lastModified }), reduzida: true };
  } catch {
    return original('falhou');                                                     // decodificação ou codificação falhou: segue o original
  } finally {
    try { bitmap?.close(); } catch { /* já fechado */ }
  }
}
