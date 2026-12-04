import { useEffect, useRef } from 'react';

/**
 * Voltar por CAMADAS (botão voltar do Android, gesto de voltar do iPhone, voltar do navegador).
 * Cada coisa aberta por cima da conversa (diálogos, visualizador de imagens, menus) é uma camada: ao abrir empurra uma entrada de histórico `{ xcCamada: id }`
 * com o MESMO endereço; voltar fecha a camada de cima em vez de sair da página. Fechar pela interface (X, Esc, tocar fora, um botão) desfaz a entrada.
 * As operações no histórico são feitas em fila (`history.back()` é assíncrono: abrir outra camada antes de ele acabar fecharia a nova).
 * Além das camadas, `usarCamadaVoltar` serve a conversa aberta diretamente por endereço (sem lista por baixo): voltar leva à lista.
 */
interface Camada { id: number; fechar: () => void }
const pilha: Camada[] = [];
let seq = 0, ouvinte = false, ignorar = 0, fila: Promise<void> = Promise.resolve();

const estadoId = (): number | undefined => (history.state as { xcCamada?: number } | null)?.xcCamada;

function aoVoltar() {
  if (ignorar > 0) return;   // um `history.back()` nosso: a fila trata dele
  const topo = pilha[pilha.length - 1];
  if (!topo) return;
  const id = estadoId();
  if (id !== undefined && id >= topo.id) return;   // continua numa entrada desta camada (ou mais funda): nada fechou
  pilha.pop();
  topo.fechar();
}
function instalar() { if (ouvinte || typeof window === 'undefined') return; ouvinte = true; window.addEventListener('popstate', aoVoltar); }
const emFila = (op: () => Promise<void> | void) => { fila = fila.then(op, op); return fila; };

export interface CamadaAberta {
  /** Fecha pela interface: desfaz a entrada de histórico. */
  fechar: () => void;
  /**
   * Para navegar a partir da camada (ex.: escolher uma conversa no diálogo «Nova mensagem»): se a entrada desta camada é a atual, retira-a da pilha sem `history.back()`
   * e devolve true — quem chama navega SUBSTITUINDO a entrada (`{ replace: true }`), por isso não fica nenhuma entrada presa. Senão devolve false (navega-se normalmente).
   */
  consumir: () => boolean;
}

/**
 * Executa `fn` depois de as camadas que acabaram de fechar terem desfeito o seu histórico. Serve para «menu → diálogo»: o menu fecha (volta atrás uma entrada) e SÓ DEPOIS
 * o diálogo abre (empurra uma entrada); sem isto o diálogo empurrava a sua entrada primeiro e a do menu ficava presa por baixo.
 */
export function depoisDasCamadas(fn: () => void): void { window.setTimeout(() => { void emFila(() => { fn(); }); }, 0); }

/** Abre uma camada: devolve como a fechar pela interface (e remover a entrada de histórico). */
export function abrirCamada(fechar: () => void): CamadaAberta {
  instalar();
  const id = ++seq;
  const camada: Camada = { id, fechar };
  pilha.push(camada);
  void emFila(() => { history.pushState({ xcCamada: id }, ''); });
  return {
    fechar: () => {
      const i = pilha.indexOf(camada);
      if (i < 0) return;   // já fechou pelo botão voltar
      pilha.splice(i, 1);
      void emFila(() => new Promise<void>((ok) => {
        if (estadoId() !== id) { ok(); return; }   // já não estamos nesta entrada (houve navegação): nada a desfazer
        ignorar++;
        let feito = false;
        const fim = () => { if (feito) return; feito = true; window.removeEventListener('popstate', fim); ignorar = Math.max(0, ignorar - 1); ok(); };
        window.addEventListener('popstate', fim);
        history.back();
        window.setTimeout(fim, 500);
      }));
    },
    consumir: () => {
      const i = pilha.indexOf(camada);
      if (i < 0 || estadoId() !== id) return false;
      pilha.splice(i, 1);
      return true;
    },
  };
}

/** Enquanto `aberto`, voltar chama `aoFechar` (e fechar pela interface limpa a entrada de histórico). */
export function usarCamadaVoltar(aberto: boolean, aoFechar: () => void): { consumir: () => boolean } {
  const f = useRef(aoFechar); f.current = aoFechar;
  const atual = useRef<CamadaAberta | null>(null);
  useEffect(() => {
    if (!aberto) return;
    const c = abrirCamada(() => f.current());
    atual.current = c;
    return () => { c.fechar(); if (atual.current === c) atual.current = null; };
  }, [aberto]);
  return { consumir: () => atual.current?.consumir() ?? false };
}

/** Conversa em ecrã inteiro (telemóvel, incluindo horizontal): a mesma regra para o layout e para o botão de voltar. */
export const CONSULTA_COMPACTO = '(max-width: 767px), (max-height: 520px)';

// ── Conversa → lista ────────────────────────────────────────────────────────────────────────────────────────────────
// No telemóvel voltar na conversa leva à lista. Se a conversa foi aberta pela lista já lá está por baixo. Se foi aberta diretamente (endereço, notificação,
// recarregar) a entrada atual passa a ser a lista e a conversa é empurrada por cima (as duas escritas seguidas, sem a interface ver a lista).
// A entrada da conversa leva a marca `xcConv` no seu estado: ao voltar a ela (p. ex. de um perfil) nada se repete, por isso nunca há entradas duplicadas.
let veioDaLista = false;
/** A lista (ou «Nova mensagem») chama isto antes de navegar para uma conversa: já há uma entrada da lista por baixo. */
export function marcarVeioDaLista(): void { veioDaLista = true; }

export function prepararEntradaConversa(caminhoConversa: string): void {
  const daLista = veioDaLista; veioDaLista = false;
  const st = history.state as { xcConv?: boolean } | null;
  if (st?.xcConv) return;   // já preparada (voltámos a ela, ou recarregámos)
  if (daLista) { history.replaceState({ ...(st ?? {}), xcConv: true }, ''); return; }
  history.replaceState({ xcLista: true }, '', '/mensagens');
  history.pushState({ xcConv: true }, '', caminhoConversa);
}
/** A conversa tem a lista imediatamente por baixo (voltar é seguro e não deixa entrada nova). */
export const listaPorBaixo = (): boolean => !!(history.state as { xcConv?: boolean } | null)?.xcConv;
