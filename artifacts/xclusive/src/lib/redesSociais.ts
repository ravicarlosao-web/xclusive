import type { IconType } from 'react-icons';
import { FaInstagram, FaTiktok, FaYoutube, FaSnapchat, FaXTwitter } from 'react-icons/fa6';

/**
 * Redes sociais da criadora (só apresentação: nome, exemplo e ícone). Quem decide o que é válido é o SERVIDOR (artifacts/api-server/src/lib/redesSociais.ts);
 * para acrescentar uma rede, acrescenta-se uma entrada aqui e outra lá. Ícones por import nomeado (só entram no pacote estes cinco).
 */
export type RedeId = 'instagram' | 'tiktok' | 'youtube' | 'snapchat' | 'x';

export const REDES_SOCIAIS: ReadonlyArray<{ id: RedeId; nome: string; Icone: IconType }> = [
  { id: 'instagram', nome: 'Instagram', Icone: FaInstagram },
  { id: 'tiktok', nome: 'TikTok', Icone: FaTiktok },
  { id: 'youtube', nome: 'YouTube', Icone: FaYoutube },
  { id: 'snapchat', nome: 'Snapchat', Icone: FaSnapchat },
  { id: 'x', nome: 'X', Icone: FaXTwitter },
];

export const PLACEHOLDER_REDE = 'Cola o link ou escreve @utilizador';
export const REDE_ENTRADA_MAX = 200;

/** Só ajuda no ecrã (o servidor valida a sério): https e sem espaços. */
export function urlSegura(url: string): boolean {
  return /^https:\/\/[A-Za-z0-9.-]+\/[\x21-\x7e]*$/.test(url);
}
