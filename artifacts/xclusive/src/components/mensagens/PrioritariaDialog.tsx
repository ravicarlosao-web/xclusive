import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSendPriorityMessage, getGetMessagesQueryKey, getGetConversationsQueryKey, getGetPriorityMessageOfferQueryKey } from '@workspace/api-client-react';
import { Loader2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { TopUpModal } from '@/components/wallet/TopUpModal';
import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { PRIORITARIA, interpretarErroPrioritaria, kzPrior, novaChavePrioritaria, type ErroPrioritaria } from '@/lib/mensagensPrioritarias';

/**
 * PR 22 — janela «Mensagem prioritária»: quem NÃO pode escrever de graça paga para enviar UMA mensagem de texto (até 500 caracteres) à criadora.
 * POST /users/:username/mensagem-prioritaria com o preço que o utilizador viu e uma chave de idempotência criada ao abrir, REUTILIZADA nas repetições
 * (rede em baixo, «Tentar novamente») e só renovada depois de sucesso, de um conflito, de uma mudança de preço ou quando o texto muda.
 * O botão fica desativado durante o envio (e há um guarda síncrono contra o duplo clique): uma só cobrança.
 */
export function PrioritariaDialog({ aberto, onFechar, username, nome, preco, aoEnviada }: {
  aberto: boolean; onFechar: () => void; username: string; nome?: string | null; preco: number;
  /** Depois de enviada: devolve a conversa onde a mensagem ficou. */
  aoEnviada?: (conversationId: number) => void;
}) {
  const { saldo, refreshSaldo } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const enviar = useSendPriorityMessage();

  const [texto, setTexto] = useState('');
  const [precoAtual, setPrecoAtual] = useState(preco);
  const [erro, setErro] = useState<ErroPrioritaria | null>(null);
  const [bloqueado, setBloqueado] = useState(false);
  const [aEnviar, setAEnviar] = useState(false);
  const [carteiraAberta, setCarteiraAberta] = useState(false);
  const chave = useRef(novaChavePrioritaria());
  const emCurso = useRef(false);   // anti duplo clique síncrono (antes de o estado atualizar)

  useEffect(() => {
    if (aberto) { setTexto(''); setPrecoAtual(preco); setErro(null); setBloqueado(false); setAEnviar(false); chave.current = novaChavePrioritaria(); emCurso.current = false; }
  }, [aberto]);   // eslint-disable-line react-hooks/exhaustive-deps

  const aparado = texto.trim();
  const semSaldo = saldo !== null && saldo < precoAtual;
  const podeEnviar = aparado.length > 0 && aparado.length <= PRIORITARIA.textoMax && !semSaldo && !aEnviar && !bloqueado;
  const rotuloNome = nome ? `${nome} (@${username})` : `@${username}`;

  const invalidar = async (convId?: number) => {
    await Promise.all([
      convId ? queryClient.invalidateQueries({ queryKey: getGetMessagesQueryKey(convId) }) : Promise.resolve(),
      queryClient.invalidateQueries({ queryKey: getGetConversationsQueryKey() }),
      queryClient.invalidateQueries({ queryKey: getGetPriorityMessageOfferQueryKey(username) }),
      queryClient.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && /^\/api\/(conversations|wallet|creator)/.test(q.queryKey[0]) }),
    ]);
    refreshSaldo();   // atualiza o saldo em todo o lado (menu lateral incluído)
  };

  const submeter = async () => {
    if (emCurso.current || !podeEnviar) return;
    emCurso.current = true; setAEnviar(true); setErro(null);
    try {
      const r = await enviar.mutateAsync({ username, data: { conteudo: aparado, valor: precoAtual, chave: chave.current } });
      chave.current = novaChavePrioritaria();
      toast({ title: 'Mensagem prioritária enviada' });
      void invalidar(r.conversationId);
      onFechar();
      aoEnviada?.(r.conversationId);
    } catch (e) {
      const r = interpretarErroPrioritaria(e, saldo);
      if (r.novaChave) chave.current = novaChavePrioritaria();
      if (r.precoNovo !== undefined) setPrecoAtual(r.precoNovo);
      if (r.bloqueado) setBloqueado(true);
      setErro(r);
      if (r.recarregar) void invalidar();
    } finally {
      emCurso.current = false; setAEnviar(false);
    }
  };

  return (
    <>
      <Dialog open={aberto} onOpenChange={(o) => { if (!o && !aEnviar) onFechar(); }}>
        <DialogContent className="max-h-[100dvh] max-w-sm grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto" data-testid="prioritaria-dialogo">
          <DialogHeader className="min-w-0 pr-12">
            <DialogTitle className="flex items-center gap-2"><MoneyIcon className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" /> <span className="min-w-0 break-words">Mensagem prioritária</span></DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">Escreve a tua mensagem para {rotuloNome}. Quem decide responder é a criadora.</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-2 text-center text-sm">
            <p className="rounded-xl bg-secondary px-3 py-2" data-testid="prioritaria-preco">Preço<br /><span className="font-bold">{kzPrior(precoAtual)} Kz</span></p>
            <p className="rounded-xl bg-secondary px-3 py-2" data-testid="prioritaria-saldo">Saldo<br /><span className="font-bold">{saldo !== null ? `${kzPrior(saldo)} Kz` : '—'}</span></p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="prioritaria-texto">A tua mensagem</Label>
            <textarea id="prioritaria-texto" data-testid="prioritaria-texto" rows={4} maxLength={PRIORITARIA.textoMax} autoComplete="off" disabled={aEnviar} value={texto}
              placeholder="Escreve aqui a tua mensagem…"
              onChange={(e) => { setTexto(e.target.value); chave.current = novaChavePrioritaria(); setErro(null); }}
              className="block min-h-[7rem] w-full resize-y rounded-xl border border-border bg-secondary px-3 py-2 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60" />
            <p className="text-right text-xs text-muted-foreground" data-testid="prioritaria-contador" aria-label={`${texto.length} de ${PRIORITARIA.textoMax} caracteres`}>{texto.length}/{PRIORITARIA.textoMax}</p>
          </div>

          <p className="rounded-xl border border-border bg-secondary/50 p-3 text-sm" data-testid="prioritaria-aviso">
            Pagas {kzPrior(precoAtual)} Kz para enviar esta mensagem. O valor não é devolvido, mesmo que a criadora não responda.
          </p>

          {semSaldo && (
            <div role="alert" data-testid="prioritaria-sem-saldo" className="space-y-2 rounded-xl border border-border bg-secondary p-3 text-sm">
              <p>Saldo insuficiente — tens {saldo !== null ? kzPrior(saldo) : 0} Kz.</p>
              <button type="button" data-testid="prioritaria-carregar" onClick={() => setCarteiraAberta(true)}
                className="inline-flex min-h-[44px] items-center rounded-full bg-primary px-4 text-sm font-bold text-white transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Carregar carteira</button>
            </div>
          )}

          <div aria-live="assertive" role="alert" data-testid="prioritaria-erro-area" className="empty:hidden">
            {erro && !(erro.semSaldo && semSaldo) && (
              <div data-testid="prioritaria-erro" className="space-y-2 rounded-xl border border-destructive/40 p-3 text-sm text-destructive">
                <p className="[overflow-wrap:anywhere]">{erro.texto}</p>
                {!bloqueado && (
                  <button type="button" data-testid="prioritaria-tentar" onClick={() => { void submeter(); }} disabled={aEnviar || !podeEnviar}
                    className="inline-flex min-h-[44px] items-center rounded-full border border-border bg-background px-4 font-semibold text-foreground transition-colors hover:bg-secondary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Tentar novamente</button>
                )}
              </div>
            )}
          </div>

          <button type="button" data-testid="prioritaria-enviar" onClick={() => { void submeter(); }} disabled={!podeEnviar}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-primary px-6 text-base font-bold text-white transition-colors hover:bg-primary/90 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {aEnviar ? <><Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> A enviar…</> : `Pagar e enviar ${kzPrior(precoAtual)} Kz`}
          </button>
          <button type="button" data-testid="prioritaria-cancelar" onClick={onFechar} disabled={aEnviar}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-full border border-border bg-background px-6 text-sm font-semibold text-foreground transition-colors hover:bg-secondary disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Cancelar</button>
        </DialogContent>
      </Dialog>
      <TopUpModal open={carteiraAberta} onClose={() => { setCarteiraAberta(false); refreshSaldo(); }} />
    </>
  );
}
