import { forwardRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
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
