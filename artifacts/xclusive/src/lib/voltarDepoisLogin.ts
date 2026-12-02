/** Visitante sem sessão em /colecoes…: guarda o destino (só caminhos de /colecoes) para voltar a ele depois de entrar. */
const CHAVE = 'xclusive:depois-do-login';
const valido = (c: string): boolean => /^\/colecoes(\/(assinaturas|comprado))?$/.test(c);

export function guardarDestinoDepoisDoLogin(caminho: string): void {
  try { if (valido(caminho)) sessionStorage.setItem(CHAVE, caminho); } catch { /* sem armazenamento: vai para /home */ }
}
export function consumirDestinoDepoisDoLogin(): string {
  try { const c = sessionStorage.getItem(CHAVE); sessionStorage.removeItem(CHAVE); return c && valido(c) ? c : '/home'; } catch { return '/home'; }
}
