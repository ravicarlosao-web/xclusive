import { useQuery } from '@tanstack/react-query';
import { getFreshAuthToken } from '@workspace/api-client-react';

export interface KycEstado { estado: 'nunca' | 'pendente' | 'aprovado' | 'rejeitado' | string; motivo: string | null; submetidoEm: string | null }

/** Estado da última verificação de identidade da própria conta (GET /api/users/me/kyc). Só leitura; com o token renovado se estiver perto de expirar. */
export function useKycEstado(ativo = true) {
  return useQuery<KycEstado | null>({
    queryKey: ['/api/users/me/kyc'],
    enabled: ativo,
    staleTime: 30_000,
    retry: 1,
    queryFn: async () => {
      const token = await getFreshAuthToken();
      if (!token) return null;
      const r = await fetch(`${import.meta.env.BASE_URL}api/users/me/kyc`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return null;
      const d = await r.json();
      return typeof d?.estado === 'string' ? { estado: d.estado, motivo: typeof d.motivo === 'string' ? d.motivo : null, submetidoEm: typeof d.submetidoEm === 'string' ? d.submetidoEm : null } : null;
    },
  });
}
