import { useRef, useState } from 'react';
import { Copy, Mail } from 'lucide-react';
import { EMAIL_CONTACTO } from '@/lib/contactos';
import { mailtoAjuda, type TemaAjuda } from '@/lib/ajuda';
import { copiarTexto } from '@/lib/copiarTexto';

const BOTAO = 'inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * «Falar connosco»: o único contacto de suporte (EMAIL_CONTACTO). Sem formulário, chat, WhatsApp nem telefone.
 * «Escrever email» abre o programa de email com um assunto sugerido pelo tema e SEM corpo (nunca se enviam dados pessoais);
 * «Copiar email» usa a cópia com alternativa (funciona também em navegadores embutidos) e avisa se nada funcionar.
 */
export function BlocoContacto({ tema, id = 'contacto' }: { tema?: TemaAjuda; id?: string }) {
  const [estado, setEstado] = useState<'' | 'copiado' | 'falhou'>('');
  const campo = useRef<HTMLElement>(null);
  const copiar = async () => {
    const ok = await copiarTexto(EMAIL_CONTACTO);
    setEstado(ok ? 'copiado' : 'falhou');
    if (!ok && campo.current) { const r = document.createRange(); r.selectNodeContents(campo.current); const s = window.getSelection(); s?.removeAllRanges(); s?.addRange(r); }   // deixa o email selecionado para copiar à mão
  };
  return (
    <section id={id} aria-labelledby={`${id}-titulo`} data-testid="ajuda-contacto" className="scroll-mt-20 rounded-2xl border border-border bg-card p-5 sm:p-6">
      <h2 id={`${id}-titulo`} className="text-xl font-bold">Falar connosco</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Se não encontraste a resposta, escreve-nos para <strong ref={campo} className="select-all break-all text-foreground" data-testid="ajuda-email">{EMAIL_CONTACTO}</strong>.
        A resposta é dada por email, assim que for possível; não garantimos um prazo.
      </p>
      <p className="mt-2 text-sm text-muted-foreground">Por segurança, não envies palavras-passe nem fotos de documentos por email.</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <a href={mailtoAjuda(tema)} className={`${BOTAO} bg-primary text-primary-foreground hover:bg-primary/90`} data-testid="ajuda-escrever-email"><Mail className="h-4 w-4" aria-hidden="true" /> Escrever email</a>
        <button type="button" onClick={() => { void copiar(); }} className={`${BOTAO} border border-border bg-secondary text-foreground hover:bg-secondary/70`} data-testid="ajuda-copiar-email"><Copy className="h-4 w-4" aria-hidden="true" /> Copiar email</button>
      </div>
      <p role="status" aria-live="polite" className="mt-2 min-h-[1.25rem] text-sm" data-testid="ajuda-copiar-estado">
        {estado === 'copiado' ? <span className="text-green-700 dark:text-green-400">Email copiado.</span> : estado === 'falhou' ? <span className="text-destructive">Não foi possível copiar automaticamente. O email ficou selecionado: copia-o à mão.</span> : ''}
      </p>
    </section>
  );
}
