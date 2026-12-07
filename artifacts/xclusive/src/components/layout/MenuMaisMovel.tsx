import { useState } from 'react';
import { Link } from 'wouter';
import { Menu, Settings, LogOut, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAuth } from '@/contexts/AuthContext';
import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { InstalarAppItem } from '@/components/shared/PwaAvisos';
import { formatarKz } from '@/lib/formatarKz';

/**
 * «Mais» da barra inferior do telemóvel (a barra lateral, com o «Mais» do computador, não existe em ecrãs estreitos): Carteira (com o saldo), «Carregar Carteira», Definições,
 * «Instalar app» e «Terminar sessão». Só acrescenta um item à barra; o menu do computador não muda. O logout é o mesmo (`logout` do contexto), sem confirmação, como no computador.
 */
export function MenuMaisMovel({ aoCarregar }: { aoCarregar: () => void }) {
  const { logout, saldo } = useAuth();
  const [aberto, setAberto] = useState(false);
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Mais" data-testid="movel-mais" className="flex-1 min-h-[44px] flex items-center justify-center py-2">
          <Menu className="w-5 h-5 stroke-[1.5px] text-foreground" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-2 rounded-xl border-border bg-card shadow-lg dark:shadow-2xl mb-2" side="top" align="end" data-testid="movel-mais-menu">
        <div className="flex flex-col gap-1">
          {saldo !== null && (
            <Link href="/carteira" onClick={() => setAberto(false)}>
              <Button variant="ghost" className="w-full justify-start gap-3 rounded-lg h-11 px-3" data-testid="movel-carteira">
                <MoneyIcon className="w-5 h-5" />
                <span className="flex flex-1 flex-col items-start leading-tight text-left"><span>Carteira</span><span className="text-xs font-normal text-muted-foreground">{formatarKz(saldo)}</span></span>
              </Button>
            </Link>
          )}
          {saldo !== null && (
            <Button variant="ghost" className="w-full justify-start gap-3 rounded-lg h-11 px-3 font-semibold text-primary" data-testid="movel-carregar" onClick={() => { setAberto(false); aoCarregar(); }}>
              <Plus className="w-5 h-5" /> Carregar Carteira
            </Button>
          )}
          <Link href="/definicoes" onClick={() => setAberto(false)}>
            <Button variant="ghost" className="w-full justify-start gap-3 rounded-lg h-11 px-3"><Settings className="w-5 h-5" /> Definições</Button>
          </Link>
          <InstalarAppItem />
          <div className="h-px bg-border my-1" />
          <Button variant="ghost" className="w-full justify-start gap-3 rounded-lg h-11 px-3 text-destructive hover:text-destructive hover:bg-destructive/10" data-testid="movel-logout" onClick={logout}>
            <LogOut className="w-5 h-5" /> Terminar sessão
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
