import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LIMITES_GORJETA, kzLimite, textoLimitePublicacao } from '@/lib/limitesGorjeta';

import { VerifiedIcon } from '@/components/shared/VerifiedIcon';
import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { GRUPO_KZ } from '@/lib/formatarKz';
const PRESET_AMOUNTS = [50, 100, 200, 500, 1000, 2000];

const novaChave = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);

interface TipModalProps {
  open: boolean;
  onClose: () => void;
  creator: {
    username: string;
    nomeExibicao: string | null;
    avatarUrl: string | null;
    verificado: boolean;
  };
  postId?: number;
  /** Chamado após gorjeta enviada com sucesso */
  onTipSent?: () => void;
}

type Phase = 'select' | 'loading' | 'success';

export function TipModal({ open, onClose, creator, postId, onTipSent }: TipModalProps) {
  const { saldo, sendTip } = useAuth();
  const { toast } = useToast();
  const [selected, setSelected] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [phase, setPhase] = useState<Phase>('select');
  // Chave de idempotência: criada ao abrir; REUTILIZADA em «tentar de novo» e em cliques repetidos (nunca cobra duas vezes);
  // renova-se depois de sucesso, de um conflito (409) e quando o valor muda.
  const chave = useRef(novaChave());
  useEffect(() => { if (open) chave.current = novaChave(); }, [open]);

  const effectiveAmount = selected ?? (custom ? parseInt(custom, 10) : null);
  const canSend =
    effectiveAmount !== null &&
    effectiveAmount > 0 &&
    effectiveAmount <= LIMITES_GORJETA.publicacao.max &&
    (saldo === null || effectiveAmount <= saldo);

  const handleClose = () => {
    if (phase === 'loading') return;
    setPhase('select');
    setSelected(null);
    setCustom('');
    onClose();
  };

  const handleSend = async () => {
    if (!effectiveAmount || effectiveAmount <= 0) return;
    if (saldo !== null && effectiveAmount > saldo) {
      toast({ variant: 'destructive', title: 'Saldo insuficiente', description: `Tens ${saldo.toLocaleString('pt-PT', GRUPO_KZ)} Kz. Carrega a tua carteira.` });
      return;
    }
    setPhase('loading');
    try {
      await sendTip(creator.username, effectiveAmount, postId, chave.current);
      chave.current = novaChave();
      setPhase('success');
      onTipSent?.();
    } catch (err: any) {
      setPhase('select');
      const conflito = err?.codigo === 'chave_reutilizada';
      if (conflito) chave.current = novaChave();
      toast({ variant: 'destructive', title: 'Erro ao enviar gorjeta', description: conflito ? 'Houve um conflito com o pedido anterior. Tenta novamente.' : (err?.message || 'Tenta de novo.') });
    }
  };

  return (
    <Dialog open={open} onOpenChange={v => !v && handleClose()}>
      <DialogContent className="max-w-sm p-0 overflow-hidden rounded-3xl border-border bg-card gap-0">
        <AnimatePresence mode="wait">
          {phase === 'success' ? (
            <motion.div
              key="success"
              initial={{ opacity: 0, scale: 0.85 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: 'spring', bounce: 0.4 }}
              className="flex flex-col items-center py-12 px-6 text-center gap-4"
            >
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: [0, 1.3, 1] }}
                transition={{ delay: 0.1, duration: 0.5, times: [0, 0.6, 1] }}
                className="w-20 h-20 rounded-full bg-gradient-to-br from-yellow-500 dark:from-yellow-400 to-orange-600 dark:to-orange-500 flex items-center justify-center shadow-none dark:shadow-[0_0_40px_rgba(251,191,36,0.4)]"
              >
                <CheckCircle2 className="w-10 h-10 text-white" />
              </motion.div>
              <div>
                <p className="text-2xl font-extrabold mb-1">Gorjeta enviada!</p>
                <p className="text-muted-foreground text-sm">
                  Enviaste <span className="font-bold text-foreground">{effectiveAmount?.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span> para{' '}
                  <span className="font-bold text-foreground">@{creator.username}</span>
                </p>
              </div>
              {saldo !== null && (
                <p className="text-xs text-muted-foreground bg-secondary px-3 py-1.5 rounded-full">
                  Saldo restante: <span className="font-semibold text-foreground">{saldo.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>
                </p>
              )}
              <Button onClick={handleClose} className="w-full mt-2 h-12 rounded-2xl font-bold bg-primary hover:bg-primary/90 text-white">
                Fechar
              </Button>
            </motion.div>
          ) : (
            <motion.div key="select" initial={{ opacity: 1 }} exit={{ opacity: 0 }}>
              {/* Header */}
              <div className="relative bg-gradient-to-b from-primary/10 to-transparent pt-8 pb-5 px-6 flex flex-col items-center gap-3">
                <div className="relative">
                  <Avatar className="w-16 h-16 border-2 border-border shadow-xl">
                    <AvatarImage src={creator.avatarUrl || ''} />
                    <AvatarFallback className="text-xl font-bold">{(creator.nomeExibicao || creator.username)[0].toUpperCase()}</AvatarFallback>
                  </Avatar>
                  <div className="absolute -bottom-1 -right-1 w-7 h-7 bg-gradient-to-br from-yellow-500 dark:from-yellow-400 to-orange-600 dark:to-orange-500 rounded-full flex items-center justify-center shadow-md">
                    <MoneyIcon className="w-4 h-4 text-white" />
                  </div>
                </div>
                <div className="text-center">
                  <p className="font-bold text-base leading-tight">
                    {creator.nomeExibicao || creator.username}
                    {creator.verificado && (
                      <VerifiedIcon className="inline w-4 h-4 text-primary fill-current ml-1 -mt-0.5" />
                    )}
                  </p>
                  <p className="text-sm text-muted-foreground">@{creator.username}</p>
                </div>
                {saldo !== null && (
                  <div className="flex items-center gap-1.5 bg-secondary border border-border rounded-full px-3 py-1">
                    <MoneyIcon className="w-3.5 h-3.5 text-muted-foreground" />
                    <span className="text-xs font-semibold">{saldo.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>
                  </div>
                )}
              </div>

              <div className="px-6 pb-6 flex flex-col gap-4">
                {/* Preset amounts */}
                <div>
                  <p className="text-xs text-muted-foreground mb-2 font-medium">Escolhe o valor</p>
                  <div className="grid grid-cols-3 gap-2">
                    {PRESET_AMOUNTS.map(amt => (
                      <button
                        key={amt}
                        onClick={() => { setSelected(amt); setCustom(''); chave.current = novaChave(); }}
                        className={cn(
                          'h-11 rounded-xl text-sm font-bold border transition-all duration-150',
                          selected === amt
                            ? 'bg-primary border-primary text-white shadow-none dark:shadow-[0_0_16px_rgba(255,62,114,0.35)]'
                            : 'bg-secondary border-border text-foreground hover:border-primary/50 hover:bg-primary/5'
                        )}
                      >
                        {amt < 1000 ? `${amt} Kz` : `${amt / 1000}k Kz`}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Custom amount */}
                <div>
                  <p className="text-xs text-muted-foreground mb-2 font-medium">Ou insere um valor personalizado</p>
                  <div className="relative">
                    <Input
                      type="number"
                      min={1}
                      max={LIMITES_GORJETA.publicacao.max}
                      placeholder="Ex: 750"
                      value={custom}
                      onChange={e => { setCustom(e.target.value); setSelected(null); chave.current = novaChave(); }}
                      className="h-11 rounded-xl pr-12 bg-secondary border-border focus:border-primary"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground font-medium">Kz</span>
                  </div>
                  <p data-testid="tip-limites" className="text-xs text-muted-foreground mt-1">{textoLimitePublicacao()}</p>
                  {effectiveAmount !== null && effectiveAmount > LIMITES_GORJETA.publicacao.max && (
                    <p className="text-xs text-destructive mt-1">O valor máximo é {kzLimite(LIMITES_GORJETA.publicacao.max)} Kz.</p>
                  )}
                  {saldo !== null && effectiveAmount !== null && effectiveAmount > saldo && (
                    <p className="text-xs text-destructive mt-1">Saldo insuficiente — tens {saldo.toLocaleString('pt-PT', GRUPO_KZ)} Kz.</p>
                  )}
                </div>

                {/* Send button */}
                <Button
                  onClick={handleSend}
                  disabled={!canSend || phase === 'loading'}
                  className="h-13 rounded-2xl font-bold text-base w-full bg-gradient-to-r from-amber-700 dark:from-yellow-500 to-orange-700 dark:to-orange-500 hover:opacity-90 text-white shadow-none dark:shadow-[0_4px_24px_rgba(251,191,36,0.3)] disabled:opacity-40 disabled:shadow-none dark:disabled:shadow-none"
                >
                  {phase === 'loading' ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <>
                      <MoneyIcon className="w-5 h-5 mr-2" />
                      {effectiveAmount ? `Dar ${effectiveAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz` : 'Dar gorjeta'}
                    </>
                  )}
                </Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </DialogContent>
    </Dialog>
  );
}
