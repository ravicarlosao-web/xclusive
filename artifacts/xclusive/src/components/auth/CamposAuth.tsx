import { forwardRef, useState } from 'react';
import { Check, Circle, Eye, EyeOff } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** Campos dos ecrãs de entrada: 16 px no mínimo em qualquer largura (abaixo disso o iPhone faz zoom ao focar; o `Input` base desce para 14 px a partir de 768 px). */
export const CLASSE_CAMPO = 'h-12 bg-secondary/50 text-base md:text-base';

/** Email: teclado de email, sem maiúscula automática nem correção (que estragam o endereço), sem verificação ortográfica. */
export const ATRIBUTOS_EMAIL = { type: 'email', inputMode: 'email', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const;
/** Username: sem maiúscula automática nem correção. */
export const ATRIBUTOS_USERNAME = { autoComplete: 'username', autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const;

/** Palavra-passe com botão «mostrar/esconder» (alvo de 44×44 px). Recebe as mesmas propriedades do `Input` (serve dentro de `FormControl`). */
export const CampoPalavraPasse = forwardRef<HTMLInputElement, Omit<React.ComponentProps<'input'>, 'type'>>(({ className, ...props }, ref) => {
  const [visivel, setVisivel] = useState(false);
  return (
    <div className="relative">
      <Input ref={ref} type={visivel ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} className={cn(CLASSE_CAMPO, 'pr-12', className)} {...props} />
      <button
        type="button"
        onClick={() => setVisivel((v) => !v)}
        aria-label={visivel ? 'Esconder palavra-passe' : 'Mostrar palavra-passe'}
        aria-pressed={visivel}
        data-testid="mostrar-palavra-passe"
        className="absolute right-0 top-1/2 -translate-y-1/2 inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        {visivel ? <EyeOff className="h-5 w-5" aria-hidden="true" /> : <Eye className="h-5 w-5" aria-hidden="true" />}
      </button>
    </div>
  );
});
CampoPalavraPasse.displayName = 'CampoPalavraPasse';

/** Regras da palavra-passe EXATAMENTE como o servidor as aplica (`passwordRegra` em routes/auth.ts): 8 a 128 caracteres. Nada mais é exigido (a «força» do registo é só uma sugestão). */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

/** Lista visível ANTES de falhar, com o que já cumpre em tempo real (região viva para leitores de ecrã). */
export function RegrasPalavraPasse({ valor, id }: { valor: string; id: string }) {
  const comprimento = [...(valor ?? '')].length;
  const minimo = comprimento >= PASSWORD_MIN;
  return (
    <ul id={id} data-testid="regras-palavra-passe" aria-live="polite" className="mt-2 space-y-1 text-xs text-muted-foreground">
      <li data-testid="regra-minimo" data-cumprida={minimo} className={cn('flex items-center gap-1.5', minimo && 'text-green-700 dark:text-green-400')}>
        {minimo ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Circle className="h-3.5 w-3.5" aria-hidden="true" />}
        <span>Pelo menos {PASSWORD_MIN} caracteres{minimo ? ' (cumprido)' : comprimento > 0 ? ` (faltam ${PASSWORD_MIN - comprimento})` : ''}</span>
      </li>
      <li className="flex items-center gap-1.5">
        <Circle className="h-3.5 w-3.5 opacity-0" aria-hidden="true" />
        <span>No máximo {PASSWORD_MAX} caracteres</span>
      </li>
    </ul>
  );
}
