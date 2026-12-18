import { lerLocal } from '@/lib/armazenamento';
/**
 * Envia UMA imagem pelo upload existente (POST /api/upload, os mesmos limites e validações do servidor) e devolve o URL canónico
 * (a guardar, absoluto) e o URL assinado para mostrar já. Usado pelo avatar (Definições) e pelo banner (perfil).
 */
export async function enviarImagem(file: File, uso?: 'avatar' | 'capa'): Promise<{ url: string; urlVisualizacao: string | null }> {
  const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
  const formData = new FormData();
  formData.append('files', file);
  const token = lerLocal('xclusive_token');
  const res = await fetch(`${base}/api/upload${uso ? `?uso=${uso}` : ''}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formData,
  });
  if (!res.ok) {
    // Com `status` e `data` o tradutor de erros (lib/erroApi.ts) dá a mensagem certa: 413 (ficheiro grande, também de um proxy sem JSON), 415 (tipo)
    const data = await res.json().catch(() => null);
    throw Object.assign(new Error('Erro no upload'), { status: res.status, data });
  }
  const data = await res.json();
  const relativeUrl = data.files?.[0]?.url;
  const urlVisualizacao = data.files?.[0]?.urlVisualizacao;
  if (!relativeUrl) throw new Error('URL não devolvida pelo servidor');
  // O backend valida com z.url(), que requer URL absoluto
  return {
    url: new URL(relativeUrl, window.location.origin).href,
    urlVisualizacao: urlVisualizacao ? new URL(urlVisualizacao, window.location.origin).href : null,
  };
}
