import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSetMostrarOnline, type UserProfile } from '@workspace/api-client-react';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { textoErroServidor } from '@/components/mensagens/bloqueio';

/** Definições > Privacidade (só criadoras): «Mostrar quando estou online». Ligado por defeito; o estado vem de /auth/me. */
export function MostrarOnline({ atual }: { atual: boolean | undefined }) {
  const queryClient = useQueryClient();
  const gravar = useSetMostrarOnline();
  const [ligado, setLigado] = useState(atual !== false);
  const [estado, setEstado] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null);

  const mudar = async (novo: boolean) => {
    const anterior = ligado;
    setLigado(novo); setEstado(null);
    try {
      await gravar.mutateAsync({ data: { mostrar: novo } });
      queryClient.setQueryData(['/api/auth/me'], (old: UserProfile | undefined) => (old ? { ...old, mostrarOnline: novo } : old));
      setEstado({ tipo: 'ok', texto: 'Guardado.' });
    } catch (e) {
      setLigado(anterior);
      setEstado({ tipo: 'erro', texto: textoErroServidor(e, 'Não foi possível guardar. Tenta novamente.') });
    }
  };

  return (
    <section aria-labelledby="mostrar-online-titulo" className="space-y-2" data-testid="mostrar-online">
      {/* PR 28: a linha inteira é a etiqueta do interruptor (alvo de toque ≥ 44 px; o aspeto do interruptor não muda) */}
      <Label htmlFor="mostrar-online-interruptor" className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 text-base font-bold">
        <span id="mostrar-online-titulo" className="min-w-0">Mostrar quando estou online</span>
        <Switch id="mostrar-online-interruptor" checked={ligado} disabled={gravar.isPending} onCheckedChange={(v) => { void mudar(v); }} aria-describedby="mostrar-online-ajuda" data-testid="mostrar-online-interruptor" />
      </Label>
      <p id="mostrar-online-ajuda" className="text-sm text-muted-foreground">Mostra um ponto verde no teu perfil quando estás ativa. Desligado, ninguém vê quando estás online.</p>
      <p role={estado?.tipo === 'erro' ? 'alert' : 'status'} data-testid="mostrar-online-estado" className={`min-h-[1.25rem] text-sm ${estado?.tipo === 'erro' ? 'text-destructive' : 'text-muted-foreground'}`}>{estado?.texto ?? ''}</p>
    </section>
  );
}
