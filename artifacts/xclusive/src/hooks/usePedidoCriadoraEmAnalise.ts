import { useAuth } from '@/contexts/AuthContext';
import { useKycEstado } from '@/hooks/useKycEstado';

/**
 * A conta tem um pedido para ser criadora em análise? (submissão KYC pendente; as contas antigas, já «criador» ainda não verificado, também contam.)
 * PR 18: quem pede continua utilizador normal até a aprovação, por isso o estado vem do pedido (GET /users/me/kyc) e não do tipo de conta.
 * Só consulta quem pode ter um pedido (não criadoras verificadas nem o modo de demonstração).
 */
export function usePedidoCriadoraEmAnalise(): boolean {
  const { user, isMockMode } = useAuth();
  const consultar = !!user && !isMockMode && !(user.tipoConta === 'criador' && user.verificado);
  const { data } = useKycEstado(consultar);
  return consultar && (data?.estado === 'pendente' || (user!.tipoConta === 'criador' && user!.verificado === false));
}
