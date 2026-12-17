import { useState } from 'react';
import { useResendColabInvite } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { EscolhaParceira, type ParceiraEscolhida } from './EscolhaParceira';
import { SeletorPercentagem } from './SeletorPercentagem';
import { invalidarColab } from './TerminarColabDialog';
import { textoErroColab } from '@/lib/colab';

/** Reenviar o convite de um rascunho devolvido (à mesma ou a outra criadora). */
export function ReenviarConviteDialog({ aberto, postId, inicial, pctInicial, onFechar, onConcluido }: { aberto: boolean; postId: number; inicial: ParceiraEscolhida | null; pctInicial: number; onFechar: () => void; onConcluido?: () => void }) {
  const qc = useQueryClient();
  const reenviar = useResendColabInvite();
  const [parceira, setParceira] = useState<ParceiraEscolhida | null>(inicial);
  const [pct, setPct] = useState(pctInicial);
  const [erro, setErro] = useState<string | null>(null);
  const enviar = async () => {
    if (!parceira) return;
    setErro(null);
    try { await reenviar.mutateAsync({ id: postId, data: { parceira: parceira.username, percentagem: pct } }); await invalidarColab(qc); onFechar(); onConcluido?.(); }
    catch (e) { setErro(textoErroColab(e, 'Não foi possível enviar o convite. Tenta novamente.')); }
  };
  return (
    <AlertDialog open={aberto} onOpenChange={(o) => { if (!o && !reenviar.isPending) { setErro(null); onFechar(); } }}>
      <AlertDialogContent data-testid="colab-reenviar-dialogo" className="max-h-[90vh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>Reenviar convite</AlertDialogTitle>
          <AlertDialogDescription>Escolhe a criadora e a percentagem. A publicação continua retida até ela aceitar.</AlertDialogDescription>
        </AlertDialogHeader>
        <EscolhaParceira escolhida={parceira} onEscolher={setParceira} disabled={reenviar.isPending} />
        {parceira && <SeletorPercentagem valor={pct} onChange={setPct} nome={`@${parceira.username}`} disabled={reenviar.isPending} />}
        {erro && <p role="alert" data-testid="colab-reenviar-erro" className="text-sm text-destructive">{erro}</p>}
        <AlertDialogFooter className="gap-2 sm:gap-2">
          <button type="button" onClick={() => { setErro(null); onFechar(); }} disabled={reenviar.isPending} data-testid="colab-reenviar-cancelar" className="min-h-[44px] rounded-md border border-border bg-background px-4 text-sm font-semibold hover:bg-secondary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Cancelar</button>
          <button type="button" onClick={() => { void enviar(); }} disabled={reenviar.isPending || !parceira} data-testid="colab-reenviar-confirmar" className="min-h-[44px] rounded-md bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{reenviar.isPending ? 'A enviar…' : 'Enviar convite'}</button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
