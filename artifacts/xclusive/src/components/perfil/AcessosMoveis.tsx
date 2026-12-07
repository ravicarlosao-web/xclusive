import { useState } from 'react';
import { Plus, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { TopUpModal } from '@/components/wallet/TopUpModal';
import { formatarKz } from '@/lib/formatarKz';

/** Só no telemóvel (md:hidden) e só no próprio perfil: o saldo (clicável) e «Carregar Carteira» abrem o modal de carregamento num só toque. */
export function CartaoCarteiraMovel() {
  const { saldo } = useAuth();
  const [aberto, setAberto] = useState(false);
  if (saldo === null) return null;
  return (
    <div className="md:hidden px-4 pt-3" data-testid="perfil-carteira-movel">
      <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
        <button type="button" data-testid="perfil-saldo" onClick={() => setAberto(true)} aria-label={`Carteira, saldo ${formatarKz(saldo)}. Abrir o carregamento`} className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left">
          <MoneyIcon className="h-5 w-5 shrink-0 text-primary" />
          <span className="min-w-0 leading-tight"><span className="block text-xs text-muted-foreground">Carteira</span><span className="block truncate font-bold">{formatarKz(saldo)}</span></span>
        </button>
        <Button type="button" data-testid="perfil-carregar" className="min-h-[44px] shrink-0 gap-1.5 rounded-xl font-bold" onClick={() => setAberto(true)}><Plus className="h-4 w-4" aria-hidden="true" />Carregar Carteira</Button>
      </div>
      <TopUpModal open={aberto} onClose={() => setAberto(false)} />
    </div>
  );
}

/** «Terminar sessão» no fim do próprio perfil, só no telemóvel. O mesmo `logout` do contexto que o menu do computador usa (limpa a sessão). */
export function TerminarSessaoMovel() {
  const { logout } = useAuth();
  return (
    <div className="md:hidden border-t border-border px-4 py-6" data-testid="perfil-terminar-sessao-bloco">
      <Button type="button" variant="ghost" data-testid="perfil-terminar-sessao" onClick={logout} className="w-full min-h-[48px] justify-start gap-2 font-bold text-destructive hover:bg-destructive/10 hover:text-destructive">
        <LogOut className="h-5 w-5" aria-hidden="true" /> Terminar sessão
      </Button>
    </div>
  );
}
