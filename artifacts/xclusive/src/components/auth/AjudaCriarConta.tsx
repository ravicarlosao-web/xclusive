import { Check } from 'lucide-react';

/** O que falta aceitar para «Criar conta» ficar ativo (por ordem do ecrã). */
export function faltaParaCriarConta(v: { documentos?: unknown; cookies?: unknown; maioridade?: unknown }): string[] {
  const falta: string[] = [];
  if (v.documentos !== true) falta.push('aceitar os Termos e as políticas');
  if (v.cookies !== true) falta.push('aceitar os cookies e o armazenamento local');
  if (v.maioridade !== true) falta.push('declarar que tens 18 anos ou mais');
  return falta;
}

/** Frase curta por baixo do botão «Criar conta»: diz o que falta enquanto está desativado (região viva: o leitor de ecrã anuncia as mudanças). */
export function AjudaCriarConta({ id, documentos, cookies, maioridade }: { id: string; documentos?: unknown; cookies?: unknown; maioridade?: unknown }) {
  const falta = faltaParaCriarConta({ documentos, cookies, maioridade });
  const texto = falta.length === 0 ? '' : falta.length === 1 ? `Falta ${falta[0]}.` : `Falta: ${falta.slice(0, -1).join(', ')} e ${falta[falta.length - 1]}.`;
  return (
    <p id={id} role="status" aria-live="polite" data-testid="criar-conta-ajuda" className="min-h-[1.25rem] text-center text-sm text-muted-foreground">
      {falta.length === 0 ? <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400"><Check className="h-4 w-4" aria-hidden="true" /> Tudo pronto para criar a conta.</span> : texto}
    </p>
  );
}
