/**
 * Copia texto para a área de transferência com alternativa: `navigator.clipboard` não existe (ou recusa) em páginas sem HTTPS, em algumas
 * WebViews e nos navegadores embutidos de Instagram/TikTok/Facebook. Nesses casos tenta o método antigo (`execCommand('copy')` sobre um campo
 * temporário). Devolve false se nenhum funcionar: quem chama tem de AVISAR a pessoa (nunca falhar em silêncio).
 */
export async function copiarTexto(texto: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(texto);
      return true;
    }
  } catch { /* sem permissão: tenta a alternativa */ }
  try {
    if (typeof document === 'undefined') return false;
    const campo = document.createElement('textarea');
    campo.value = texto; campo.setAttribute('readonly', ''); campo.setAttribute('aria-hidden', 'true');
    campo.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px';   // 16 px: o iOS não faz zoom
    // Dentro de um modal (Radix) o foco fica preso ao modal: o campo temporário tem de estar DENTRO dele, senão não recebe o foco e a cópia falha.
    const ativo = document.activeElement as HTMLElement | null;
    const raiz = ativo?.closest?.('[role="dialog"]') ?? document.body;
    raiz.appendChild(campo);
    campo.focus(); campo.select(); campo.setSelectionRange(0, texto.length);
    const ok = document.execCommand('copy');
    raiz.removeChild(campo); ativo?.focus?.();
    return ok;
  } catch { return false; }
}

export const MENSAGEM_COPIAR_FALHOU = 'Não foi possível copiar automaticamente. Toca no número e mantém premido para o copiar.';
