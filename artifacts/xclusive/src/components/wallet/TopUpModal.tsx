import { useState, useRef, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { Copy, Check, AlertCircle, CheckCircle2, ChevronRight, FileText, Upload, X, Smartphone, CreditCard, Receipt, Building2, Loader2, Clock, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { lerLocal } from '@/lib/armazenamento';

import { MoneyIcon } from '@/components/shared/MoneyIcon';
import { LinkAjuda } from '@/components/shared/LinkAjuda';
import { GRUPO_KZ, formatarKz } from '@/lib/formatarKz';
import { copiarTexto, MENSAGEM_COPIAR_FALHOU } from '@/lib/copiarTexto';
import { usarCamadaVoltar } from '@/components/mensagens/camadasHistorico';
import { CheckoutKursipayEmbutido } from '@/components/wallet/CheckoutKursipayEmbutido';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
interface TopUpModalProps {
  open: boolean;
  onClose: () => void;
}

const PRESET_AMOUNTS = [1000, 2500, 5000, 10000, 25000, 50000];

/**
 * Botões de valor rápido: a lista base filtrada pelo mínimo e máximo do fornecedor ativo (lidos da configuração do servidor, nunca fixos por fornecedor). Mostra sempre pelo menos 4
 * (quando o intervalo o permite): se o filtro deixar poucos, o próprio mínimo entra como primeiro botão e completa-se com múltiplos do mínimo dentro do máximo. No máximo 6 (3 × 2).
 */
function valoresRapidos(min: number, max: number): number[] {
  const lista = PRESET_AMOUNTS.filter((v) => v >= min && v <= max);
  if (lista.length < 4 && min <= max) {
    if (!lista.includes(min)) lista.unshift(min);
    for (let k = 2; lista.length < 4 && k <= 64; k *= 2) { const v = min * k; if (v <= max && !lista.includes(v)) lista.push(v); }
  }
  return [...new Set(lista)].sort((a, b) => a - b).slice(0, PRESET_AMOUNTS.length);
}

type Step = 'amount' | 'method' | 'transfer' | 'confirm' | 'success' | 'gpo_phone' | 'gpo_success' | 'ref_success' | 'kursipay_espera' | 'kursipay_ok' | 'kursipay_phone' | 'kursipay_ref' | 'kursipay_hospedado' | 'kursipay_cancelado' | 'sp_phone' | 'sp_espera' | 'sp_ref' | 'sp_ok' | 'sp_cancelado';

interface TopUpConfig {
  manual: { disponivel: boolean; nib?: string; nibFormatado?: string; titular?: string };
  gpo: { ativo: boolean; rotulo: string | null };
  ref: { ativo: boolean; rotulo: string | null };
  /** Calculado no servidor: há pelo menos um método direto (Express ou Referência) utilizável por esta conta? `null`/ausente = não se sabe. */
  metodosDiretosDisponiveis?: boolean | null;
}

/** «Pagar online» (kursiPay): só aparece quando o servidor o liga E esta conta é elegível. */
/** Pedido kursiPay ainda pendente (vem da configuração): para o ecrã mostrar «Continuar pagamento» e «Cancelar pedido» ao reabrir. */
interface KursipayPendente { id: number; valor: number; modo: string; metodo: string | null; emVerificacao: boolean; checkoutUrl?: string; referencia?: { entidade: string; referencia: string; validaAte: string | null } }
interface KursipayConfig { ativo: boolean; hospedado: boolean; embutido?: boolean; direto: boolean; pendente?: KursipayPendente | null; valorMin?: number; valorMax?: number }
/** Texto de espera durante a criação do pagamento direto da kursiPay (a resposta pode demorar até ao limite do servidor, 30 s). */
const MSG_CRIANDO_EXPRESS = 'A contactar a Multicaixa Express… pode demorar até 30 segundos. Podes receber a notificação na app durante este tempo. Mantém esta janela aberta.';
const MSG_CRIANDO_REFERENCIA = 'A gerar a tua referência… pode demorar até 30 segundos. Mantém esta janela aberta.';
const MSG_EM_VERIFICACAO = 'Estamos a confirmar o teu pedido com a kursiPay. Se aprovares na app Multicaixa Express, o saldo é creditado automaticamente em alguns minutos.';
interface KursipayReferencia { entidade: string; referencia: string; valor: number; validaAte: string | null }

/** Sellorapay (segundo fornecedor): a configuração vem do servidor (fornecedor ativo + lista de teste + limites na BD). Sem `ativo`, o ecrã comporta-se exatamente como antes. */
/** O pedido Sellorapay ainda pendente desta conta (o servidor devolve-o na configuração): permite «Cancelar pedido» mesmo depois de fechar o ecrã. */
interface PedidoPendenteSp { id: number; valor: number; metodo: string | null; criadoEm: string }
interface SellorapayConfig { ativo: boolean; valorMin?: number; valorMax?: number; metodos?: { express: boolean | null; referencia: boolean | null }; pendente?: PedidoPendenteSp | null }
interface SpReferencia { entidade: string; referencia: string; validaAte: string | null }
/** Resposta do GET /estado (lê só a nossa base de dados). */
interface SpEstado { resultado?: string; pagamento?: string; canceladoPeloUtilizador?: boolean; emVerificacao?: boolean; aGerarReferencia?: boolean; referencia?: SpReferencia }

/** Mínimo da transferência manual (fixo): é o único sítio onde os 500 Kz continuam a valer. O mínimo dos métodos automáticos vem do servidor. */
const MINIMO_MANUAL_KZ = 500;
const TEMPO_PEDIDO_MS = 45_000;   // um pedido de criação que passe disto é abandonado e o ecrã passa a verificar o estado (nunca repete o pedido)
const MSG_METODO_INDISPONIVEL = 'Este método está indisponível de momento. Tenta outro método.';
const MSG_REF_EXPIRADA = 'Esta referência expirou. Gera uma nova para pagar.';
const CODIGOS_INDISPONIVEL = new Set(['metodo_indisponivel', 'pagamento_indisponivel', 'servico_indisponivel']);
const MSG_DIRETO_INDISPONIVEL_AVISO = 'O pagamento direto está temporariamente indisponível. Podes carregar por transferência.';
/** Gatilhos da rede de segurança (a transferência manual volta com o aviso), SÓ na criação do pagamento direto: 403 `metodo_indisponivel` (cobrança direta desligada) e 503 com `servico_indisponivel` (fornecedor sem configuração),
 *  `pagamento_direto_indisponivel` ou `pagamento_online_indisponivel` (a kursiPay recusou a cobrança direta: `forbidden` / `production_disabled`). Falhas passageiras (422, 429, 502, 400…) NÃO contam. */
const CODIGOS_503_DIRETO_INDISPONIVEL = new Set(['servico_indisponivel', 'pagamento_direto_indisponivel', 'pagamento_online_indisponivel']);
const direto403 = (status: number, codigo: unknown): boolean => (status === 403 && codigo === 'metodo_indisponivel') || (status === 503 && typeof codigo === 'string' && CODIGOS_503_DIRETO_INDISPONIVEL.has(codigo));

/** Telemóvel angolano: 9 dígitos a começar por 9; aceita «+244», «244» e espaços. Devolve os 9 dígitos ou o motivo de recusa. */
function lerTelemovel(bruto: string): { ok: true; nove: string } | { ok: false; erro: string } {
  let d = bruto.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('244')) d = d.slice(3);
  if (d.length !== 9) return { ok: false, erro: 'O número tem de ter 9 dígitos (ex.: 923 456 789).' };
  if (!d.startsWith('9')) return { ok: false, erro: 'O número tem de começar por 9 (ex.: 923 456 789).' };
  return { ok: true, nove: d };
}
/** Mensagem a mostrar para uma resposta de erro do NOSSO servidor (nunca texto do processador). */
function mensagemSp(status: number, data: { error?: unknown; codigo?: unknown; retryAfterS?: unknown }, retryAfter: string | null): string {
  const n = Math.ceil(Number(retryAfter ?? data.retryAfterS));
  if (status === 429 && Number.isFinite(n) && n > 0) return `Espera ${n} ${n === 1 ? 'segundo' : 'segundos'} e tenta de novo.`;
  if (status === 503 || (typeof data.codigo === 'string' && CODIGOS_INDISPONIVEL.has(data.codigo))) return MSG_METODO_INDISPONIVEL;
  return typeof data.error === 'string' && data.error ? data.error : 'Não foi possível criar o pagamento. Tenta de novo.';
}

function TopUpModalInterno({ open, onClose }: TopUpModalProps) {
  const { topUp, saldo, refreshSaldo } = useAuth();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>('amount');
  const [amount, setAmount] = useState<number | ''>('');
  const [customAmount, setCustomAmount] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  
  // States for manual flow
  const [copiedIban, setCopiedIban] = useState(false);
  // Dados bancários e disponibilidade dos métodos: vêm do servidor (BD), nunca do código. A referência do pedido é interna (gerada no servidor) e o utilizador já não a vê.
  const [config, setConfig] = useState<TopUpConfig | null>(null);
  const [configErro, setConfigErro] = useState(false);
  const [diretoRecusado, setDiretoRecusado] = useState(false);   // rede de segurança: o servidor recusou um método direto ao criar o pedido → a transferência manual volta a aparecer
  const [pdfBase64, setPdfBase64] = useState<string | null>(null);
  const [pdfName, setPdfName] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // States for AppyPay flows
  const [paymentMethod, setPaymentMethod] = useState<'manual' | 'gpo' | 'ref' | 'kursipay'>('manual');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [refData, setRefData] = useState<{ entity: string; referenceNumber: string; dueDate: string } | null>(null);

  // Pagamento online (kursiPay, cobrança DIRETA): o utilizador nunca sai do site. Multicaixa Express: aprova no telemóvel; Referência: mostramos entidade e referência. O ecrã consulta o estado do pedido de poucos em poucos segundos enquanto está aberto.
  const [kursipay, setKursipay] = useState<KursipayConfig | null>(null);
  const [kursipayRef, setKursipayRef] = useState<KursipayReferencia | null>(null);
  const [kursipayUrl, setKursipayUrl] = useState('');                       // só no «Pagar online» (checkout hospedado)
  const [kursipayPendente, setKursipayPendente] = useState(false);          // Express: passaram ~90 s sem resposta
  const [kursipayVerificar, setKursipayVerificar] = useState(0);            // «Verificar agora»: recomeça a consulta
  const [copiado, setCopiado] = useState('');
  const [erroCopia, setErroCopia] = useState(false);   // a cópia falhou (sem área de transferência): mostra o aviso e deixa o número selecionável
  const [kursipayTopupId, setKursipayTopupId] = useState<number | null>(null);
  // «Pagar online» dentro de um cartão (iframe): só com a chave do servidor `embutido`. Fechar o cartão NÃO cancela o pedido; a consulta de estado (de 3 em 3 s) é que decide o sucesso.
  const [embutidoAberto, setEmbutidoAberto] = useState(false);
  const [kursipayAcelerar, setKursipayAcelerar] = useState(0);
  // Criação ambígua (tempo limite, 409, 5xx): o pedido está «em verificação» na kursiPay; NÃO é um erro. Resolve-se sozinho (webhooks, consulta e varredor).
  const [kursipayVerificacao, setKursipayVerificacao] = useState(false);
  // «Cancelar pedido» (kursiPay): cancelamento LOCAL; se a kursiPay confirmar o pagamento depois, o saldo é creditado na mesma (uma vez).
  const [kpConfirmaCancelar, setKpConfirmaCancelar] = useState(false);
  const [kpACancelar, setKpACancelar] = useState(false);
  const [kpErroCancelar, setKpErroCancelar] = useState('');
  const [kpCanceladoPeloUtilizador, setKpCanceladoPeloUtilizador] = useState(false);

  // Sellorapay (segundo fornecedor). Só se usa quando o servidor diz `ativo` para ESTA conta; senão tudo fica como estava (KursiPay direto, AppyPay ou «Brevemente»).
  const [sp, setSp] = useState<SellorapayConfig | null>(null);
  const [spModo, setSpModo] = useState<'express' | 'referencia'>('express');
  const [spTopupId, setSpTopupId] = useState<number | null>(null);
  const [spValor, setSpValor] = useState(0);                          // valor do pedido em curso (o que o servidor aceitou)
  const [spEnviando, setSpEnviando] = useState(false);                // o pedido de criação está a caminho (Express: no ecrã do telemóvel; Referência: «A gerar a referência…»)
  const [spVerificando, setSpVerificando] = useState(false);          // o servidor ainda está a confirmar a criação (ou a resposta perdeu-se): «Estamos a verificar o teu pedido…»
  const [spPerdido, setSpPerdido] = useState(false);                  // a resposta da criação não chegou: o id do pedido recupera-se da carteira, nunca com um novo pedido
  const [spAGerar, setSpAGerar] = useState(false);                    // Referência: o servidor ainda está à espera da entidade/referência
  const [spRef, setSpRef] = useState<SpReferencia | null>(null);
  const [spExpirada, setSpExpirada] = useState(false);
  const [spRevisao, setSpRevisao] = useState(false);
  const [spPendente, setSpPendente] = useState(false);                // Express: passaram ~90 s sem aprovação
  const [spVerificar, setSpVerificar] = useState(0);                  // «Verificar agora»: consulta já
  const [limitesCarregados, setLimitesCarregados] = useState(false);   // a configuração dos fornecedores já respondeu (os botões de valor só aparecem depois: não piscam com valores que vão desaparecer)
  const [spPedido, setSpPedido] = useState<PedidoPendenteSp | null>(null);   // pedido pendente vindo da configuração (para «Cancelar pedido»)
  const [spCancelado, setSpCancelado] = useState<'utilizador' | 'nao_concluido'>('nao_concluido');
  const [spConfirmaCancelar, setSpConfirmaCancelar] = useState(false);
  const [spACancelar, setSpACancelar] = useState(false);
  const [spErroCancelar, setSpErroCancelar] = useState('');
  const kpEmCurso = useRef(false);                                    // trava síncrona contra o duplo clique na criação kursiPay
  const [kpCriando, setKpCriando] = useState<'express' | 'referencia' | null>(null);   // criação direta em curso (do clique até à resposta): mostra o texto de espera
  const spEmCurso = useRef(false);                                    // trava síncrona contra o duplo clique (o estado só muda no render seguinte)
  const spAbortar = useRef<AbortController | null>(null);
  const spGeracao = useRef(0);                                        // sobe ao fechar/recomeçar: respostas de pedidos antigos são ignoradas
  const spInicio = useRef(0);                                         // quando o pedido de criação saiu (para reconhecer o pedido na carteira se a resposta se perder)
  const focoRef = useRef<HTMLDivElement>(null);

  // Voltar do Android/iPhone/navegador fecha o ecrã de carregar (uma camada), sem deixar entradas presas no histórico.
  usarCamadaVoltar(open, () => handleClose());

  useEffect(() => {
    if (!open) return;
    let vivo = true;
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
    const token = lerLocal('xclusive_token');
    setConfigErro(false);
    setDiretoRecusado(false);
    setLimitesCarregados(false);
    let porResponder = 3;
    const fim = () => { porResponder -= 1; if (porResponder === 0 && vivo) setLimitesCarregados(true); };
    fetch(`${base}/api/wallet/topup/config`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((c: TopUpConfig) => { if (vivo) setConfig(c); })
      .catch(() => { if (vivo) { setConfig(null); setConfigErro(true); } })
      .finally(fim);
    fetch(`${base}/api/wallet/topup/kursipay/config`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((c: KursipayConfig) => { if (vivo) setKursipay(c); })
      .catch(() => { if (vivo) setKursipay(null); })
      .finally(fim);
    // (recarregarKursipay: ver mais abaixo; volta a ler a configuração, incluindo o pedido pendente)
    fetch(`${base}/api/wallet/topup/sellorapay/config`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((c: SellorapayConfig) => { if (!vivo) return; setSp(c && c.ativo === true && typeof c.valorMin === 'number' ? c : null); setSpPedido(c && c.pendente && typeof c.pendente.id === 'number' ? c.pendente : null); })
      .catch(() => { if (vivo) { setSp(null); setSpPedido(null); } })
      .finally(fim);
    return () => { vivo = false; };
  }, [open]);

  // Consulta do estado do pedido kursiPay (GET /estado, só o dono): de 3 em 3 s durante ~90 s. No Express, depois disso para e diz que ainda está pendente (com «Verificar agora»);
  // na Referência e no checkout hospedado o utilizador paga fora do ecrã, por isso continua mais devagar (15 s) enquanto o ecrã estiver aberto.
  useEffect(() => {
    if (!open || (step !== 'kursipay_espera' && step !== 'kursipay_ref' && step !== 'kursipay_hospedado') || kursipayTopupId === null) return;
    let vivo = true;
    let timer: number | undefined;
    const inicio = Date.now();
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
    const token = lerLocal('xclusive_token');
    setKursipayPendente(false);
    const consultar = () => {
      fetch(`${base}/api/wallet/topup/kursipay/${kursipayTopupId}/estado`, { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { resultado?: string; emVerificacao?: boolean; canceladoPeloUtilizador?: boolean; checkoutUrl?: string; referencia?: { entidade: string; referencia: string; validaAte: string | null }; valor?: number } | null) => {
          if (!vivo) return;
          if (d?.resultado === 'pago') { setEmbutidoAberto(false); setStep('kursipay_ok'); return; }
          if (d?.resultado === 'recusado') {
            setEmbutidoAberto(false); recarregarKursipay();
            if (d.canceladoPeloUtilizador) { setKpCanceladoPeloUtilizador(true); setStep('kursipay_cancelado'); return; }
            setError('O pagamento não foi concluído (recusado ou expirado). Podes tentar de novo.'); setStep('method'); return;
          }
          if (d) {
            setKursipayVerificacao(d.emVerificacao === true);   // a criação ambígua resolveu-se: o ecrã deixa de dizer «a confirmar»
            if (typeof d.checkoutUrl === 'string' && d.checkoutUrl.startsWith('https://')) setKursipayUrl((u) => u || d.checkoutUrl!);
            if (d.referencia && typeof d.referencia.entidade === 'string') { setKursipayRef((r) => r ?? { entidade: d.referencia!.entidade, referencia: d.referencia!.referencia, valor: Number(d.valor) || selectedAmount, validaAte: d.referencia!.validaAte ?? null }); setStep((s) => (s === 'kursipay_espera' ? 'kursipay_ref' : s)); }
          }
          agendar();
        })
        .catch(() => { if (vivo) agendar(); /* sem rede: tenta na próxima */ });
    };
    const agendar = () => {
      const passou = Date.now() - inicio;
      if (step === 'kursipay_espera' && passou >= 90_000) { setKursipayPendente(true); return; }
      timer = window.setTimeout(consultar, passou < 90_000 || embutidoAberto ? 3000 : 15000);
    };
    timer = window.setTimeout(consultar, kursipayAcelerar > 0 ? 0 : 3000);   // um sinal do iframe (validado) antecipa a consulta; o estado vem sempre do servidor
    return () => { vivo = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [open, step, kursipayTopupId, kursipayVerificar, kursipayAcelerar, embutidoAberto]);

  // Sellorapay: consulta o estado do pedido (GET /estado, que lê só a nossa base de dados, nunca o fornecedor) de 3 em 3 s durante ~90 s e depois de 15 em 15 s.
  // Se a resposta da criação se perdeu (sem id), recupera o id do pedido pela carteira em vez de fazer um pedido novo.
  useEffect(() => {
    if (!open || (step !== 'sp_espera' && step !== 'sp_ref') || spExpirada) return;
    if (spTopupId === null && !spPerdido) return;
    let vivo = true;
    let timer: number | undefined;
    const inicio = Date.now();
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
    const cab = { Authorization: `Bearer ${lerLocal('xclusive_token')}` };
    setSpPendente(false);
    const agendar = () => {
      if (!vivo) return;
      const passou = Date.now() - inicio;
      if (step === 'sp_espera' && passou >= 90_000) setSpPendente(true);
      timer = window.setTimeout(() => { void consultar(); }, passou < 90_000 ? 3000 : 15000);
    };
    const consultar = async () => {
      try {
        if (spTopupId === null) {
          const r = await fetch(`${base}/api/wallet/transactions?limit=10`, { headers: cab });
          const d = r.ok ? await r.json() as { transactions?: Array<{ id?: unknown; amount?: unknown; descricao?: unknown; pendente?: unknown; status?: unknown; criadoEm?: unknown }> } : null;
          if (!vivo) return;
          const meu = (d?.transactions ?? []).filter((x) => typeof x.id === 'string' && x.id.startsWith('t-') && x.descricao === 'Carregamento online' && Number(x.amount) === spValor
            && (x.pendente === true || (x.status === 'aprovado' && Date.parse(String(x.criadoEm)) >= spInicio.current - 120_000)))
            .map((x) => Number(String(x.id).slice(2))).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => b - a)[0];
          if (meu !== undefined) { setSpTopupId(meu); return; }   // o efeito recomeça com o id
          agendar(); return;
        }
        const r = await fetch(`${base}/api/wallet/topup/sellorapay/${spTopupId}/estado`, { headers: cab });
        const d: SpEstado | null = r.ok ? await r.json() : null;
        if (!vivo) return;
        if (!d) { agendar(); return; }
        if (d.resultado === 'pago') { setStep('sp_ok'); return; }
        if (d.resultado === 'recusado') {
          if (spModo === 'referencia' && d.pagamento === 'expired') { setSpExpirada(true); return; }
          setSpCancelado(d.canceladoPeloUtilizador ? 'utilizador' : 'nao_concluido'); setSpPedido(null); setStep('sp_cancelado'); return;
        }
        setSpRevisao(d.resultado === 'revisao');
        setSpVerificando(d.emVerificacao === true);
        setSpAGerar(d.aGerarReferencia === true);
        if (d.referencia && typeof d.referencia.entidade === 'string' && typeof d.referencia.referencia === 'string') setSpRef({ entidade: d.referencia.entidade, referencia: d.referencia.referencia, validaAte: typeof d.referencia.validaAte === 'string' ? d.referencia.validaAte : null });
        agendar();
      } catch { if (vivo) agendar(); /* sem rede: tenta na próxima */ }
    };
    timer = window.setTimeout(() => { void consultar(); }, spVerificar > 0 ? 0 : 3000);
    return () => { vivo = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [open, step, spTopupId, spPerdido, spVerificar, spExpirada, spModo, spValor]);

  // Pago: atualiza o saldo e a lista da carteira.
  useEffect(() => {
    if (step !== 'sp_ok' && step !== 'kursipay_ok') return;
    refreshSaldo();
    void queryClient.invalidateQueries({ queryKey: ['/api/wallet/transactions'] });
  }, [step, refreshSaldo, queryClient]);

  // Foco: ao mudar de passo nos ecrãs da Sellorapay o foco vai para o título (ou o campo do telemóvel), para o leitor de ecrã anunciar o passo.
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => { focoRef.current?.querySelector<HTMLElement>('[data-foco]')?.focus({ preventScroll: false }); }, 60);
    return () => window.clearTimeout(t);
  }, [open, step, spExpirada, spRef !== null]);

  useEffect(() => { setSpConfirmaCancelar(false); setSpErroCancelar(''); }, [step]);

  const selectedAmount = amount !== '' ? amount : (customAmount ? parseInt(customAmount.replace(/\D/g, ''), 10) : 0);

  /** Volta a ler a configuração da kursiPay (incluindo o pedido pendente): depois de um 409 de pedido repetido, de um cancelamento ou de uma recusa. */
  function recarregarKursipay() {
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
    fetch(`${base}/api/wallet/topup/kursipay/config`, { headers: { Authorization: `Bearer ${lerLocal('xclusive_token')}` } })
      .then((r) => (r.ok ? r.json() : null)).then((c: KursipayConfig | null) => { if (c) setKursipay(c); }).catch(() => { /* fica como estava */ });
  }

  /** Abre o ecrã certo para um pedido kursiPay que já existe (o que veio da configuração ao reabrir, ou o que um 409 apontou). */
  function continuarPedidoKursipay(p: KursipayPendente) {
    setError(''); setKpConfirmaCancelar(false); setKpErroCancelar('');
    setKursipayTopupId(p.id); setAmount(p.valor); setCustomAmount(''); setKursipayVerificacao(p.emVerificacao);
    if (p.modo === 'hospedado') {
      setKursipayUrl(p.checkoutUrl ?? ''); setStep('kursipay_hospedado');
      if (p.checkoutUrl && kursipay?.embutido) setEmbutidoAberto(true);
      return;
    }
    if (p.metodo === 'reference' && p.referencia) { setKursipayRef({ entidade: p.referencia.entidade, referencia: p.referencia.referencia, valor: p.valor, validaAte: p.referencia.validaAte }); setStep('kursipay_ref'); return; }
    setStep('kursipay_espera');
  }

  /** «Cancelar pedido» (kursiPay): cancelamento LOCAL, só o dono, só enquanto pendente. Nunca impede nem duplica o crédito se a kursiPay confirmar depois. */
  async function cancelarPedidoKursipay(id: number) {
    setKpACancelar(true); setKpErroCancelar('');
    try {
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      const res = await fetch(`${base}/api/wallet/topup/kursipay/${id}/cancelar`, { method: 'POST', headers: { Authorization: `Bearer ${lerLocal('xclusive_token')}` } });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setEmbutidoAberto(false); setKpConfirmaCancelar(false); setKpCanceladoPeloUtilizador(true); setKursipayTopupId(null); recarregarKursipay(); setStep('kursipay_cancelado'); return; }
      if (res.status === 409 && d.codigo === 'ja_creditado') { setEmbutidoAberto(false); setKpConfirmaCancelar(false); setStep('kursipay_ok'); return; }
      setKpErroCancelar(d.error || 'Não foi possível cancelar o pedido.');
    } catch { setKpErroCancelar('Sem ligação. Tenta de novo.'); }
    finally { setKpACancelar(false); }
  }

  function handleReset() {
    setStep('amount');
    setAmount('');
    setCustomAmount('');
    setError('');
    setLoading(false);
    setPdfBase64(null);
    setPdfName('');
    setPaymentMethod('manual');
    setPhoneNumber('');
    setRefData(null);
    setKursipayRef(null);
    setKursipayUrl('');
    setKursipayPendente(false);
    setCopiado(''); setErroCopia(false);
    setKursipayTopupId(null); setEmbutidoAberto(false); setKursipayAcelerar(0);
    setKursipayVerificacao(false); setKpConfirmaCancelar(false); setKpACancelar(false); setKpErroCancelar(''); setKpCanceladoPeloUtilizador(false);
    spGeracao.current++; spAbortar.current?.abort(); spAbortar.current = null; spEmCurso.current = false;
    setSpModo('express'); setSpTopupId(null); setSpValor(0); setSpEnviando(false); setSpVerificando(false); setSpPerdido(false); setSpAGerar(false);
    setSpRef(null); setSpExpirada(false); setSpRevisao(false); setSpPendente(false); setSpVerificar(0);
    setSpPedido(null); setSpConfirmaCancelar(false); setSpACancelar(false); setSpErroCancelar(''); setSpCancelado('nao_concluido');
  }

  function handlePdfSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.type !== 'application/pdf') {
      setError('Só são aceites ficheiros PDF.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('O PDF não pode ter mais de 5 MB.');
      return;
    }
    setError('');
    setPdfName(file.name);
    const reader = new FileReader();
    reader.onload = () => setPdfBase64(reader.result as string);
    reader.readAsDataURL(file);
  }

  function handleClose() {
    handleReset();
    onClose();
  }

  // --- Submit Handlers ---

  async function handleConfirmManual() {
    if (!pdfBase64) {
      setError('Anexa o comprovativo em PDF antes de continuar.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await topUp(selectedAmount, pdfBase64, pdfName);
      setStep('success');
    } catch (e: any) {
      setError(e.message || 'Erro ao processar pedido.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGpoSubmit() {
    if (phoneNumber.length < 9) {
      setError('Número de telemóvel inválido.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      const token = lerLocal('xclusive_token');
      const res = await fetch(`${base}/api/wallet/topup/appypay/gpo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount: selectedAmount, phoneNumber })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao processar GPO');
      setStep('gpo_success');
    } catch (e: any) {
      setError(e.message || 'Erro ao processar pedido.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRefSubmit() {
    setError('');
    setLoading(true);
    try {
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      const token = lerLocal('xclusive_token');
      const res = await fetch(`${base}/api/wallet/topup/appypay/ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ amount: selectedAmount })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao gerar referência');
      
      setRefData({
        entity: data.entity,
        referenceNumber: data.referenceNumber,
        dueDate: data.dueDate,
      });
      setStep('ref_success');
    } catch (e: any) {
      setError(e.message || 'Erro ao processar pedido.');
    } finally {
      setLoading(false);
    }
  }

  async function handleKursipaySubmit(modo: 'express' | 'referencia' | 'hospedado') {
    if (kursipay?.valorMax && selectedAmount > kursipay.valorMax) { setError(`Valor máximo no pagamento online: ${kursipay.valorMax.toLocaleString('pt-PT', GRUPO_KZ)} Kz.`); return; }
    if (kpEmCurso.current) return;   // um pedido já está a caminho: um segundo clique não cria outro
    kpEmCurso.current = true;
    setError('');
    setLoading(true);
    if (modo !== 'hospedado') setKpCriando(modo);
    try {
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      const token = lerLocal('xclusive_token');
      const url = modo === 'hospedado' ? `${base}/api/wallet/topup/kursipay` : `${base}/api/wallet/topup/kursipay/${modo}`;
      const corpo = modo === 'express' ? { valor: selectedAmount, telefone: phoneNumber } : modo === 'referencia' ? { valor: selectedAmount } : { amount: selectedAmount };
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(corpo) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Já há um pedido igual a aguardar pagamento (ou demasiados): mostra a mensagem E o pedido pendente (Continuar/Cancelar) em vez de um beco sem saída.
        if (res.status === 409 && typeof data.pedidoId === 'number') recarregarKursipay();
        if (modo !== 'hospedado' && direto403(res.status, data.codigo)) setDiretoRecusado(true);
        throw new Error(data.error || 'Não foi possível criar o pagamento.');
      }
      if (typeof data.topupId !== 'number') throw new Error('Não foi possível criar o pagamento.');
      setKursipayTopupId(data.topupId);
      // Criação ambígua (tempo limite, 409, 5xx): NÃO é um erro. O pedido fica «em verificação» e o ecrã consulta o estado; se o utilizador aprovar na app, o saldo é creditado sozinho.
      if (res.status === 202 || data.emVerificacao === true) {
        setKursipayVerificacao(true); setKpConfirmaCancelar(false);
        if (modo === 'express') setPhoneNumber('');
        setStep(modo === 'hospedado' ? 'kursipay_hospedado' : 'kursipay_espera');
        recarregarKursipay();
        return;
      }
      if (modo === 'referencia') {
        if (typeof data.entidade !== 'string' || typeof data.referencia !== 'string') throw new Error('Não foi possível gerar a referência.');
        setKursipayRef({ entidade: data.entidade, referencia: data.referencia, valor: Number(data.valor) || selectedAmount, validaAte: typeof data.validaAte === 'string' ? data.validaAte : null });
        setStep('kursipay_ref');
      } else if (modo === 'express') {
        setPhoneNumber('');   // o número não fica no ecrã nem na memória depois de enviado
        setStep('kursipay_espera');
      } else {
        if (typeof data.checkoutUrl !== 'string' || !(data.checkoutUrl.startsWith('https://kursipay.com/') || data.checkoutUrl.startsWith('https://www.kursipay.com/'))) throw new Error('Não foi possível abrir o pagamento.');
        setKursipayUrl(data.checkoutUrl);
        setStep('kursipay_hospedado');
        if (kursipay?.embutido) setEmbutidoAberto(true);   // chave ligada: o checkout abre num cartão da xclusive (com «Abrir noutra página» sempre à mão)
        else window.open(data.checkoutUrl, '_blank', 'noopener,noreferrer');   // chave desligada (ou ausente): comportamento de sempre; se o navegador bloquear, a ligação do ecrã de espera faz o mesmo
      }
    } catch (e: any) {
      setError(e.message || 'Erro ao processar pedido.');
    } finally {
      setLoading(false);
      kpEmCurso.current = false;
      setKpCriando(null);
    }
  }

  /**
   * Sellorapay: cria o pedido (Express ou Referência). Nunca repete o pedido: se a resposta não chegar (rede ou 45 s), o ecrã passa a verificar o estado.
   * ENCAIXE-PR-ADMIN-TOGGLE: o interruptor e a lista de teste da Sellorapay no painel de administração são do PR 4; o ecrã só lê a configuração do servidor.
   * ENCAIXE-PR-RELATORIO: o relatório de carregamentos por fornecedor é do PR 5; este ecrã não mostra nada sobre o fornecedor nem sobre custos.
   */
  async function handleSpSubmit(modo: 'express' | 'referencia') {
    if (spEmCurso.current || !sp) return;
    let telefone = '';
    if (modo === 'express') {
      const t = lerTelemovel(phoneNumber);
      if (!t.ok) { setError(t.erro); return; }
      telefone = t.nove;
    }
    if (selectedAmount < (sp.valorMin ?? 0)) { setError(`O valor mínimo é ${formatarKz(sp.valorMin ?? 0)}.`); return; }
    if (sp.valorMax && selectedAmount > sp.valorMax) { setError(`O valor máximo é ${formatarKz(sp.valorMax)}.`); return; }
    spEmCurso.current = true;
    const geracao = ++spGeracao.current;
    spInicio.current = Date.now();
    setError(''); setSpEnviando(true); setSpModo(modo); setSpValor(selectedAmount); setSpTopupId(null); setSpPerdido(false);
    setSpVerificando(false); setSpAGerar(false); setSpRef(null); setSpExpirada(false); setSpRevisao(false); setSpVerificar(0);
    if (modo === 'referencia') setStep('sp_ref');
    const ctrl = new AbortController();
    spAbortar.current = ctrl;
    const limite = window.setTimeout(() => ctrl.abort(), TEMPO_PEDIDO_MS);
    const voltar = () => setStep(modo === 'referencia' ? 'method' : 'sp_phone');
    try {
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      const res = await fetch(`${base}/api/wallet/topup/sellorapay/${modo}`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lerLocal('xclusive_token')}` },
        body: JSON.stringify(modo === 'express' ? { valor: selectedAmount, telefone } : { valor: selectedAmount }),
      });
      const data = await res.json().catch(() => null) as { topupId?: unknown; valor?: unknown; emVerificacao?: unknown; aGerarReferencia?: unknown; referencia?: Partial<SpReferencia>; error?: unknown; codigo?: unknown; retryAfterS?: unknown } | null;
      if (geracao !== spGeracao.current) return;
      if (!res.ok) {
        if (data === null && (res.status === 502 || res.status === 504)) throw new TypeError('sem resposta');   // o pedido pode ter chegado ao servidor: verifica em vez de repetir
        if (direto403(res.status, data?.codigo)) setDiretoRecusado(true);
        setError(mensagemSp(res.status, data ?? {}, res.headers.get('Retry-After'))); voltar(); return;
      }
      if (!data || typeof data.topupId !== 'number') { setError('Não foi possível criar o pagamento. Tenta de novo.'); voltar(); return; }
      setPhoneNumber('');   // o número não fica no ecrã nem na memória depois de enviado
      setSpTopupId(data.topupId);
      setSpValor(Number(data.valor) || selectedAmount);
      setSpVerificando(data.emVerificacao === true);
      setSpAGerar(data.aGerarReferencia === true);
      if (data.referencia && typeof data.referencia.entidade === 'string' && typeof data.referencia.referencia === 'string') setSpRef({ entidade: data.referencia.entidade, referencia: data.referencia.referencia, validaAte: typeof data.referencia.validaAte === 'string' ? data.referencia.validaAte : null });
      setStep(modo === 'express' ? 'sp_espera' : 'sp_ref');
    } catch {
      if (geracao !== spGeracao.current) return;
      // Sem resposta (rede ou 45 s): o pedido pode ter sido criado. Nunca se repete: o ecrã verifica o estado.
      setPhoneNumber(''); setSpPerdido(true); setSpVerificando(true);
      setStep(modo === 'express' ? 'sp_espera' : 'sp_ref');
    } finally {
      window.clearTimeout(limite);
      if (geracao === spGeracao.current) { spEmCurso.current = false; setSpEnviando(false); spAbortar.current = null; }
    }
  }

  /** «Cancelar pedido»: cancelamento LOCAL (a Sellorapay não é contactada). Se o pagamento for confirmado depois, o servidor credita na mesma, uma só vez. */
  async function cancelarPedido(id: number) {
    if (spACancelar) return;
    setSpACancelar(true); setSpErroCancelar('');
    try {
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      const res = await fetch(`${base}/api/wallet/topup/sellorapay/${id}/cancelar`, { method: 'POST', headers: { Authorization: `Bearer ${lerLocal('xclusive_token')}` } });
      const d = await res.json().catch(() => ({})) as { error?: unknown; codigo?: unknown };
      if (res.status === 409 && d.codigo === 'ja_creditado') { setSpConfirmaCancelar(false); setSpPedido(null); setStep('sp_ok'); return; }
      if (!res.ok) { setSpErroCancelar(typeof d.error === 'string' && d.error ? d.error : 'Não foi possível cancelar o pedido. Tenta de novo.'); return; }
      setSpConfirmaCancelar(false); setSpPedido(null); setSpCancelado('utilizador'); setStep('sp_cancelado');
    } catch { setSpErroCancelar('Não foi possível cancelar o pedido. Verifica a ligação e tenta de novo.'); }
    finally { setSpACancelar(false); }
  }

  async function copiar(texto: string, chave: string) {
    const ok = await copiarTexto(texto);
    setErroCopia(!ok);
    if (ok) { setCopiado(chave); window.setTimeout(() => setCopiado(''), 2000); }
  }

  function handleMethodContinue() {
    // A transferência manual escondida nunca avança por um estado que ficou escolhido (o servidor diz que há métodos diretos).
    if (paymentMethod === 'manual' && !mostrarManual) { setError('Escolhe um método de pagamento disponível.'); return; }
    if (paymentMethod === 'kursipay') { if (!kursipay?.hospedado) { setError('Este método não está disponível de momento.'); return; } void handleKursipaySubmit('hospedado'); return; }
    // Cobrança direta kursiPay (chave kursipay_direto_ativo ligada): os cartões «Multicaixa Express» e «Pagamento por Referência» passam a funcionar, sem sair do site.
    // Sellorapay ativa para esta conta: «Multicaixa Express» e «Pagamento por Referência» usam as rotas da Sellorapay.
    if (spAtivo && paymentMethod === 'gpo') { if (!ativoGpo) { setError(MSG_METODO_INDISPONIVEL); return; } setError(''); setStep('sp_phone'); return; }
    if (spAtivo && paymentMethod === 'ref') { if (!ativoRef) { setError(MSG_METODO_INDISPONIVEL); return; } void handleSpSubmit('referencia'); return; }
    if (kursipay?.direto && paymentMethod === 'gpo') { setError(''); setStep('kursipay_phone'); return; }
    if (kursipay?.direto && paymentMethod === 'ref') { void handleKursipaySubmit('referencia'); return; }
    if ((paymentMethod === 'gpo' && !ativoGpo) || (paymentMethod === 'ref' && !ativoRef) || (paymentMethod === 'manual' && !ativoManual)) { setError('Este método não está disponível de momento.'); return; }
    if (paymentMethod === 'gpo') setStep('gpo_phone');
    else if (paymentMethod === 'ref') handleRefSubmit();
    else setStep('transfer'); // manual
  }

  async function copyIban() {
    const ok = await copiarTexto(config?.manual.nib ?? '');
    setErroCopia(!ok);
    if (ok) { setCopiedIban(true); setTimeout(() => setCopiedIban(false), 2000); }
  }

  const diretoKursipay = !!kursipay?.direto;
  const ativoManual = !!config?.manual.disponivel;
  // Transferência manual: escondida enquanto o servidor diz que há pelo menos um método direto utilizável (e nenhum foi recusado ao criar o pedido). Sem essa certeza (nenhum direto, leitura falhada, ainda a carregar) fica visível: é a rede de segurança.
  const diretosDisponiveis = config?.metodosDiretosDisponiveis === true && !diretoRecusado;
  const mostrarManual = !diretosDisponiveis;
  const avisoDireto = config?.metodosDiretosDisponiveis === false || diretoRecusado;   // só se afirma que o direto falhou quando o servidor o disse
  // Sellorapay: os limites dos métodos automáticos vêm do servidor (mínimo 2 000 Kz configurável, nunca abaixo); a transferência manual mantém os seus 500 Kz.
  const spAtivo = !!sp;
  const spMin = sp?.valorMin ?? 0, spMax = sp?.valorMax ?? 0;
  const spBaixo = spAtivo && selectedAmount < spMin, spAlto = spAtivo && spMax > 0 && selectedAmount > spMax;
  const razaoSp = (m: 'express' | 'referencia'): string => spBaixo ? `Mínimo ${formatarKz(spMin)}` : spAlto ? `Máximo ${formatarKz(spMax)}` : sp?.metodos?.[m] === false ? 'Indisponível de momento' : '';
  const ativoGpo = spAtivo ? razaoSp('express') === '' : (!!config?.gpo.ativo || diretoKursipay);
  const ativoRef = spAtivo ? razaoSp('referencia') === '' : (!!config?.ref.ativo || diretoKursipay);
  // Mínimo e máximo do fornecedor ativo (da configuração do servidor): Sellorapay → os seus; kursiPay ligada → os dela; senão a transferência manual (500 Kz).
  const limitesRapidos: [number, number] = spAtivo ? [spMin, spMax > 0 ? spMax : Number.MAX_SAFE_INTEGER] : kursipay?.ativo ? [kursipay.valorMin ?? MINIMO_MANUAL_KZ, kursipay.valorMax ?? 1_000_000] : [MINIMO_MANUAL_KZ, 1_000_000];
  // Passo do valor: o mais baixo dos mínimos disponíveis (a transferência manual, 500 Kz). Sem manual disponível e com a Sellorapay ativa, vale o mínimo do servidor.
  const minimoValor = config !== null && !mostrarManual ? limitesRapidos[0] : spAtivo && config !== null && !ativoManual ? spMin : MINIMO_MANUAL_KZ;
  const isAmountValid = selectedAmount >= minimoValor;
  // Se o método escolhido deixou de estar disponível (valor mudou) volta à transferência manual; com a transferência escondida, passa ao primeiro método direto disponível (Express, senão Referência).
  useEffect(() => {
    const indisponivel = spAtivo && ((paymentMethod === 'gpo' && !ativoGpo) || (paymentMethod === 'ref' && !ativoRef));
    if (mostrarManual) { if (indisponivel) setPaymentMethod('manual'); return; }
    if (paymentMethod === 'manual' || indisponivel) { const alvo = ativoGpo ? 'gpo' : ativoRef ? 'ref' : null; if (alvo) setPaymentMethod(alvo); }
  }, [spAtivo, paymentMethod, ativoGpo, ativoRef, mostrarManual]);

  const limitesSp = spAtivo ? `Mínimo ${formatarKz(spMin)}${spMax > 0 ? ` · Máximo ${formatarKz(spMax)}` : ''}` : '';
  /** «Cancelar pedido» (com confirmação): cancelamento local; se o pagamento for confirmado depois, é creditado na mesma. */
  const blocoCancelar = (id: number) => (
    <div className="w-full mb-3" data-testid="sp-cancelar-bloco">
      {!spConfirmaCancelar ? (
        <Button type="button" variant="outline" className="w-full h-12 rounded-xl" data-testid="sp-cancelar" onClick={() => { setSpErroCancelar(''); setSpConfirmaCancelar(true); }}>Cancelar pedido</Button>
      ) : (
        <div role="group" aria-label="Confirmar o cancelamento" className="space-y-2 rounded-xl border border-border p-3 text-left">
          <p className="text-sm">Cancelar este pedido? Se já aprovaste ou pagaste, o saldo é creditado automaticamente na mesma.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="h-11 flex-1 basis-[7rem] rounded-xl" disabled={spACancelar} onClick={() => setSpConfirmaCancelar(false)}>Voltar</Button>
            <Button type="button" className="h-11 flex-1 basis-[9rem] rounded-xl font-bold" disabled={spACancelar} data-testid="sp-cancelar-confirmar" onClick={() => void cancelarPedido(id)}>{spACancelar ? 'A cancelar…' : 'Sim, cancelar pedido'}</Button>
          </div>
        </div>
      )}
      {spErroCancelar && <p role="alert" className="mt-2 text-sm text-destructive" data-testid="sp-cancelar-erro">{spErroCancelar}</p>}
    </div>
  );

  /** «Cancelar pedido» da kursiPay (com confirmação): cancelamento local; se a kursiPay confirmar o pagamento depois, o saldo é creditado na mesma. */
  const blocoCancelarKp = (id: number) => (
    <div className="w-full mb-3" data-testid="kp-cancelar-bloco">
      {!kpConfirmaCancelar ? (
        <Button type="button" variant="outline" className="w-full h-12 rounded-xl" data-testid="kp-cancelar" onClick={() => { setKpErroCancelar(''); setKpConfirmaCancelar(true); }}>Cancelar pedido</Button>
      ) : (
        <div role="group" aria-label="Confirmar o cancelamento" className="space-y-2 rounded-xl border border-border p-3 text-left">
          <p className="text-sm">Cancelar este pedido? Se já pagaste ou aprovaste, o saldo é creditado automaticamente na mesma.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="h-11 flex-1 basis-[7rem] rounded-xl" disabled={kpACancelar} onClick={() => setKpConfirmaCancelar(false)}>Voltar</Button>
            <Button type="button" className="h-11 flex-1 basis-[9rem] rounded-xl font-bold" disabled={kpACancelar} data-testid="kp-cancelar-confirmar" onClick={() => void cancelarPedidoKursipay(id)}>{kpACancelar ? 'A cancelar…' : 'Sim, cancelar pedido'}</Button>
          </div>
        </div>
      )}
      {kpErroCancelar && <p role="alert" className="mt-2 text-sm text-destructive" data-testid="kp-cancelar-erro">{kpErroCancelar}</p>}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) handleClose(); }}>
      <DialogContent ref={focoRef} className="sm:max-w-[420px] bg-card border-border rounded-2xl p-0 overflow-x-hidden overflow-y-auto max-h-[calc(100dvh-1rem)] pb-[env(safe-area-inset-bottom)]">

        {/* ── Step 1: Amount ── */}
        {step === 'amount' && (
          <div className="p-6">
            <DialogHeader className="mb-6">
              <div className="flex items-center gap-3 mb-1">
                <MoneyIcon className="w-10 h-10 shrink-0 text-primary" />
                <DialogTitle className="text-xl font-bold">Carregar Carteira</DialogTitle>
              </div>
              {saldo !== null && (
                <p className="text-sm text-muted-foreground ml-[52px]">
                  Saldo atual: <span className="font-semibold text-foreground">{saldo?.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>
                </p>
              )}
            </DialogHeader>

            {kursipay?.pendente && (
              <div className="mb-4 rounded-xl border border-border bg-secondary/50 p-3 text-sm" data-testid="kp-pedido-pendente">
                <p className="mb-3">Tens um pedido de {formatarKz(kursipay.pendente.valor)} a aguardar pagamento{kursipay.pendente.emVerificacao ? ' (a confirmar com a kursiPay)' : ''}. Continua o pagamento ou cancela-o.</p>
                <Button type="button" className="w-full h-12 mb-3 font-bold rounded-xl" data-testid="kp-continuar" onClick={() => continuarPedidoKursipay(kursipay.pendente!)}>Continuar pagamento</Button>
                {blocoCancelarKp(kursipay.pendente.id)}
              </div>
            )}
            {spPedido && (
              <div className="mb-4 rounded-xl border border-border bg-secondary/50 p-3 text-sm" data-testid="sp-pedido-pendente">
                <p className="mb-3">Tens um pedido Multicaixa ({spPedido.metodo === 'reference' ? 'Referência' : 'Express'}) pendente de {formatarKz(spPedido.valor)}. Se já o cancelaste na app ou não o vais pagar, podes cancelá-lo aqui.</p>
                {blocoCancelar(spPedido.id)}
              </div>
            )}
            <p className="text-sm text-muted-foreground mb-4">Escolhe o valor a carregar:</p>

            <div className="grid grid-cols-3 gap-2 mb-4">
              {!limitesCarregados && Array.from({ length: 6 }, (_, i) => <div key={i} aria-hidden="true" data-testid="valor-rapido-carregando" className="min-h-[44px] animate-pulse rounded-xl border border-border bg-secondary/40" />)}
              {(limitesCarregados ? valoresRapidos(limitesRapidos[0], limitesRapidos[1]) : []).map((v) => (
                <button
                  key={v}
                  data-testid="valor-rapido"
                  onClick={() => { setAmount(v); setCustomAmount(''); }}
                  className={cn(
                    "py-2.5 px-3 min-h-[44px] rounded-xl text-sm font-bold transition-all border",
                    amount === v
                      ? "bg-primary text-primary-foreground border-primary shadow-none"
                      : "bg-secondary border-border text-foreground hover:border-primary/50"
                  )}
                >
                  {v.toLocaleString('pt-PT', GRUPO_KZ)} Kz
                </button>
              ))}
            </div>

            <div className="mb-6">
              <label htmlFor="topup-valor" className="text-xs text-muted-foreground font-medium mb-1.5 block">Ou introduz um valor personalizado:</label>
              <div className="relative">
                <Input
                  id="topup-valor" inputMode="numeric" autoComplete="off" enterKeyHint="done"
                  placeholder="Ex: 15.000"
                  value={customAmount}
                  onChange={(e) => {
                    setCustomAmount(e.target.value);
                    setAmount('');
                  }}
                  className="h-11 pr-12 bg-secondary border-border"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">Kz</span>
              </div>
              {spAtivo && (
                <p className="mt-1.5 text-xs text-muted-foreground" data-testid="sp-limites">Multicaixa (Express e Referência): <span className="font-medium text-foreground">{limitesSp}</span></p>
              )}
              {spAtivo && selectedAmount >= minimoValor && (spBaixo || spAlto) && (
                <p role="alert" className="mt-1 text-xs text-amber-700 dark:text-amber-400" data-testid="sp-valor-aviso">
                  {spBaixo ? `O valor mínimo é ${formatarKz(spMin)}.` : `O valor máximo é ${formatarKz(spMax)}.`} Para pagar por Multicaixa escolhe um valor dentro dos limites{ativoManual && mostrarManual ? '; a transferência manual aceita este valor' : ''}.
                </p>
              )}
              {selectedAmount > 0 && selectedAmount < minimoValor && (
                <p className="text-xs text-destructive mt-1" role="alert" data-testid="valor-minimo">Valor mínimo: {formatarKz(minimoValor)}</p>
              )}
            </div>

            <Button
              className="w-full h-auto min-h-12 py-2 font-bold text-base bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl whitespace-normal"
              disabled={!isAmountValid}
              onClick={() => setStep('method')}
            >
              Continuar · {isAmountValid ? selectedAmount.toLocaleString('pt-PT', GRUPO_KZ) + ' Kz' : '–'}
              <ChevronRight className="w-4 h-4 ml-1" />
            </Button>
            <div className="mt-2 flex justify-center"><LinkAjuda tema="pagamentos" novaAba /></div>
          </div>
        )}

        {/* ── Step 2: Payment Method ── */}
        {step === 'method' && (
          <div className="p-6">
            <DialogHeader className="mb-6">
              <DialogTitle className="text-xl font-bold">Método de Pagamento</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Escolhe como pretendes pagar <span className="font-bold text-foreground">{selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>
              </p>
              {spAtivo && <p className="text-xs text-muted-foreground" data-testid="sp-limites-metodo">Multicaixa Express e Referência: {limitesSp}</p>}
            </DialogHeader>

            {avisoDireto && (
              <p role="status" className="mb-4 rounded-xl border border-border bg-secondary/50 p-3 text-sm" data-testid="aviso-direto-indisponivel">{MSG_DIRETO_INDISPONIVEL_AVISO}</p>
            )}
            <div className="space-y-3 mb-6">
              {kursipay?.hospedado && (
                <button
                  onClick={() => setPaymentMethod('kursipay')}
                  data-testid="metodo-kursipay"
                  className={cn(
                    "w-full flex items-center gap-4 p-4 rounded-xl border text-left transition-all",
                    paymentMethod === 'kursipay'
                      ? "border-primary bg-primary/5 shadow-none"
                      : "border-border bg-secondary/30 hover:border-border/80"
                  )}
                >
                  <div className={cn("w-10 h-10 rounded-full flex items-center justify-center shrink-0", paymentMethod === 'kursipay' ? "bg-primary text-primary-foreground" : "bg-secondary text-foreground")}>
                    <CreditCard className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <h3 className="font-bold text-sm">Pagar online</h3>
                    <p className="text-xs text-muted-foreground">PayPay e outros métodos (abre a página de pagamento)</p>
                  </div>
                  <div className={cn("w-5 h-5 rounded-full border-2 flex items-center justify-center", paymentMethod === 'kursipay' ? "border-primary bg-primary" : "border-muted")}>
                    {paymentMethod === 'kursipay' && <Check className="w-3 h-3 text-primary-foreground" />}
                  </div>
                </button>
              )}
              <button
                onClick={() => ativoGpo && setPaymentMethod('gpo')}
                disabled={!ativoGpo}
                aria-disabled={!ativoGpo}
                data-testid="metodo-gpo"
                className={cn(
                  "w-full flex items-center gap-4 p-4 rounded-xl border text-left transition-all",
                  paymentMethod === 'gpo'
                    ? "border-primary bg-primary/5 shadow-none"
                    : "border-border bg-secondary/30 hover:border-border/80",
                  !ativoGpo && "opacity-60 cursor-not-allowed"
                )}
              >
                <div className="w-12 h-12 rounded-lg bg-white flex items-center justify-center shrink-0 p-1 border border-border/50">
                  <img src="/mcx-express.png" alt="Multicaixa Express" className="w-full h-full object-contain" />
                </div>
                <div className="flex-1">
                  <h3 className="font-bold text-sm">Multicaixa Express</h3>
                  {ativoGpo ? <p className="text-xs text-muted-foreground">{diretoKursipay || spAtivo ? 'Aprova no telemóvel, sem sair daqui' : 'Aprovação imediata no telemóvel'}</p>
                    : spAtivo ? <p className="text-xs font-semibold text-muted-foreground" data-testid="razao-gpo">{razaoSp('express')}</p>
                    : <p className="text-xs font-semibold text-muted-foreground" data-testid="brevemente-gpo">{config?.gpo.rotulo ?? 'Brevemente'}</p>}
                </div>
                <div className={cn("w-5 h-5 rounded-full border-2 flex items-center justify-center", paymentMethod === 'gpo' ? "border-primary bg-primary" : "border-muted")}>
                  {paymentMethod === 'gpo' && <Check className="w-3 h-3 text-primary-foreground" />}
                </div>
              </button>

              <button
                onClick={() => ativoRef && setPaymentMethod('ref')}
                disabled={!ativoRef}
                aria-disabled={!ativoRef}
                data-testid="metodo-ref"
                className={cn(
                  "w-full flex items-center gap-4 p-4 rounded-xl border text-left transition-all",
                  paymentMethod === 'ref'
                    ? "border-primary bg-primary/5 shadow-none"
                    : "border-border bg-secondary/30 hover:border-border/80",
                  !ativoRef && "opacity-60 cursor-not-allowed"
                )}
              >
                <div className="w-12 h-12 rounded-lg bg-white flex items-center justify-center shrink-0 p-1 border border-border/50">
                  <img src="/multicaixa-ref.png" alt="Multicaixa" className="w-full h-full object-contain" />
                </div>
                <div className="flex-1">
                  <h3 className="font-bold text-sm">Pagamento por Referência</h3>
                  {ativoRef ? <p className="text-xs text-muted-foreground">{spAtivo ? 'Paga num ATM ou no Multicaixa Express' : diretoKursipay ? 'Paga no ATM, Multicaixa Express ou banco' : 'Paga no ATM ou Homebanking'}</p>
                    : spAtivo ? <p className="text-xs font-semibold text-muted-foreground" data-testid="razao-ref">{razaoSp('referencia')}</p>
                    : <p className="text-xs font-semibold text-muted-foreground" data-testid="brevemente-ref">{config?.ref.rotulo ?? 'Brevemente'}</p>}
                </div>
                <div className={cn("w-5 h-5 rounded-full border-2 flex items-center justify-center", paymentMethod === 'ref' ? "border-primary bg-primary" : "border-muted")}>
                  {paymentMethod === 'ref' && <Check className="w-3 h-3 text-primary-foreground" />}
                </div>
              </button>

              {mostrarManual && (
                <button
                  onClick={() => ativoManual && setPaymentMethod('manual')}
                  disabled={!ativoManual}
                  aria-disabled={!ativoManual}
                  data-testid="metodo-manual"
                  className={cn(
                    "w-full flex items-center gap-4 p-4 rounded-xl border text-left transition-all",
                    paymentMethod === 'manual'
                      ? "border-primary bg-primary/5 shadow-none"
                      : "border-border bg-secondary/30 hover:border-border/80",
                    !ativoManual && "opacity-60 cursor-not-allowed"
                  )}
                >
                  <div className={cn("w-10 h-10 rounded-full flex items-center justify-center shrink-0", paymentMethod === 'manual' ? "bg-primary text-primary-foreground" : "bg-secondary text-foreground")}>
                    <Building2 className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <h3 className="font-bold text-sm">Transferência Manual</h3>
                    <p className="text-xs text-muted-foreground" data-testid="manual-descricao">{ativoManual ? 'Envio de comprovativo (mais lento)' : configErro ? 'Não foi possível carregar os dados. Tenta mais tarde.' : config ? 'Indisponível de momento' : 'A carregar…'}</p>
                  </div>
                  <div className={cn("w-5 h-5 rounded-full border-2 flex items-center justify-center", paymentMethod === 'manual' ? "border-primary bg-primary" : "border-muted")}>
                    {paymentMethod === 'manual' && <Check className="w-3 h-3 text-primary-foreground" />}
                  </div>
                </button>
              )}
            </div>

            {error && (
              <div role="alert" data-testid="metodo-erro" className="flex items-center gap-2 text-destructive text-xs mb-4 bg-destructive/10 p-2.5 rounded-lg">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}

            {kpCriando === 'referencia' && (
              <div role="status" aria-live="polite" className="flex items-start gap-3 text-sm text-foreground bg-secondary/50 border border-border p-3 rounded-xl mb-4" data-testid="kursipay-criando">
                <Loader2 className="w-5 h-5 shrink-0 mt-0.5 animate-spin text-primary" aria-hidden="true" />
                <p>{MSG_CRIANDO_REFERENCIA}</p>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className="flex-1 basis-[7rem] min-h-[44px] h-auto rounded-xl whitespace-normal" onClick={() => setStep('amount')} disabled={loading}>
                Voltar
              </Button>
              <Button
                className="flex-1 basis-[7rem] h-auto min-h-12 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl whitespace-normal"
                onClick={handleMethodContinue}
                disabled={loading}
              >
                {loading ? 'Aguarde...' : 'Continuar'}
                <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </div>
        )}

        {/* ── Step: GPO Phone Input ── */}
        {step === 'gpo_phone' && (
          <div className="p-6">
            <DialogHeader className="mb-6">
              <DialogTitle className="text-xl font-bold">Multicaixa Express</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Introduz o número de telemóvel associado ao teu Multicaixa Express. Vais receber uma notificação para aprovar o pagamento.
              </p>
            </DialogHeader>

            <div className="mb-6">
              <label className="text-xs text-muted-foreground font-medium mb-1.5 block">Número de Telemóvel</label>
              <Input
                placeholder="Ex: 922 000 000"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value.replace(/\D/g, ''))}
                className="bg-secondary border-border"
                maxLength={15}
              />
            </div>

            {error && (
              <div className="flex items-center gap-2 text-destructive text-xs mb-4 bg-destructive/10 p-2.5 rounded-lg">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}

            <div className="flex gap-2">
              <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setStep('method')} disabled={loading}>
                Voltar
              </Button>
              <Button
                className="flex-[2] h-12 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl"
                onClick={handleGpoSubmit}
                disabled={loading || phoneNumber.length < 9}
              >
                {loading ? 'A enviar pedido...' : `Pagar ${selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz`}
              </Button>
            </div>
          </div>
        )}

        {/* ── Sellorapay: telemóvel (Express), à espera da aprovação, referência e concluído ── */}
        {step === 'sp_phone' && (
          <div className="p-6" data-testid="sp-phone">
            <DialogHeader className="mb-5">
              <DialogTitle className="text-xl font-bold">Multicaixa Express</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Introduz o número de telemóvel associado ao teu Multicaixa Express. Vais receber um pedido para aprovar {formatarKz(selectedAmount)}. O número é usado apenas para este pagamento.
              </p>
              <p className="text-xs text-muted-foreground" data-testid="sp-limites-telefone">{limitesSp}</p>
            </DialogHeader>
            <div className="mb-4">
              <label htmlFor="sp-telefone" className="text-xs text-muted-foreground font-medium mb-1.5 block">Número de Telemóvel</label>
              <Input
                id="sp-telefone" data-foco data-testid="sp-telefone"
                placeholder="Ex: 923 456 789" inputMode="tel" autoComplete="tel" enterKeyHint="done"
                aria-invalid={error ? true : undefined} aria-describedby={error ? 'sp-erro' : undefined}
                value={phoneNumber} disabled={spEnviando}
                onChange={(e) => { setPhoneNumber(e.target.value.replace(/[^\d+ ]/g, '')); if (error) setError(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && phoneNumber.replace(/\D/g, '').length >= 9 && !spEnviando) void handleSpSubmit('express'); }}
                className="h-11 bg-secondary border-border"
                maxLength={17}
              />
            </div>
            <div role="status" aria-live="polite" className="min-h-0">
              {spEnviando && (
                <p className="flex items-start gap-2 text-sm text-muted-foreground mb-4" data-testid="sp-enviando">
                  <Loader2 className="w-4 h-4 mt-0.5 shrink-0 animate-spin" aria-hidden="true" />
                  A enviar o pedido para o teu telemóvel… pode demorar até 30 segundos
                </p>
              )}
            </div>
            {error && (
              <div id="sp-erro" role="alert" className="flex items-center gap-2 text-destructive text-sm mb-4 bg-destructive/10 p-2.5 rounded-lg" data-testid="sp-erro">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" className="flex-1 basis-[7rem] h-auto min-h-12 rounded-xl whitespace-normal" onClick={() => { setError(''); setStep('method'); }} disabled={spEnviando}>Voltar</Button>
              <Button
                className="flex-[2] basis-[11rem] h-auto min-h-12 py-2 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl whitespace-normal"
                data-testid="sp-pagar"
                onClick={() => void handleSpSubmit('express')}
                disabled={spEnviando || phoneNumber.replace(/\D/g, '').length < 9}
              >
                {spEnviando ? 'A enviar…' : `Pagar ${formatarKz(selectedAmount)}`}
              </Button>
            </div>
          </div>
        )}

        {step === 'sp_espera' && (
          <div className="p-8 flex flex-col items-center text-center" data-testid="sp-espera">
            <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mb-5" aria-hidden="true">
              <Smartphone className={cn("w-10 h-10 text-primary", !spPendente && "animate-pulse")} />
            </div>
            <div role="status" aria-live="polite" className="w-full">
              {(spVerificando || spPerdido) ? (
                <>
                  <DialogTitle tabIndex={-1} data-foco className="text-2xl font-bold mb-2 outline-none" data-testid="sp-verificando">Estamos a verificar o teu pedido…</DialogTitle>
                  <p className="text-muted-foreground mb-6">Isto pode demorar alguns segundos. Não precisas de fazer outro pedido: se o pagamento for criado, o saldo é creditado automaticamente.</p>
                </>
              ) : spRevisao ? (
                <>
                  <DialogTitle tabIndex={-1} data-foco className="text-2xl font-bold mb-2 outline-none" data-testid="sp-revisao">Pagamento em análise</DialogTitle>
                  <p className="text-muted-foreground mb-6">Estamos a confirmar o pagamento. O saldo é creditado assim que estiver confirmado.</p>
                </>
              ) : !spPendente ? (
                <>
                  <DialogTitle tabIndex={-1} data-foco className="text-2xl font-bold mb-2 outline-none" data-testid="sp-aprova">Aprova o pedido na app Multicaixa Express</DialogTitle>
                  <p className="text-muted-foreground mb-6">
                    Enviámos um pedido de {formatarKz(spValor)} para o teu telemóvel. Abre a app e aprova o pagamento. O saldo é creditado automaticamente e este ecrã atualiza-se sozinho.
                  </p>
                </>
              ) : (
                <>
                  <DialogTitle tabIndex={-1} data-foco className="text-2xl font-bold mb-2 outline-none" data-testid="sp-ainda-pendente">Ainda pendente</DialogTitle>
                  <p className="text-muted-foreground mb-6">
                    Ainda não recebemos a tua aprovação. Se já aprovaste, o saldo é creditado automaticamente assim que o pagamento for confirmado. Se não recebeste o pedido, fecha e tenta de novo.
                  </p>
                </>
              )}
            </div>
            {spPendente && !spVerificando && !spPerdido && (
              <Button className="w-full h-12 mb-3 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl" data-testid="sp-verificar" onClick={() => setSpVerificar((n) => n + 1)}>Verificar agora</Button>
            )}
            {spTopupId !== null && !spVerificando && !spPerdido && blocoCancelar(spTopupId)}
            <Button variant="outline" className="w-full h-12 rounded-xl" onClick={handleClose}>Fechar</Button>
          </div>
        )}

        {step === 'sp_ref' && (
          <div className="p-6" data-testid="sp-ref">
            {spExpirada ? (
              <div className="flex flex-col items-center text-center py-2">
                <div className="w-20 h-20 rounded-full bg-secondary border border-border flex items-center justify-center mb-5" aria-hidden="true"><Clock className="w-10 h-10 text-muted-foreground" /></div>
                <div role="status" aria-live="polite" className="w-full">
                  <DialogTitle tabIndex={-1} data-foco className="text-xl font-bold mb-2 outline-none" data-testid="sp-expirada">{MSG_REF_EXPIRADA}</DialogTitle>
                </div>
                <Button className="w-full h-12 mt-4 mb-3 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl" data-testid="sp-nova-ref" onClick={() => { setSpExpirada(false); setStep('method'); }}>Gerar nova referência</Button>
                <Button variant="outline" className="w-full h-12 rounded-xl" onClick={handleClose}>Fechar</Button>
              </div>
            ) : !spRef ? (
              <div className="flex flex-col items-center text-center py-4">
                <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mb-5" aria-hidden="true"><Receipt className="w-10 h-10 text-primary animate-pulse" /></div>
                <div role="status" aria-live="polite" className="w-full">
                  {(spVerificando || spPerdido) && !spEnviando ? (
                    <>
                      <DialogTitle tabIndex={-1} data-foco className="text-xl font-bold mb-2 outline-none" data-testid="sp-verificando">Estamos a verificar o teu pedido…</DialogTitle>
                      <p className="text-muted-foreground mb-6">Isto pode demorar alguns segundos. Não precisas de fazer outro pedido.</p>
                    </>
                  ) : (
                    <>
                      <DialogTitle tabIndex={-1} data-foco className="text-xl font-bold mb-2 outline-none" data-testid="sp-a-gerar">A gerar a referência…</DialogTitle>
                      <p className="text-muted-foreground mb-6">Pode demorar até 20 segundos.</p>
                    </>
                  )}
                </div>
                <Button variant="outline" className="w-full h-12 rounded-xl" onClick={handleClose}>Fechar</Button>
              </div>
            ) : (
              <>
                <DialogHeader className="mb-5">
                  <div className="flex items-center gap-3 mb-1">
                    <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center"><Receipt className="w-5 h-5 text-primary" /></div>
                    <DialogTitle tabIndex={-1} data-foco className="text-xl font-bold outline-none">Referência Gerada</DialogTitle>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1" data-testid="sp-instrucao">Paga num ATM ou no Multicaixa Express (Pagamentos › Por referência)</p>
                </DialogHeader>
                <div role="status" aria-live="polite" className="sr-only">Referência gerada. Entidade {spRef.entidade}, referência {spRef.referencia}.</div>
                <div className="bg-secondary/60 border border-border rounded-xl p-5 space-y-4 mb-6">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Entidade</p>
                      <p className="text-lg font-bold font-mono tracking-widest select-all" data-testid="sp-entidade">{spRef.entidade}</p>
                    </div>
                    <Button variant="outline" size="icon" className="h-11 w-11 rounded-lg shrink-0" aria-label="Copiar entidade" data-testid="sp-copiar-entidade" onClick={() => copiar(spRef.entidade, 'entidade')}>
                      {copiado === 'entidade' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                    </Button>
                  </div>
                  <div className="h-px bg-border" />
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Referência</p>
                      <p className="text-xl font-bold font-mono tracking-widest text-primary select-all" data-testid="sp-referencia">{spRef.referencia.replace(/(.{3})/g, '$1 ').trim()}</p>
                    </div>
                    <Button variant="outline" size="icon" className="h-11 w-11 rounded-lg shrink-0" aria-label="Copiar referência" data-testid="sp-copiar-referencia" onClick={() => copiar(spRef.referencia, 'referencia')}>
                      {copiado === 'referencia' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                    </Button>
                  </div>
                  <div className="h-px bg-border" />
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Valor a Pagar</p>
                      <p className="text-lg font-bold select-all" data-testid="sp-valor">{formatarKz(spValor)}</p>
                    </div>
                    <Button variant="outline" size="icon" className="h-11 w-11 rounded-lg shrink-0" aria-label="Copiar valor" data-testid="sp-copiar-valor" onClick={() => copiar(String(spValor), 'valor')}>
                      {copiado === 'valor' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                    </Button>
                  </div>
                  {spRef.validaAte && (
                    <>
                      <div className="h-px bg-border" />
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Válida até</p>
                          <p className="text-sm font-semibold select-all" data-testid="sp-prazo">{new Date(spRef.validaAte).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })}</p>
                        </div>
                        <Button variant="outline" size="icon" className="h-11 w-11 rounded-lg shrink-0" aria-label="Copiar validade" data-testid="sp-copiar-validade" onClick={() => copiar(new Date(spRef.validaAte as string).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' }), 'validade')}>
                          {copiado === 'validade' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                        </Button>
                      </div>
                    </>
                  )}
                  {erroCopia && <p role="alert" className="text-sm text-destructive" data-testid="sp-copiar-erro">{MENSAGEM_COPIAR_FALHOU}</p>}
                </div>
                <div className="w-full bg-secondary/60 border border-border rounded-xl p-4 mb-6">
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Depois de pagares, o saldo entra <span className="font-semibold text-foreground">automaticamente</span> na tua carteira assim que o pagamento for confirmado. Não precisas de enviar comprovativo.
                  </p>
                </div>
                {spTopupId !== null && blocoCancelar(spTopupId)}
                <Button className="w-full h-12 font-bold rounded-xl" onClick={handleClose}>Entendi, já copiei os dados</Button>
              </>
            )}
          </div>
        )}

        {step === 'sp_cancelado' && (
          <div className="p-8 flex flex-col items-center text-center" data-testid="sp-cancelado">
            <div className="w-20 h-20 rounded-full bg-secondary border border-border flex items-center justify-center mb-5" aria-hidden="true"><XCircle className="w-10 h-10 text-muted-foreground" /></div>
            <div role="status" aria-live="polite" className="w-full">
              <DialogTitle tabIndex={-1} data-foco className="text-2xl font-bold mb-2 outline-none" data-testid="sp-cancelado-titulo">{spCancelado === 'utilizador' ? 'Pedido cancelado' : 'Cancelado ou não concluído'}</DialogTitle>
              <p className="text-muted-foreground mb-6" data-testid="sp-cancelado-texto">
                {spCancelado === 'utilizador' ? 'O pedido foi cancelado.' : 'Este pedido foi cancelado ou não chegou a ser concluído.'} Se já tiveres pago, o saldo é creditado automaticamente. Podes tentar de novo quando quiseres.
              </p>
            </div>
            <Button className="w-full h-12 mb-3 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl" data-testid="sp-cancelado-tentar" onClick={() => { setError(''); setStep('method'); }}>Tentar de novo</Button>
            <Button variant="outline" className="w-full h-12 rounded-xl" onClick={handleClose}>Fechar</Button>
          </div>
        )}

        {step === 'sp_ok' && (
          <div className="p-8 flex flex-col items-center text-center" data-testid="sp-ok">
            <div className="w-20 h-20 rounded-full bg-green-500/15 border border-green-500/30 flex items-center justify-center mb-5" aria-hidden="true">
              <CheckCircle2 className="w-10 h-10 text-green-700 dark:text-green-500" />
            </div>
            <div role="status" aria-live="polite" className="w-full">
              <DialogTitle tabIndex={-1} data-foco className="text-2xl font-bold mb-2 outline-none">Pagamento confirmado</DialogTitle>
              <p className="text-muted-foreground mb-6">O saldo já está na tua carteira.{saldo !== null && <> Saldo atual: <span className="font-semibold text-foreground" data-testid="sp-saldo">{formatarKz(saldo)}</span></>}</p>
            </div>
            <Button className="w-full h-12 font-bold rounded-xl" onClick={handleClose}>Concluir</Button>
          </div>
        )}

        {/* ── Step: GPO Success ── */}
        {/* ── kursiPay (cobrança direta): telemóvel, à espera da aprovação, referência e concluído ── */}
        {step === 'kursipay_phone' && (
          <div className="p-6" data-testid="kursipay-phone">
            <DialogHeader className="mb-5">
              <DialogTitle className="text-xl font-bold">Multicaixa Express</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Introduz o número de telemóvel associado ao teu Multicaixa Express. Vais receber um pedido para aprovar {selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz. O número é usado apenas para este pagamento.
              </p>
            </DialogHeader>
            <div className="mb-6">
              <label className="text-xs text-muted-foreground font-medium mb-1.5 block">Número de Telemóvel</label>
              <Input
                placeholder="Ex: 923 456 789"
                inputMode="tel"
                autoComplete="tel"
                data-testid="kursipay-telefone"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value.replace(/[^\d+ ]/g, ''))}
                className="bg-secondary border-border"
                maxLength={17}
              />
            </div>
            {error && (
              <div className="flex items-center gap-2 text-destructive text-xs mb-4 bg-destructive/10 p-2.5 rounded-lg" data-testid="kursipay-erro">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}
            {kpCriando === 'express' && (
              <div role="status" aria-live="polite" className="flex items-start gap-3 text-sm text-foreground bg-secondary/50 border border-border p-3 rounded-xl mb-4" data-testid="kursipay-criando">
                <Loader2 className="w-5 h-5 shrink-0 mt-0.5 animate-spin text-primary" aria-hidden="true" />
                <p>{MSG_CRIANDO_EXPRESS}</p>
              </div>
            )}
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1 rounded-xl" onClick={() => { setError(''); setStep('method'); }} disabled={loading}>Voltar</Button>
              <Button
                className="flex-[2] h-12 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl"
                data-testid="kursipay-pagar"
                onClick={() => void handleKursipaySubmit('express')}
                disabled={loading || phoneNumber.replace(/\D/g, '').length < 9}
              >
                {loading ? 'A enviar pedido...' : `Pagar ${selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz`}
              </Button>
            </div>
          </div>
        )}

        {step === 'kursipay_espera' && (
          <div className="p-8 flex flex-col items-center text-center" data-testid="kursipay-espera">
            <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mb-5">
              <Smartphone className={cn("w-10 h-10 text-primary", !kursipayPendente && "animate-pulse")} />
            </div>
            {kursipayVerificacao ? (
              <>
                <DialogTitle className="text-2xl font-bold mb-2" data-testid="kursipay-em-verificacao">A confirmar o teu pedido</DialogTitle>
                <p className="text-muted-foreground mb-6" data-testid="kursipay-em-verificacao-texto">{MSG_EM_VERIFICACAO}</p>
              </>
            ) : !kursipayPendente ? (
              <>
                <DialogTitle className="text-2xl font-bold mb-2">Aprova no teu telemóvel</DialogTitle>
                <p className="text-muted-foreground mb-6">
                  Enviámos um pedido de {selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz para o teu Multicaixa Express. Abre a app e aprova o pagamento. O saldo é creditado automaticamente e este ecrã atualiza-se sozinho.
                </p>
              </>
            ) : (
              <>
                <DialogTitle className="text-2xl font-bold mb-2" data-testid="kursipay-ainda-pendente">Ainda pendente</DialogTitle>
                <p className="text-muted-foreground mb-6">
                  Ainda não recebemos a tua aprovação. Se já aprovaste, o saldo é creditado automaticamente assim que o pagamento for confirmado. Se não recebeste o pedido, fecha e tenta de novo.
                </p>
                <Button className="w-full h-12 mb-3 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl" data-testid="kursipay-verificar" onClick={() => setKursipayVerificar((n) => n + 1)}>Verificar agora</Button>
              </>
            )}
            {kursipayTopupId !== null && blocoCancelarKp(kursipayTopupId)}
            <Button variant="outline" className="w-full rounded-xl" onClick={handleClose}>Fechar</Button>
          </div>
        )}

        {step === 'kursipay_hospedado' && (
          <div className="p-8 flex flex-col items-center text-center" data-testid="kursipay-hospedado">
            <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mb-5">
              <CreditCard className="w-10 h-10 text-primary animate-pulse" />
            </div>
            <DialogTitle className="text-2xl font-bold mb-2">{kursipayVerificacao && !kursipayUrl ? 'A confirmar o teu pedido' : 'A aguardar o pagamento'}</DialogTitle>
            <p className="text-muted-foreground mb-6" data-testid={kursipayVerificacao && !kursipayUrl ? 'kursipay-em-verificacao-texto' : undefined}>
              {kursipayVerificacao && !kursipayUrl
                ? MSG_EM_VERIFICACAO
                : kursipay?.embutido
                ? <>O pedido de {selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz continua pendente. Se fechaste o pagamento sem concluir, podes continuar. O saldo é creditado automaticamente quando o pagamento for confirmado.</>
                : <>Conclui o pagamento de {selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz na página que abriu. O saldo é creditado automaticamente quando o pagamento for confirmado.</>}
            </p>
            {kursipay?.embutido && kursipayUrl && (
              <Button className="w-full h-12 mb-3 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl" data-testid="kursipay-continuar" onClick={() => setEmbutidoAberto(true)}>Continuar pagamento</Button>
            )}
            {kursipayUrl && <a href={kursipayUrl} target="_blank" rel="noopener noreferrer" data-testid="kursipay-abrir" className="w-full h-12 mb-3 inline-flex items-center justify-center font-bold rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground">
              Abrir página de pagamento
            </a>}
            {kursipayTopupId !== null && blocoCancelarKp(kursipayTopupId)}
            <Button variant="outline" className="w-full rounded-xl" onClick={handleClose}>Fechar</Button>
          </div>
        )}

        {step === 'kursipay_ref' && kursipayRef && (
          <div className="p-6" data-testid="kursipay-ref">
            <DialogHeader className="mb-5">
              <div className="flex items-center gap-3 mb-1">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                  <Receipt className="w-5 h-5 text-primary" />
                </div>
                <DialogTitle className="text-xl font-bold">Referência Gerada</DialogTitle>
              </div>
              <p className="text-sm text-muted-foreground mt-1">
                Paga a referência abaixo num ATM, no Multicaixa Express ou no teu Homebanking.
              </p>
            </DialogHeader>
            <div className="bg-secondary/60 border border-border rounded-xl p-5 space-y-4 mb-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Entidade</p>
                  <p className="text-lg font-bold font-mono tracking-widest select-all" data-testid="kursipay-entidade">{kursipayRef.entidade}</p>
                </div>
                <Button variant="outline" size="icon" className="h-11 w-11 rounded-lg shrink-0" aria-label="Copiar entidade" data-testid="kursipay-copiar-entidade" onClick={() => copiar(kursipayRef.entidade, 'entidade')}>
                  {copiado === 'entidade' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                </Button>
              </div>
              <div className="h-px bg-border" />
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Referência</p>
                  <p className="text-xl font-bold font-mono tracking-widest text-primary select-all" data-testid="kursipay-referencia">{kursipayRef.referencia.replace(/(.{3})/g, '$1 ').trim()}</p>
                </div>
                <Button variant="outline" size="icon" className="h-11 w-11 rounded-lg shrink-0" aria-label="Copiar referência" data-testid="kursipay-copiar-referencia" onClick={() => copiar(kursipayRef.referencia, 'referencia')}>
                  {copiado === 'referencia' ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}
                </Button>
              </div>
              <div className="h-px bg-border" />
              <div>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Valor a Pagar</p>
                <p className="text-lg font-bold" data-testid="kursipay-valor">{kursipayRef.valor.toLocaleString('pt-PT', GRUPO_KZ)} Kz</p>
              </div>
              {erroCopia && <p role="alert" className="text-sm text-destructive" data-testid="kursipay-copiar-erro">{MENSAGEM_COPIAR_FALHOU}</p>}
              {kursipayRef.validaAte && (
                <>
                  <div className="h-px bg-border" />
                  <div>
                    <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Válida até</p>
                    <p className="text-sm font-semibold" data-testid="kursipay-prazo">{new Date(kursipayRef.validaAte).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })}</p>
                  </div>
                </>
              )}
            </div>
            <div className="w-full bg-secondary/60 border border-border rounded-xl p-4 mb-6">
              <p className="text-xs text-muted-foreground leading-relaxed">
                Depois de pagares, o saldo entra <span className="font-semibold text-foreground">automaticamente</span> na tua carteira assim que o pagamento for confirmado. Não precisas de enviar comprovativo.
              </p>
            </div>
            {kursipayTopupId !== null && blocoCancelarKp(kursipayTopupId)}
            <Button className="w-full h-12 font-bold rounded-xl" onClick={handleClose}>
              Entendi, já copiei os dados
            </Button>
          </div>
        )}

        {step === 'kursipay_cancelado' && (
          <div className="p-8 flex flex-col items-center text-center" data-testid="kursipay-cancelado">
            <div className="w-20 h-20 rounded-full bg-secondary border border-border flex items-center justify-center mb-5"><XCircle className="w-10 h-10 text-muted-foreground" aria-hidden="true" /></div>
            <DialogTitle className="text-2xl font-bold mb-2">{kpCanceladoPeloUtilizador ? 'Pedido cancelado' : 'Pedido não concluído'}</DialogTitle>
            <p className="text-muted-foreground mb-6">O pedido foi cancelado. Se já tiveres pago, o saldo é creditado automaticamente na mesma, assim que o pagamento for confirmado.</p>
            <Button className="w-full h-12 mb-3 font-bold rounded-xl" data-testid="kp-novo" onClick={handleReset}>Fazer outro carregamento</Button>
            <Button variant="outline" className="w-full rounded-xl" onClick={handleClose}>Fechar</Button>
          </div>
        )}

        {/* Checkout hospedado dentro de um cartão (só com a chave `embutido`). Camada própria por cima deste modal. */}
        {kursipay?.embutido && step === 'kursipay_hospedado' && kursipayUrl && (
          <CheckoutKursipayEmbutido
            aberto={embutidoAberto}
            url={kursipayUrl}
            valor={selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)}
            onFechar={() => setEmbutidoAberto(false)}
            onSinal={() => setKursipayAcelerar((n) => n + 1)}
            onRetorno={() => { setEmbutidoAberto(false); setKursipayAcelerar((n) => n + 1); }}
          />
        )}

        {step === 'kursipay_ok' && (
          <div className="p-8 flex flex-col items-center text-center" data-testid="kursipay-ok">
            <div className="w-20 h-20 rounded-full bg-green-500/15 border border-green-500/30 flex items-center justify-center mb-5">
              <CheckCircle2 className="w-10 h-10 text-green-500" />
            </div>
            <DialogTitle className="text-2xl font-bold mb-2">Pagamento confirmado</DialogTitle>
            <p className="text-muted-foreground mb-6">O saldo já está na tua carteira.</p>
            <Button className="w-full h-12 font-bold rounded-xl" onClick={handleClose}>Concluir</Button>
          </div>
        )}

        {step === 'gpo_success' && (
          <div className="p-8 flex flex-col items-center text-center">
            <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mb-5">
              <Smartphone className="w-10 h-10 text-primary animate-pulse" />
            </div>
            <h2 className="text-2xl font-bold mb-2">Verifica o teu telemóvel!</h2>
            <p className="text-muted-foreground mb-6">
              Enviamos um pedido de pagamento para o teu Multicaixa Express. 
              Abre a app no telemóvel e confirma a cobrança.
            </p>
            <div className="w-full bg-secondary/60 border border-border rounded-xl p-4 mb-6 text-left">
              <p className="text-xs text-muted-foreground leading-relaxed">
                <span className="font-semibold text-foreground">Atenção:</span><br />
                O saldo será creditado automaticamente na tua conta assim que aprovares o pagamento na app. Podes fechar esta janela com segurança.
              </p>
            </div>
            <Button className="w-full h-12 font-bold rounded-xl" onClick={handleClose}>
              Concluir
            </Button>
          </div>
        )}

        {/* ── Step: REF Success ── */}
        {step === 'ref_success' && refData && (
          <div className="p-6">
            <DialogHeader className="mb-5">
              <div className="flex items-center gap-3 mb-1">
                <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                  <Receipt className="w-5 h-5 text-primary" />
                </div>
                <DialogTitle className="text-xl font-bold">Referência Gerada</DialogTitle>
              </div>
              <p className="text-sm text-muted-foreground mt-1">
                Paga a referência abaixo num ATM ou através do teu Homebanking.
              </p>
            </DialogHeader>

            <div className="bg-secondary/60 border border-border rounded-xl p-5 space-y-4 mb-6">
              <div>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Entidade</p>
                <p className="text-lg font-bold font-mono tracking-widest">{refData.entity}</p>
              </div>
              <div className="h-px bg-border" />
              <div>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Referência</p>
                <p className="text-xl font-bold font-mono tracking-widest text-primary">{refData.referenceNumber.replace(/(.{3})/g, '$1 ').trim()}</p>
              </div>
              <div className="h-px bg-border" />
              <div>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Valor a Pagar</p>
                <p className="text-lg font-bold">{selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz</p>
              </div>
            </div>

            <div className="w-full bg-secondary/60 border border-border rounded-xl p-4 mb-6">
              <p className="text-xs text-muted-foreground leading-relaxed">
                O saldo será creditado <span className="font-semibold text-foreground">automaticamente</span> assim que o pagamento for confirmado pelo banco. 
                A referência é válida até {new Date(refData.dueDate).toLocaleDateString('pt-PT')}.
              </p>
            </div>

            <Button className="w-full h-12 font-bold rounded-xl" onClick={handleClose}>
              Entendi, já copiei os dados
            </Button>
          </div>
        )}

        {/* ── Step: Manual Transfer Instructions ── */}
        {step === 'transfer' && (
          <div className="p-6">
            <DialogHeader className="mb-5">
              <DialogTitle className="text-xl font-bold">Dados para Transferência</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Faz uma transferência bancária de <span className="font-bold text-foreground">{selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span> para a conta abaixo.
              </p>
            </DialogHeader>

            <div className="bg-secondary/60 border border-border rounded-xl p-4 space-y-3 mb-5">
              <div>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Beneficiário</p>
                <p className="text-sm font-bold" data-testid="transfer-titular">{config?.manual.titular}</p>
              </div>
              <div className="h-px bg-border" />
              <div>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">NIB</p>
                <div className="flex items-center justify-between gap-2">
                  <code className="text-sm font-bold font-mono tracking-wider select-all" data-testid="transfer-nib">{config?.manual.nibFormatado}</code>
                  <button
                    onClick={() => { void copyIban(); }} aria-label="Copiar NIB" data-testid="transfer-copiar-nib"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-background border border-border hover:bg-secondary transition-colors"
                  >
                    {copiedIban ? <Check className="w-4 h-4 text-green-700 dark:text-green-500" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
                  </button>
                </div>
                {erroCopia && <p role="alert" className="mt-1 text-sm text-destructive" data-testid="transfer-copiar-erro">{MENSAGEM_COPIAR_FALHOU}</p>}
              </div>
              <div className="h-px bg-border" />
              <div>
                <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-semibold mb-1">Valor</p>
                <p className="text-sm font-bold">{selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz</p>
              </div>
            </div>

            <div className="flex gap-2">
              <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setStep('method')}>
                Voltar
              </Button>
              <Button
                className="flex-1 h-12 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl"
                onClick={() => setStep('confirm')}
              >
                Já transferi
                <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </div>
        )}

        {/* ── Step: Manual PDF upload ── */}
        {step === 'confirm' && (
          <div className="p-6">
            <DialogHeader className="mb-5">
              <DialogTitle className="text-xl font-bold">Anexar Comprovativo</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Anexa o comprovativo da transferência em PDF para verificação.
              </p>
            </DialogHeader>

            <div className="mb-4">
              <label className="text-xs text-muted-foreground font-medium mb-1.5 block">
                Comprovativo de transferência <span className="text-destructive">*</span>
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={handlePdfSelect}
              />
              {!pdfBase64 ? (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border bg-secondary/40 hover:bg-secondary/70 hover:border-primary/50 transition-all py-6 text-muted-foreground"
                >
                  <Upload className="w-6 h-6" />
                  <span className="text-sm font-medium">Clica para anexar o PDF</span>
                  <span className="text-xs">Máximo 5 MB</span>
                </button>
              ) : (
                <div className="flex items-center gap-3 rounded-xl border border-green-500/30 bg-green-500/8 px-4 py-3">
                  <FileText className="w-5 h-5 text-green-700 dark:text-green-400 shrink-0" />
                  <span className="flex-1 text-sm font-medium truncate text-green-800 dark:text-green-300">{pdfName}</span>
                  <button
                    type="button"
                    onClick={() => { setPdfBase64(null); setPdfName(''); if (fileInputRef.current) fileInputRef.current.value = ''; }}
                    className="p-1 rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            {error && (
              <div className="flex items-center gap-2 text-destructive text-xs mb-3 bg-destructive/10 p-2.5 rounded-lg">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}

            <div className="flex gap-2 mt-5">
              <Button variant="outline" className="flex-1 rounded-xl" onClick={() => setStep('transfer')}>
                Voltar
              </Button>
              <Button
                className="flex-1 h-12 font-bold bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl"
                disabled={loading}
                onClick={handleConfirmManual}
              >
                {loading ? 'A enviar...' : 'Submeter pedido'}
              </Button>
            </div>
          </div>
        )}

        {/* ── Step: Manual Success ── */}
        {step === 'success' && (
          <div className="p-8 flex flex-col items-center text-center">
            <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center mb-5">
              <CheckCircle2 className="w-10 h-10 text-primary" />
            </div>
            <h2 className="text-2xl font-bold mb-2">Pedido enviado!</h2>
            <p className="text-muted-foreground mb-4">
              O teu pedido de carregamento de{' '}
              <span className="font-bold text-foreground">{selectedAmount.toLocaleString('pt-PT', GRUPO_KZ)} Kz</span>{' '}
              foi registado.
            </p>
            <div className="w-full bg-secondary/60 border border-border rounded-xl p-3 mb-6 text-left">
              <p className="text-xs text-muted-foreground leading-relaxed">
                <span className="font-semibold text-foreground">O que acontece a seguir:</span><br />
                A nossa equipa vai verificar a transferência bancária e aprovar o carregamento manualmente. O saldo aparece na tua carteira assim que for confirmado, normalmente em alguns minutos a horas úteis.
              </p>
            </div>
            <Button
              className="w-full h-12 font-bold rounded-xl"
              onClick={handleClose}
            >
              Fechar
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Aviso (e só aviso) quando as recargas estão em manutenção: o gateway está fora do ar e o servidor recusa novas recargas. */
export const MSG_RECARGAS_EM_MANUTENCAO = 'O carregamento de saldo está em manutenção. Voltamos em breve. O teu saldo atual continua a funcionar.';

/**
 * Único ponto por onde TODOS os botões de carregar saldo abrem o pagamento (carteira, menu, «saldo insuficiente» das gorjetas e das mensagens prioritárias).
 * Com `recargasAtivas === false` (vem em GET /auth/me; ligado por omissão) o fluxo de pagamento nem chega a abrir: mostra-se o aviso e fecha-se, sem qualquer pedido de pagamento.
 */
export function TopUpModal(props: TopUpModalProps) {
  const { user } = useAuth();
  const emManutencao = user?.recargasAtivas === false;
  const { open, onClose } = props;
  useEffect(() => {
    if (open && emManutencao) { toast.info(MSG_RECARGAS_EM_MANUTENCAO, { id: 'recargas-em-manutencao', duration: 6000 }); onClose(); }
  }, [open, emManutencao]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (emManutencao) return null;
  return <TopUpModalInterno {...props} />;
}
