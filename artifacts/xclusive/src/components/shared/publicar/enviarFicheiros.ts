import { getFreshAuthToken, executeTokenRefresh } from '@workspace/api-client-react';

/**
 * Envio dos ficheiros (XMLHttpRequest, com progresso real), pensado para rede má em telemóvel:
 *  • TEMPO POR INATIVIDADE (não por duração total): falha só se passarem `inatividadeMs` sem um único byte enviado; um vídeo grande em rede lenta não falha.
 *    Depois de todos os bytes seguirem, o servidor pode demorar a recodificar o vídeo: aí o limite é `processamentoMs`.
 *  • Cancelável (`signal`): aborta o pedido; o servidor apaga o que já tinha guardado.
 *  • Sem ligação: recusa antes de enviar e aborta se a ligação cair a meio.
 *  • 401: renova a sessão e repete UMA vez; se a renovação falhar → `ErroEnvio` do tipo «sessao» (quem chama guarda o rascunho).
 */
export type TipoErroEnvio = 'cancelado' | 'tempo' | 'offline' | 'sessao' | 'rede' | 'servidor';
export class ErroEnvio extends Error {
  constructor(readonly tipo: TipoErroEnvio, mensagem: string, readonly status?: number, readonly data?: { error?: unknown; codigo?: unknown; ficheiro?: unknown } | null) { super(mensagem); this.name = 'ErroEnvio'; }
}
export const INATIVIDADE_MS = 60_000;
export const PROCESSAMENTO_MS = 10 * 60_000;

export interface OpcoesEnvio { signal?: AbortSignal; inatividadeMs?: number; processamentoMs?: number }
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
    const terminar = (f: () => void) => { if (fim) return; fim = true; clearTimeout(relogio); o.signal?.removeEventListener('abort', aoCancelar); window.removeEventListener('offline', aoFicarOffline); f(); };
    const falhar = (e: ErroEnvio) => terminar(() => { try { xhr.abort(); } catch { /* já terminou */ } reject(e); });
    const armar = (ms: number, e: () => ErroEnvio) => { clearTimeout(relogio); relogio = setTimeout(() => falhar(e()), ms); };
    const aoCancelar = () => falhar(new ErroEnvio('cancelado', 'Envio cancelado.'));
    const aoFicarOffline = () => falhar(new ErroEnvio('offline', 'Sem ligação à internet.'));
    const semProgresso = () => new ErroEnvio('tempo', 'O envio ficou parado.');
    const servidorDemorou = () => new ErroEnvio('tempo', 'O servidor demorou demasiado a processar os ficheiros.');
    o.signal?.addEventListener('abort', aoCancelar);
    window.addEventListener('offline', aoFicarOffline);
    armar(inatividade, semProgresso);

    xhr.upload.onprogress = (e) => { armar(inatividade, semProgresso); if (e.lengthComputable) onProgress(e.loaded, e.total); };
    xhr.upload.onload = () => armar(processamento, servidorDemorou);   // tudo enviado: agora é o servidor a trabalhar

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
