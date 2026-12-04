import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { appEmbutidaAtual, enderecoParaCopiar, ligacaoIntentChrome } from '@/lib/appEmbutida';

/** Copia texto: API de clipboard; se falhar (comum em navegadores embutidos), `execCommand('copy')`. Devolve false se nada funcionou. */
export async function copiarTexto(texto: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(texto); return true; } catch { /* tenta o método antigo */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = texto; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'; ta.style.top = '0';
    document.body.appendChild(ta); ta.focus(); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch { return false; }
}

export type ContextoAviso = 'google' | 'concluir-google' | 'camara';
const TITULO: Record<ContextoAviso, string> = {
  google: 'Para entrares com Google, abre o xclusive no teu navegador (Chrome ou Safari).',
  'concluir-google': 'Estás num navegador dentro de outra app. Para entrares com Google nas próximas vezes, abre o xclusive no teu navegador (Chrome ou Safari).',
  camara: 'Abre no navegador para usares a câmara.',
};

/** Aviso para quem está num navegador embutido (Instagram, TikTok, Facebook…): o que fazer e como sair para o navegador. Só aparece nesses navegadores. */
export function AvisoAbrirNoNavegador({ contexto, className = '' }: { contexto: ContextoAviso; className?: string }) {
  const app = appEmbutidaAtual();
  const [estado, setEstado] = useState<'inicial' | 'copiado' | 'falhou'>('inicial');
  if (!app) return null;
  const endereco = enderecoParaCopiar();
  const intent = app.sistema === 'android' ? ligacaoIntentChrome(endereco) : null;
  const copiar = async () => setEstado((await copiarTexto(endereco)) ? 'copiado' : 'falhou');
  return (
    <section role="region" aria-label="Abrir no navegador" data-testid="aviso-app-embutida" data-contexto={contexto} data-app={app.app} className={`rounded-xl border border-border bg-secondary/40 p-4 space-y-3 text-sm text-left ${className}`}>
      <p className="font-semibold text-foreground" data-testid="aviso-app-embutida-titulo">{TITULO[contexto]}</p>
      <p className="text-muted-foreground" data-testid="aviso-app-embutida-passos">
        {app.sistema === 'android' ? 'No Android: toca em ⋮ (ou ⋯) no canto do ecrã e escolhe «Abrir no navegador».'
          : app.sistema === 'ios' ? 'No iPhone: toca no ícone da bússola ou em ⋯ e escolhe «Abrir no Safari».'
          : 'Usa o menu da app e escolhe «Abrir no navegador».'}
      </p>
      <Button type="button" variant="outline" className="w-full h-12 gap-2" onClick={copiar} data-testid="copiar-ligacao">
        {estado === 'copiado' ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />} Copiar ligação
      </Button>
      <p role="status" aria-live="polite" className="min-h-[1.25rem] text-xs text-muted-foreground" data-testid="copiar-estado">
        {estado === 'copiado' ? 'Ligação copiada. Cola-a no Chrome ou no Safari.' : ''}
      </p>
      {estado === 'falhou' && (
        <div className="space-y-1" data-testid="copiar-manual">
          <label htmlFor="ligacao-manual" className="text-xs text-muted-foreground">Não foi possível copiar sozinho. Mantém o dedo na ligação, copia-a e cola-a no navegador:</label>
          <input id="ligacao-manual" readOnly value={endereco} onFocus={(e) => e.currentTarget.select()} className="w-full h-12 rounded-md border border-input bg-background px-3 text-base" />
        </div>
      )}
      {intent && (
        <a href={intent} data-testid="abrir-no-chrome" className="inline-flex items-center gap-2 min-h-[44px] text-primary font-semibold underline underline-offset-2">
          <ExternalLink className="h-4 w-4" aria-hidden="true" /> Abrir no Chrome
        </a>
      )}
    </section>
  );
}
