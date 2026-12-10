import { Link } from 'wouter';
import { Sparkles } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { lerLocal } from '@/lib/armazenamento';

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
 * (conversa aberta, assistente de publicação, KYC). Sem sítio para o texto completo, mostra «Criador» (o nome acessível é sempre «Tornar-se Criador»).
 */
export function BotaoTornarCriadorMovel({ className, testid = 'botao-tornar-criador-movel' }: { className?: string; testid?: string }) {
  const { user } = useAuth();
  if (!user || user.tipoConta === 'criador' || ['admin', 'superadmin'].includes(papelDaSessao())) return null;
  return (
    <Link href="/tornar-criador" aria-label="Tornar-se Criador" data-testid={testid}
      className={cn('inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-bold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background md:hidden', className)}>
      <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="hidden min-[400px]:inline" aria-hidden="true">Tornar-se Criador</span>
      <span className="min-[400px]:hidden" aria-hidden="true">Criador</span>
    </Link>
  );
}
