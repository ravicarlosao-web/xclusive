import { getFreshAuthToken, executeTokenRefresh } from '@workspace/api-client-react';

/**
 * Envio dos ficheiros (XMLHttpRequest, com progresso real), pensado para rede má em telemóvel:
 *  • TEMPO POR INATIVIDADE (não por duração total): falha só se passarem `inatividadeMs` (120 s) sem um único byte enviado; um vídeo grande em rede lenta não falha.
 *    Só conta tempo com a PÁGINA VISÍVEL e com ligação: o telemóvel em segundo plano ou com o ecrã bloqueado não faz disparar o erro. O relógio re-arma ao voltar a ficar
 *    visível, ao voltar a ligação (online) e no `pageshow`; quando dispara, confirma que passou mesmo o tempo de página visível desde o último sinal, senão re-arma.
 *    Depois de todos os bytes seguirem, o servidor pode demorar a recodificar o vídeo: aí o limite é `processamentoMs`.
 *  • Cancelável (`signal`): aborta o pedido; o servidor apaga o que já tinha guardado.
 *  • Sem ligação: recusa antes de enviar e aborta se a ligação cair a meio.
 *  • 401: renova a sessão e repete UMA vez; se a renovação falhar → `ErroEnvio` do tipo «sessao» (quem chama guarda o rascunho).
 */
export type TipoErroEnvio = 'cancelado' | 'tempo' | 'offline' | 'sessao' | 'rede' | 'servidor';
export class ErroEnvio extends Error {
  /** Em envios um a um: posição (0, 1, …) e nome do ficheiro que falhou de vez. */
  indice?: number;
  nome?: string;
  constructor(readonly tipo: TipoErroEnvio, mensagem: string, readonly status?: number, readonly data?: { error?: unknown; codigo?: unknown; ficheiro?: unknown } | null) { super(mensagem); this.name = 'ErroEnvio'; }
}
export const INATIVIDADE_MS = 120_000;
export const PROCESSAMENTO_MS = 10 * 60_000;

export interface OpcoesEnvio {
  signal?: AbortSignal; inatividadeMs?: number; processamentoMs?: number;
  /** Chamado quando o último byte seguiu (o servidor passa a processar). */
  aoEnviarTudo?: () => void;
}
export type RespostaEnvio = { files: { url: string; tipo: string }[] };

export async function enviarFicheiros(url: string, formData: FormData, onProgress: (carregado: number, total: number) => void, o: OpcoesEnvio = {}, repeticao = false): Promise<RespostaEnvio> {
  if (o.signal?.aborted) throw new ErroEnvio('cancelado', 'Envio cancelado.');
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ErroEnvio('offline', 'Sem ligação à internet.');
  const token = await getFreshAuthToken(true);
  if (o.signal?.aborted) throw new ErroEnvio('cancelado', 'Envio cancelado.');
  const inatividade = o.inatividadeMs ?? INATIVIDADE_MS, processamento = o.processamentoMs ?? PROCESSAMENTO_MS;

  return new Promise<RespostaEnvio>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    let fim = false, relogio: ReturnType<typeof setTimeout> | undefined;
    const terminar = (f: () => void) => { if (fim) return; fim = true; clearTimeout(relogio); o.signal?.removeEventListener('abort', aoCancelar); window.removeEventListener('offline', aoFicarOffline); window.removeEventListener('online', retomar); window.removeEventListener('pageshow', retomar); document.removeEventListener('visibilitychange', aoMudarVisibilidade); f(); };
    const falhar = (e: ErroEnvio) => terminar(() => { try { xhr.abort(); } catch { /* já terminou */ } reject(e); });
    const armar = (ms: number, e: () => ErroEnvio) => { clearTimeout(relogio); relogio = setTimeout(() => falhar(e()), ms); };
    // Relógio de inatividade: só falha com a página VISÍVEL e se, desde o último sinal (progresso, voltar a ficar visível, ligação de volta, pageshow), passou mesmo o tempo todo.
    let ultimoSinal = Date.now(), fase: 'envio' | 'processamento' = 'envio';
    const visivel = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const armarInatividade = (ms = inatividade) => {
      clearTimeout(relogio);
      relogio = setTimeout(() => {
        if (fase !== 'envio' || fim) return;
        if (!visivel()) { armarInatividade(inatividade); return; }                       // página escondida: não conta, re-arma
        const falta = inatividade - (Date.now() - ultimoSinal);
        if (falta > 250) { armarInatividade(falta); return; }                            // ainda não passou o tempo desde o último sinal: re-arma pelo que falta
        falhar(semProgresso());
      }, ms);
    };
    const retomar = () => { if (fase !== 'envio' || fim) return; ultimoSinal = Date.now(); armarInatividade(); };   // voltou a ficar visível / ligação de volta / pageshow
    const aoMudarVisibilidade = () => { if (visivel()) retomar(); };
    const aoCancelar = () => falhar(new ErroEnvio('cancelado', 'Envio cancelado.'));
    const aoFicarOffline = () => falhar(new ErroEnvio('offline', 'Sem ligação à internet.'));
    const semProgresso = () => new ErroEnvio('tempo', 'O envio ficou parado.');
    const servidorDemorou = () => new ErroEnvio('tempo', 'O servidor demorou demasiado a processar os ficheiros.');
    o.signal?.addEventListener('abort', aoCancelar);
    window.addEventListener('offline', aoFicarOffline);
    window.addEventListener('online', retomar); window.addEventListener('pageshow', retomar); document.addEventListener('visibilitychange', aoMudarVisibilidade);
    armarInatividade();

    xhr.upload.onprogress = (e) => { ultimoSinal = Date.now(); armarInatividade(); if (e.lengthComputable) onProgress(e.loaded, e.total); };
    xhr.upload.onload = () => { fase = 'processamento'; armar(processamento, servidorDemorou); o.aoEnviarTudo?.(); };   // tudo enviado: agora é o servidor a trabalhar

    xhr.onload = async () => {
      if (fim) return;
      const json = (() => { try { return JSON.parse(xhr.responseText); } catch { return null; } })();
      if (xhr.status >= 200 && xhr.status < 300) {
        if (json && Array.isArray(json.files)) terminar(() => resolve(json)); else falhar(new ErroEnvio('servidor', 'Resposta inválida do servidor.', xhr.status));
      } else if (xhr.status === 401 && !repeticao) {
        clearTimeout(relogio);
        let novo: string | null = null;
        try { novo = await executeTokenRefresh(); } catch { /* sem sessão */ }
        if (fim) return;
        if (novo) {
          terminar(() => enviarFicheiros(url, formData, onProgress, o, true).then(resolve, reject));
        } else falhar(new ErroEnvio('sessao', 'A tua sessão expirou.', 401, json));
      } else if (xhr.status === 401) {
        falhar(new ErroEnvio('sessao', 'A tua sessão expirou.', 401, json));
      } else {
        falhar(new ErroEnvio('servidor', typeof json?.error === 'string' ? json.error : 'Não foi possível enviar os ficheiros.', xhr.status, json));
      }
    };
    xhr.onerror = () => falhar(typeof navigator !== 'undefined' && navigator.onLine === false ? new ErroEnvio('offline', 'Sem ligação à internet.') : new ErroEnvio('rede', 'Erro de ligação de rede durante o envio.'));
    xhr.ontimeout = () => falhar(semProgresso());
    xhr.send(formData);
  });
}

// ── Envio UM A UM (rede má: um corte já não obriga a recomeçar tudo) ─────────────────────────────────────────────
export type FicheiroEnviado = { url: string; tipo: string };
/** Esperas (ms) antes da 1.ª e da 2.ª repetição: crescentes. */
export const ESPERAS_REPETICAO_MS = [1500, 4000];

/** Vale a pena repetir? Só rede cortada e 502/503/504 (NUNCA 4xx, nem 500, nem sessão, offline, cancelado ou «envio parado» por inatividade: esse já esperou 2 minutos). */
export function erroRepetivel(e: unknown): boolean {
  if (!(e instanceof ErroEnvio)) return false;
  if (e.tipo === 'rede') return true;
  return e.tipo === 'servidor' && (e.status === 502 || e.status === 503 || e.status === 504);
}

export interface OpcoesSequencia extends OpcoesEnvio {
  url: string;
  ficheiros: File[];
  /** Resultado já conhecido de cada posição (ficheiros enviados numa tentativa anterior): não se reenviam. */
  jaEnviados?: (FicheiroEnviado | undefined)[];
  /** Progresso agregado: bytes dos ficheiros (já enviados + o que vai a caminho) e total de todos. */
  onProgress: (carregado: number, total: number) => void;
  /** Um ficheiro chegou ao servidor: quem chama guarda-o (para o «Tentar de novo» não o repetir). */
  aoEnviarFicheiro?: (indice: number, resposta: FicheiroEnviado) => void;
  /** Vai repetir o ficheiro `indice` (tentativa 1 ou 2) por erro de rede/5xx. */
  aoRepetir?: (indice: number, tentativa: number, erro: ErroEnvio) => void;
  esperasMs?: number[];
  /** O último byte do ÚLTIMO ficheiro seguiu: o servidor está a processar. */
  aoEnviarTudo?: () => void;
}

const esperar = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const id = setTimeout(() => { signal?.removeEventListener('abort', ab); resolve(); }, ms);
  const ab = () => { clearTimeout(id); reject(new ErroEnvio('cancelado', 'Envio cancelado.')); };
  if (signal?.aborted) { ab(); return; }
  signal?.addEventListener('abort', ab, { once: true });
});

/**
 * Envia os ficheiros UM de cada vez (pela ordem), com repetição automática (até 2 vezes, espera crescente) por ficheiro quando o erro é de rede ou 502/503/504.
 * Devolve o resultado de cada posição, por ordem. Se um ficheiro falha de vez, lança o `ErroEnvio` com `indice` e `nome` (os anteriores ficam guardados por `aoEnviarFicheiro`).
 */
export async function enviarEmSequencia(op: OpcoesSequencia): Promise<FicheiroEnviado[]> {
  const { ficheiros, url, onProgress } = op;
  const total = ficheiros.reduce((a, f) => a + f.size, 0);
  const esperas = op.esperasMs ?? ESPERAS_REPETICAO_MS;
  const resultado: FicheiroEnviado[] = [];
  let enviados = 0;   // bytes dos ficheiros já completos
  const ultimaPendente = ficheiros.map((_, i) => !op.jaEnviados?.[i]).lastIndexOf(true);
  for (let i = 0; i < ficheiros.length; i++) {
    const conhecido = op.jaEnviados?.[i];
    if (conhecido) { resultado.push(conhecido); enviados += ficheiros[i].size; onProgress(enviados, total); continue; }
    const f = ficheiros[i];
    let tentativa = 0;
    for (;;) {
      try {
        const fd = new FormData(); fd.append('files', f);
        const r = await enviarFicheiros(url, fd, (carregado, tot) => onProgress(enviados + Math.round(f.size * (tot > 0 ? Math.min(1, carregado / tot) : 0)), total),
          { signal: op.signal, inatividadeMs: op.inatividadeMs, processamentoMs: op.processamentoMs, aoEnviarTudo: i === ultimaPendente ? op.aoEnviarTudo : undefined });
        const um = r.files[0];
        if (!um) throw new ErroEnvio('servidor', 'Resposta inválida do servidor.', 200);
        const item = { url: um.url, tipo: um.tipo };
        resultado.push(item); enviados += f.size; onProgress(enviados, total);
        op.aoEnviarFicheiro?.(i, item);
        break;
      } catch (e) {
        if (erroRepetivel(e) && tentativa < esperas.length && !op.signal?.aborted) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) { const off = new ErroEnvio('offline', 'Sem ligação à internet.'); off.indice = i; off.nome = f.name; throw off; }
          op.aoRepetir?.(i, tentativa + 1, e as ErroEnvio);
          await esperar(esperas[tentativa], op.signal);
          tentativa++;
          continue;
        }
        if (e instanceof ErroEnvio) { e.indice = i; e.nome = f.name; }
        throw e;
      }
    }
  }
  return resultado;
}
