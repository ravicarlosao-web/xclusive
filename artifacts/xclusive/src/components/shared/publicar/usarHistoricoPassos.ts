import { useCallback, useEffect, useRef } from 'react';

/**
 * Histórico por passo: o botão voltar do Android e o voltar do navegador voltam ao PASSO ANTERIOR do assistente em vez de saírem do ecrã.
 * Cada nível do assistente (1 = ficheiros, 2 = detalhes ou texto ou enquete, 3 = acesso) tem uma entrada de histórico `{ xcPublicar: nível }` com o mesmo endereço
 * (nada muda na barra de endereço). Ao abrir empurra o nível 1; ao avançar empurra o nível seguinte; voltar (seta ou botão do telemóvel) é `history.back()`.
 * No nível 1, voltar sai da primeira entrada: se `aoSairDoPrimeiro` devolver 'ficar' (há conteúdo: «Descartar publicação?») a entrada é reposta, senão o assistente fecha.
 * Fechar pela interface desfaz as entradas empurradas (`history.go(-n)`), sem disparar o tratamento de voltar.
 */
export function usarHistoricoPassos<P extends string>(o: {
  aberto: boolean;
  passoParaNivel: (p: P) => number;
  aoMudarPasso: (p: P) => void;
  aoSairDoPrimeiro: () => 'ficar' | 'sair';
  /** Envio a decorrer: voltar não faz nada (repõe a entrada). */
  bloqueado: boolean;
}) {
  const o_ = useRef(o); o_.current = o;
  const pilha = useRef<(P | undefined)[]>([]);   // pilha[nível] = passo desse nível
  const nivel = useRef(0);                       // entradas nossas empilhadas
  const ignorar = useRef(false);

  useEffect(() => {
    if (!o.aberto) return;
    pilha.current = []; nivel.current = 1; ignorar.current = false;
    history.pushState({ xcPublicar: 1 }, '');
    const aoVoltar = () => {
      if (ignorar.current) { ignorar.current = false; return; }
      const n = (history.state as { xcPublicar?: number } | null)?.xcPublicar ?? 0;
      const atual = nivel.current;
      if (n === 0) {   // saiu da primeira entrada (voltar no passo 1)
        nivel.current = 0;
        if (o_.current.bloqueado || o_.current.aoSairDoPrimeiro() === 'ficar') { history.pushState({ xcPublicar: 1 }, ''); nivel.current = 1; }
        return;
      }
      if (o_.current.bloqueado) { history.pushState({ xcPublicar: atual }, ''); return; }   // a enviar: não volta
      nivel.current = n;
      const passo = pilha.current[n];
      if (passo !== undefined) o_.current.aoMudarPasso(passo);
      else if (n === 1) o_.current.aoMudarPasso('ficheiros' as P);
    };
    window.addEventListener('popstate', aoVoltar);
    return () => window.removeEventListener('popstate', aoVoltar);
  }, [o.aberto]);

  /** Vai para um passo mais fundo (nível maior) e regista-o no histórico. */
  const avancar = useCallback((p: P) => {
    const n = o_.current.passoParaNivel(p);
    pilha.current[n] = p;
    if (n > nivel.current) { history.pushState({ xcPublicar: n }, ''); nivel.current = n; }
  }, []);
  /** Seta de voltar: um nível atrás (o tratamento do passo faz-se em `aoMudarPasso`). */
  const recuar = useCallback(() => { if (nivel.current > 1) history.back(); }, []);
  /** Fecho pela interface: desfaz as entradas empurradas. */
  const limpar = useCallback(() => {
    const n = nivel.current; nivel.current = 0;
    if (n > 0) { ignorar.current = true; history.go(-n); }
  }, []);
  /** Volta ao passo 1 de uma vez (ex.: o único ficheiro foi recusado pelo servidor). */
  const voltarAoInicio = useCallback(() => { if (nivel.current > 1) history.go(1 - nivel.current); }, []);
  return { avancar, recuar, limpar, voltarAoInicio, nivelAtual: () => nivel.current };
}
