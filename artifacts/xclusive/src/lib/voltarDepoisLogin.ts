import { lerSessao, escreverSessao, removerSessao } from '@/lib/armazenamento';

/** Visitante sem sessão em /colecoes…: guarda o destino (só caminhos de /colecoes) para voltar a ele depois de entrar. */
const CHAVE = 'xclusive:depois-do-login';
const valido = (c: string): boolean => /^\/colecoes(\/(assinaturas|comprado))?$/.test(c);

export function guardarDestinoDepoisDoLogin(caminho: string): void {
  if (valido(caminho)) escreverSessao(CHAVE, caminho);
}
export function consumirDestinoDepoisDoLogin(): string {
  const c = lerSessao(CHAVE);
  removerSessao(CHAVE);
  return c && valido(c) ? c : '/home';
}
