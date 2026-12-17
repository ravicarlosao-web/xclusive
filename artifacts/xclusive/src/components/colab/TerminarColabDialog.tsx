import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useEndColab } from '@workspace/api-client-react';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { textoErroColab } from '@/lib/colab';

/** Invalida o que muda quando uma colaboração acaba: feeds, perfis, mídia, explorar e a lista de colaborações. */
export function invalidarColab(qc: ReturnType<typeof useQueryClient>) {
  return qc.invalidateQueries({ predicate: (q) => { const k = q.queryKey[0]; return typeof k === 'string' && (k.startsWith('/api/colab') || k.startsWith('/api/feed') || k.startsWith('/api/explore') || k.startsWith('/api/users') || k.startsWith('/api/posts') || k.startsWith('/api/notifications')); } });
}

/** Confirmação de «Terminar colaboração» (qualquer das duas): explica os efeitos antes de avançar. */
export function TerminarColabDialog({ aberto, colabId, outra, onFechar, onConcluido }: { aberto: boolean; colabId: number; outra: string; onFechar: () => void; onConcluido?: () => void }) {
  const qc = useQueryClient();
  const terminar = useEndColab();
  const [erro, setErro] = useState<string | null>(null);
  const confirmar = async () => {
    setErro(null);
    try { await terminar.mutateAsync({ id: colabId }); await invalidarColab(qc); onFechar(); onConcluido?.(); }
    catch (e) { setErro(textoErroColab(e, 'Não foi possível terminar a colaboração. Tenta novamente.')); }
  };
  return (
    <AlertDialog open={aberto} onOpenChange={(o) => { if (!o && !terminar.isPending) { setErro(null); onFechar(); } }}>
      <AlertDialogContent data-testid="colab-terminar-dialogo">
        <AlertDialogHeader>
          <AlertDialogTitle>Terminar a colaboração com @{outra}?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-left">
              <p>A publicação deixa de aparecer nos perfis de ambas e deixa de poder ser vendida.</p>
              <p>Os ganhos que já foram feitos ficam com cada uma e não se alteram.</p>
              <p>Esta ação não se desfaz.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {erro && <p role="alert" data-testid="colab-terminar-erro" className="text-sm text-destructive">{erro}</p>}
        <AlertDialogFooter className="gap-2 sm:gap-2">
          <button type="button" onClick={() => { setErro(null); onFechar(); }} disabled={terminar.isPending} data-testid="colab-terminar-cancelar"
            className="min-h-[44px] rounded-md border border-border bg-background px-4 text-sm font-semibold hover:bg-secondary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Manter colaboração</button>
          <button type="button" onClick={() => { void confirmar(); }} disabled={terminar.isPending} data-testid="colab-terminar-confirmar"
            className="min-h-[44px] rounded-md bg-destructive px-4 text-sm font-bold text-white hover:bg-destructive/90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{terminar.isPending ? 'A terminar…' : 'Terminar colaboração'}</button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
