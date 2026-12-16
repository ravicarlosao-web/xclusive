import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getFreshAuthToken } from '@workspace/api-client-react';

export interface KycEstado { estado: 'nunca' | 'pendente' | 'aprovado' | 'rejeitado' | string; motivo: string | null; submetidoEm: string | null }

/** Com o pedido em análise o estado é consultado de 30 em 30 s (só lê a nossa base de dados): quando a administração decide, o ecrã atualiza-se sozinho. */
const POLL_PENDENTE_MS = 30_000;

/**
 * Estado da última verificação de identidade da própria conta (GET /api/users/me/kyc). Só leitura; com o token renovado se estiver perto de expirar.
 * PR 18: quem pede para ser criadora continua utilizador normal até a aprovação; quando o pedido passa de «pendente» a decidido, o perfil da conta (`/api/auth/me`)
 * é atualizado logo (a conta passa a criadora sem novo login nem recarregar à mão).
 */
export function useKycEstado(ativo = true) {
  const queryClient = useQueryClient();
  const q = useQuery<KycEstado | null>({
    queryKey: ['/api/users/me/kyc'],
    enabled: ativo,
    staleTime: 30_000,
    retry: 1,
    refetchInterval: (consulta) => (consulta.state.data?.estado === 'pendente' ? POLL_PENDENTE_MS : false),
    queryFn: async () => {
      const token = await getFreshAuthToken();
      if (!token) return null;
      const r = await fetch(`${import.meta.env.BASE_URL}api/users/me/kyc`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return null;
      const d = await r.json();
      return typeof d?.estado === 'string' ? { estado: d.estado, motivo: typeof d.motivo === 'string' ? d.motivo : null, submetidoEm: typeof d.submetidoEm === 'string' ? d.submetidoEm : null } : null;
    },
  });
  const anterior = useRef<string | undefined>(undefined);
  const estado = q.data?.estado;
  useEffect(() => {
    if (anterior.current === 'pendente' && estado && estado !== 'pendente') void queryClient.invalidateQueries({ queryKey: ['/api/auth/me'] });
    anterior.current = estado;
  }, [estado, queryClient]);
  return q;
}
