import { Link } from 'wouter';
import { cn } from '@/lib/utils';
import { hrefAjuda, type TemaAjuda } from '@/lib/ajuda';

/**
 * «Precisas de ajuda?»: ligação discreta para a Central de Ajuda, no tema certo (âncora). Não muda o comportamento do ecrã onde está.
 * `novaAba`: em ecrãs com trabalho a meio (assistente de publicar, carregar a carteira) abre noutro separador, para nada se perder.
 */
export function LinkAjuda({ tema, novaAba = false, className }: { tema: TemaAjuda; novaAba?: boolean; className?: string }) {
  const cls = cn('inline-flex min-h-[44px] items-center justify-center rounded-md px-2 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className);
  if (novaAba) return <a href={hrefAjuda(tema)} target="_blank" rel="noopener" className={cls} data-testid={`link-ajuda-${tema}`}>Precisas de ajuda?<span className="sr-only"> (abre noutro separador)</span></a>;
  return <Link href={hrefAjuda(tema)} className={cls} data-testid={`link-ajuda-${tema}`}>Precisas de ajuda?</Link>;
}
