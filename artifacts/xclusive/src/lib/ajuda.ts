import { EMAIL_CONTACTO } from '@/lib/contactos';

/** Central de Ajuda: rota pública e temas (os `id` são as âncoras: /ajuda#kyc). */
export const ROTA_AJUDA = '/ajuda';
export const TEMAS_AJUDA = [
  { id: 'conta', titulo: 'Conta e acesso' },
  { id: 'kyc', titulo: 'Verificação de identidade' },
  { id: 'pagamentos', titulo: 'Pagamentos e carteira' },
  { id: 'subscricoes', titulo: 'Subscrições e conteúdo exclusivo' },
  { id: 'publicar', titulo: 'Publicar' },
  { id: 'conversas', titulo: 'Mensagens' },
  { id: 'privacidade', titulo: 'Privacidade e segurança' },
  { id: 'denunciar', titulo: 'Denunciar conteúdo ou pessoa' },
] as const;
export type TemaAjuda = typeof TEMAS_AJUDA[number]['id'];

export const hrefAjuda = (tema?: TemaAjuda): string => (tema ? `${ROTA_AJUDA}#${tema}` : ROTA_AJUDA);

/** «mailto:» com o assunto sugerido pelo tema e SEM corpo (nunca se põem dados pessoais). */
export function mailtoAjuda(tema?: TemaAjuda): string {
  const t = TEMAS_AJUDA.find((x) => x.id === tema)?.titulo;
  return `mailto:${EMAIL_CONTACTO}?subject=${encodeURIComponent(t ? `Ajuda Xclusive: ${t}` : 'Ajuda Xclusive')}`;
}
