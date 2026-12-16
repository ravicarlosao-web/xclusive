import { Link } from 'wouter';
import { Sparkles } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { lerLocal } from '@/lib/armazenamento';
import { usePedidoCriadoraEmAnalise } from '@/hooks/usePedidoCriadoraEmAnalise';

/** O papel da conta vem no token de sessão (o perfil público não o inclui, por privacidade). Só serve para esconder o botão a contas de administração: a segurança continua no servidor. */
function papelDaSessao(): string {
  try {
    const p = (lerLocal('xclusive_token') ?? '').split('.')[1];
    if (!p) return '';
    const j = JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))) as { role?: unknown };
    return typeof j.role === 'string' ? j.role : '';
  } catch { return ''; }
}

/**
 * «Tornar-se Criador» no cabeçalho do telemóvel (só < md; no computador está no menu lateral). Mesmo destino do menu lateral (`/tornar-criador`) e a mesma regra de visibilidade
 * (quem ainda não é criador), mais: nunca a contas de administração nem sem sessão. Cabeçalhos dos ecrãs principais (Início, Explorar, Mensagens, Notificações, Coleções, Perfil); nunca nos ecrãs de fluxo
 * (conversa aberta, assistente de publicação, KYC).
 */
export function BotaoTornarCriadorMovel({ className, testid = 'botao-tornar-criador-movel', compacto = false, tituloLongo = false }: { className?: string; testid?: string; compacto?: boolean; tituloLongo?: boolean }) {
  const { user } = useAuth();
  const emAnalise = usePedidoCriadoraEmAnalise();   // PR 18: com o pedido em análise o botão leva ao estado do pedido (mesma rota) e diz-o
  if (!user || user.tipoConta === 'criador' || ['admin', 'superadmin'].includes(papelDaSessao())) return null;
  // PR 19: o botão nunca se sobrepõe ao título, às estatísticas nem ao menu. Com o pedido em análise o texto visível é «Em análise»; no cabeçalho do perfil (`compacto`, onde há estatísticas ao lado) é «Criador»
  // / «Em análise» e, se a largura do cabeçalho não chegar (ecrã estreito ou letra maior), fica só o ícone; fora do perfil o fã continua a ver «Torna-se um criador» (e, em cabeçalhos estreitos, só o ícone).
  // O nome acessível e o destino não mudam.
  const rotuloCurto = emAnalise ? 'Em análise' : 'Criador';
  // Só o ícone quando o cabeçalho (contentor) não chega: no perfil (estatísticas ao lado) abaixo de 22 rem; nos outros cabeçalhos abaixo de 21 rem (25 rem se o título é comprido, como «Notificações») (≈ 375 px com letra normal ainda mostra o texto; o título «Notificações» também tem de caber).
  const tamanho = cn(compacto || emAnalise ? 'px-3' : 'px-4', compacto ? '@max-[22rem]:w-11 @max-[22rem]:justify-center @max-[22rem]:px-0' : tituloLongo ? '@max-[25rem]:w-11 @max-[25rem]:justify-center @max-[25rem]:px-0' : '@max-[21rem]:w-11 @max-[21rem]:justify-center @max-[21rem]:px-0');
  return (
    <Link href="/tornar-criador" aria-label={emAnalise ? 'Pedido em análise' : 'Torna-se um criador'} data-testid={testid}
      className={cn('inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border border-primary bg-transparent text-xs font-bold text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background md:hidden', tamanho, className)}>
      <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
      {compacto ? <span aria-hidden="true" className="@max-[22rem]:hidden">{rotuloCurto}</span>
        : emAnalise ? <span aria-hidden="true" className={tituloLongo ? '@max-[25rem]:hidden' : '@max-[21rem]:hidden'}>{rotuloCurto}</span>
        : <span aria-hidden="true" className={tituloLongo ? '@max-[25rem]:hidden' : '@max-[21rem]:hidden'}>Torna-se um criador</span>}
    </Link>
  );
}
