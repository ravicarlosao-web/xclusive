/**
 * O checkout hospedado da kursiPay abre dentro de um cartão (iframe) da própria xclusive. No fim, o botão «Voltar à loja» do checkout carrega o NOSSO site dentro desse iframe:
 * aí mostramos só um estado mínimo (sem barra lateral nem navegação) e avisamos o pai por postMessage (mesma origem). O pai usa o aviso apenas para consultar o estado mais cedo:
 * NUNCA credita nada (o saldo só é creditado pelo webhook confirmado no servidor).
 */
export const MENSAGEM_RETORNO = 'xclusive:pagamento-retorno';

/** Esta página está dentro de um iframe da PRÓPRIA xclusive (o pai é da mesma origem)? Um iframe de outra origem (ou fora de iframe) devolve false: nada muda. */
export function dentroDeIframeNosso(): boolean {
  try {
    if (window.self === window.top) return false;
    return window.parent.location.origin === window.location.origin;   // lança erro se o pai for de outra origem
  } catch {
    return false;
  }
}

/** Origens da kursiPay das quais se aceita uma mensagem (só para acelerar a consulta de estado). */
export const ORIGENS_KURSIPAY = ['https://kursipay.com', 'https://www.kursipay.com', 'https://pay.kursipay.com'];
