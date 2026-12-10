import { LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';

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
