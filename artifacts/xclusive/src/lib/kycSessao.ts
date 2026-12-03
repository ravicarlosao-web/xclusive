import { lerLocal, escreverLocal } from '@/lib/armazenamento';

/**
 * Sessão durante o KYC. O token de acesso dura 15 min e o separador pode estar parado (telemóvel em segundo plano) quando a pessoa volta.
 * Estas funções renovam o token DIRETAMENTE (POST /api/auth/refresh com o cookie) e NUNCA terminam a sessão da app nem navegam: se a renovação
 * falhar, o ecrã do KYC continua aberto com os dados e as fotos em memória (o cliente geral, ao falhar, faria logout e levaria ao login).
 */
function expiraEm(token: string | null): number | null {
  try {
    const parte = token?.split('.')[1]; if (!parte) return null;
    const json = atob(parte.replace(/-/g, '+').replace(/_/g, '/'));
    const exp = JSON.parse(json)?.exp; return typeof exp === 'number' ? exp * 1000 : null;
  } catch { return null; }
}

/** Renova o token (guardando-o onde a app o lê). Devolve o novo token, ou null se não foi possível (sem cookie, sessão terminada, rede). */
export async function renovarSessaoKyc(): Promise<string | null> {
  try {
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
    const r = await fetch(`${base}/api/auth/refresh`, { method: 'POST', credentials: 'same-origin' });
    if (!r.ok) return null;
    const d = (await r.json().catch(() => null)) as { token?: string } | null;
    if (!d?.token || typeof d.token !== 'string') return null;
    escreverLocal('xclusive_token', d.token);
    return d.token;
  } catch { return null; }
}

/** Token válido para enviar: o atual se ainda tem mais de 2 min; senão tenta renovar (e, se não conseguir, devolve o atual). */
export async function tokenParaEnviar(forcar = false): Promise<string | null> {
  const atual = lerLocal('xclusive_token');
  const exp = expiraEm(atual);
  if (!forcar && atual && exp !== null && exp - Date.now() > 120_000) return atual;
  return (await renovarSessaoKyc()) ?? atual;
}
