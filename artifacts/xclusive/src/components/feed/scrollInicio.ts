import type { FiltroFeed } from './FeedTabs';
import { scrollerAtivo } from '@/lib/scrollCentro';

/**
 * O Início lembra onde ia (separador e scroll) para o BOTÃO VOLTAR devolver a pessoa ao mesmo sítio depois de abrir um perfil
 * (a lista já carregada está em memória, ver useFeedInfinito). Só vale quando se volta pelo histórico (popstate); ao carregar em «Início»
 * da barra ou abrir a app, começa no topo como sempre. Só em memória (nada guardado no armazenamento do browser).
 */
interface Estado { filtro: FiltroFeed; y: number }
let guardado: Estado | null = null;
let ultimoPopstate = 0;
if (typeof window !== 'undefined') window.addEventListener('popstate', () => { ultimoPopstate = Date.now(); });

const posicaoAtual = (): number => { const el = scrollerAtivo(); return el && el.scrollHeight > el.clientHeight + 1 ? el.scrollTop : window.scrollY; };
const irPara = (y: number) => { const el = scrollerAtivo(); if (el && el.scrollHeight > el.clientHeight + 1) el.scrollTo({ top: y }); else window.scrollTo({ top: y }); };

/** Chamar num efeito do Início: acompanha o scroll (só enquanto o caminho é /home) e devolve a função que o desliga. */
export function acompanharScroll(filtro: () => FiltroFeed): () => void {
  let agendado = false;
  const aoRolar = () => {
    if (agendado) return; agendado = true;
    requestAnimationFrame(() => { agendado = false; if (window.location.pathname === '/home') guardado = { filtro: filtro(), y: Math.round(posicaoAtual()) }; });
  };
  document.addEventListener('scroll', aoRolar, { capture: true, passive: true });
  return () => document.removeEventListener('scroll', aoRolar, { capture: true });
}

/** Estado a repor se a pessoa chegou aqui pelo botão voltar (popstate há instantes), senão null. */
export function estadoAoVoltar(): Estado | null {
  return guardado && Date.now() - ultimoPopstate < 1500 ? guardado : null;
}

/** Repõe o scroll (tenta já e outra vez quando os espaços das publicações já têm a altura medida). */
export function reporScroll(y: number): void {
  irPara(y);
  for (const ms of [120, 400]) window.setTimeout(() => { if (Math.abs(posicaoAtual() - y) > 40) irPara(y); }, ms);
}
