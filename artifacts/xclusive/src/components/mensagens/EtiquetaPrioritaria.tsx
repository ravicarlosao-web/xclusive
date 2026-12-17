import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { etiquetaPrioritaria } from '@/lib/mensagensPrioritarias';

/**
 * PR 22 — etiqueta das mensagens prioritárias na conversa: «Prioritária · X Kz» e o estado.
 * Quem enviou vê «A aguardar resposta» e depois «Respondida»; a criadora vê «Por responder» e depois «Respondida».
 */
export function EtiquetaPrioritaria({ valor, estado, minha }: { valor: number; estado: 'pendente' | 'respondida'; minha: boolean }) {
  const texto = estado === 'respondida' ? 'Respondida' : minha ? 'A aguardar resposta' : 'Por responder';
  return (
    <div data-testid="prioritaria-etiqueta" className={`mb-1 flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold ${minha ? 'justify-end text-right' : 'justify-start'}`}>
      <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-primary">
        <MoneyIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="break-words">{etiquetaPrioritaria(valor)}</span>
      </span>
      <span data-testid="prioritaria-estado" data-estado={estado} className="text-muted-foreground">{texto}</span>
    </div>
  );
}
