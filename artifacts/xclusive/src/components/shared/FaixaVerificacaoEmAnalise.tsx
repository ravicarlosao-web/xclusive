import { Hourglass } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useKycEstado } from '@/hooks/useKycEstado';
import { formatarData } from '@/lib/subscricoes';


/** Faixa «Verificação em análise»: aparece à criadora enquanto o pedido de verificação não for decidido (tipoConta criador e verificado=false). Só informa; nunca bloqueia nada. */
export function FaixaVerificacaoEmAnalise({ className = 'mb-4' }: { className?: string }) {
  const { user, isMockMode } = useAuth();
  const pendente = !isMockMode && user?.tipoConta === 'criador' && user.verificado === false;
  const { data: kyc } = useKycEstado(pendente);
  if (!pendente) return null;
  return (
    <div role="status" data-testid="faixa-verificacao-em-analise" className={`flex items-start gap-3 rounded-xl border border-border bg-secondary/60 p-4 text-sm ${className}`}>
      <Hourglass className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      <div className="space-y-0.5">
        <p className="font-semibold">Verificação em análise</p>
        <p className="text-muted-foreground">
          Estamos a rever os teus documentos{kyc?.estado === 'pendente' && kyc.submetidoEm ? ` (enviados a ${formatarData(kyc.submetidoEm)})` : ''}. Receberás uma notificação com o resultado.
          {' '}Até lá <strong className="font-semibold text-foreground">ainda não podes publicar conteúdo</strong>.
        </p>
      </div>
    </div>
  );
}
