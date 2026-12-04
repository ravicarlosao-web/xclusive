/**
 * HEIC/HEIF (fotos do iPhone): converte para JPEG no próprio navegador, sem biblioteca extra (0 KB no bundle).
 * O Safari (iPhone e Mac) descodifica HEIC de origem; os outros navegadores normalmente não: aí `converterHeic` falha e quem chama mostra
 * a mensagem clara («Este formato de foto não é suportado neste navegador…»). O servidor nunca aceita HEIC (415).
 */
export const MSG_HEIC_FALHOU = 'Este formato de foto não é suportado neste navegador. Escolhe outra foto ou tira uma nova.';
const LADO_MAXIMO = 4096;   // 12 MP cabem inteiros; fotos maiores reduzem-se (JPEG a 0,88: ~2 a 5 MB)

/** Por tipo OU por extensão: o iOS e o Windows às vezes enviam HEIC sem tipo («») ou como application/octet-stream. */
export function ehHeic(f: { type: string; name: string }): boolean {
  return /^image\/hei[cf](-sequence)?$/i.test(f.type) || /\.hei[cf]$/i.test(f.name);
}

async function descodificar(f: File): Promise<{ img: CanvasImageSource; w: number; h: number; fechar: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try { const b = await createImageBitmap(f); return { img: b, w: b.width, h: b.height, fechar: () => b.close?.() }; } catch { /* tenta com <img> */ }
  }
  const url = URL.createObjectURL(f);
  try {
    const el = new Image();
    el.decoding = 'async';
    await new Promise<void>((ok, falha) => { el.onload = () => ok(); el.onerror = () => falha(new Error('descodificação')); el.src = url; });
    if (!el.naturalWidth) throw new Error('descodificação');
    return { img: el, w: el.naturalWidth, h: el.naturalHeight, fechar: () => URL.revokeObjectURL(url) };
  } catch (e) { URL.revokeObjectURL(url); throw e; }
}

export async function converterHeic(f: File): Promise<File> {
  const { img, w, h, fechar } = await descodificar(f);
  try {
    const k = Math.min(1, LADO_MAXIMO / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d');
    if (!g) throw new Error('canvas');
    g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.88));
    if (!blob || blob.size === 0) throw new Error('jpeg');
    return new File([blob], f.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg', lastModified: f.lastModified });
  } finally { fechar(); }
}
