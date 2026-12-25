const API_BASE = '/api';

async function adminFetch(path: string, options?: RequestInit) {
  const token = localStorage.getItem('admin_token');
  const res = await fetch(API_BASE + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...options?.headers,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return await res.json();
}

/** Como adminFetch, mas o erro traz a mensagem do servidor ({ error }) em vez do JSON em bruto (409 legíveis). */
async function adminFetchMsg(path: string, options?: RequestInit) {
  const token = localStorage.getItem('admin_token');
  const res = await fetch(API_BASE + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...options?.headers,
    },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(json?.error || `HTTP ${res.status}`) as Error & { status?: number; codigo?: string };
    e.status = res.status;
    e.codigo = json?.codigo;
    throw e;
  }
  return json;
}

export const adminApi = {
  login: (email: string, password: string) =>
    adminFetchMsg('/admin/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),

  /** 2.º passo do login (A4a): o pré-token (uso único, 5 min) + um código TOTP OU um código de recuperação. Nada disto se guarda: só viaja no corpo do pedido. */
  loginTotp: (preAuth: string, entrada: { codigo: string } | { recuperacao: string }) =>
    adminFetchMsg('/admin/auth/login/totp', { method: 'POST', body: JSON.stringify({ preAuth, ...entrada }) }),

  /** Verificação em dois passos (endpoints do A4a). O segredo e os códigos de recuperação vêm UMA vez nas respostas: o chamador só os pode manter em memória do componente. */
  getTotpEstado: () => adminFetchMsg('/admin/totp/estado'),
  iniciarTotp: (password: string) => adminFetchMsg('/admin/totp/iniciar', { method: 'POST', body: JSON.stringify({ password }) }),
  confirmarTotp: (codigo: string) => adminFetchMsg('/admin/totp/confirmar', { method: 'POST', body: JSON.stringify({ codigo }) }),
  desativarTotp: (password: string, codigo: string) => adminFetchMsg('/admin/totp/desativar', { method: 'POST', body: JSON.stringify({ password, codigo }) }),
  regenerarCodigosTotp: (codigo: string) => adminFetchMsg('/admin/totp/codigos-recuperacao', { method: 'POST', body: JSON.stringify({ codigo }) }),
  /** Superadmin: repõe o TOTP de OUTRO admin (com o código TOTP do próprio superadmin). */
  reporTotpAdministrador: (id: number, codigo: string) => adminFetchMsg('/admin/administradores/' + id + '/totp/repor', { method: 'POST', body: JSON.stringify({ codigo }) }),

  /** Troca da própria palavra-passe. Nunca se guarda nada destes valores (só viajam no corpo do pedido). */
  changePassword: (atual: string, nova: string, confirmacao: string) =>
    adminFetchMsg('/admin/auth/password', { method: 'POST', body: JSON.stringify({ atual, nova, confirmacao }) }),

  /** Administradores (só superadmin; o servidor recusa os outros com 403). A palavra-passe gerada vem UMA vez na resposta de criar/redefinir e nunca se guarda. */
  getAdministradores: () => adminFetchMsg('/admin/administradores'),
  criarAdministrador: (data: { email: string; username: string; modo: 'escrever' | 'gerar'; password?: string }) =>
    adminFetchMsg('/admin/administradores', { method: 'POST', body: JSON.stringify(data) }),
  redefinirPasswordAdministrador: (id: number, data: { modo: 'escrever' | 'gerar'; password?: string }) =>
    adminFetchMsg('/admin/administradores/' + id + '/redefinir-password', { method: 'POST', body: JSON.stringify(data) }),

  getDashboardKpis: () => adminFetch('/admin/dashboard/kpis'),
  getDashboardCharts: () => adminFetch('/admin/dashboard/charts'),
  getActivityFeed: () => adminFetch('/admin/dashboard/activity-feed'),

  getUsers: (params?: Record<string, string>) =>
    adminFetch('/admin/users?' + new URLSearchParams(params)),
  getUser: (id: number) => adminFetch('/admin/users/' + id),
  updateUser: (id: number, data: any) =>
    adminFetch('/admin/users/' + id, { method: 'PATCH', body: JSON.stringify(data) }),
  updateUserStatus: (id: number, estado: string) =>
    adminFetch('/admin/users/' + id + '/status', { method: 'PATCH', body: JSON.stringify({ estado }) }),
  updateUserRole: (id: number, role: string) =>
    adminFetch('/admin/users/' + id + '/role', { method: 'PATCH', body: JSON.stringify({ role }) }),
  deleteUser: (id: number) =>
    adminFetch('/admin/users/' + id, { method: 'DELETE' }),

  getCreators: (params?: Record<string, string>) =>
    adminFetch('/admin/creators?' + new URLSearchParams(params)),
  getKycQueue: () => adminFetch('/admin/creators/kyc-queue'),
  // adminFetchMsg: o aviso mostra só a mensagem do servidor (em português), não o JSON em bruto.
  updateKyc: (id: number, data: any) =>
    adminFetchMsg('/admin/creators/' + id + '/kyc', { method: 'PATCH', body: JSON.stringify(data) }),
  // Documentos KYC: pede ao backend o URL assinado (60 s); cada pedido fica no audit_log.
  // Só aceita caminhos do próprio backend (o token de admin nunca vai para outro destino).
  getKycDocumentUrl: (apiPath: string): Promise<{ url: string; expiraEm: string }> => {
    if (!/^\/api\/admin\/kyc\/\d+\/(documento|selfie|liveness)$/.test(apiPath)) {
      return Promise.reject(new Error('Caminho inválido'));
    }
    return adminFetch(apiPath.slice(API_BASE.length));
  },
  // Registos antigos: o proxy /api/admin/media exige o token de admin, por isso é pedido como blob.
  getAdminMediaBlob: async (apiPath: string): Promise<Blob> => {
    if (!apiPath.startsWith('/api/admin/media?')) throw new Error('Caminho inválido');
    const token = localStorage.getItem('admin_token');
    const res = await fetch(apiPath, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  },
  getCreatorPlans: (id: number) => adminFetch('/admin/creators/' + id + '/plans'),
  getAjustesSaldo: (id: number) => adminFetch('/admin/users/' + id + '/ajustes-saldo'),
  /** Ajuste de saldo de QUALQUER conta (só superadmin; o servidor recusa os outros com 403). `data`: { valor (± Kz), motivo (10 a 500), chave, saldoEsperado }. Erros legíveis (409 «saldo mudou»/«insuficiente»). */
  adjustBalance: (id: number, data: any) =>
    adminFetchMsg('/admin/users/' + id + '/balance-adjustment', { method: 'POST', body: JSON.stringify(data) }),

  getPosts: (params?: Record<string, string>) =>
    adminFetch('/admin/posts?' + new URLSearchParams(params)),
  deletePost: (id: number, motivo: string) =>
    adminFetch('/admin/posts/' + id, { method: 'DELETE', body: JSON.stringify({ motivo }) }),

  getReports: (params?: Record<string, string>) =>
    adminFetch('/admin/reports?' + new URLSearchParams(params)),
  updateReport: (id: number, data: any) =>
    adminFetch('/admin/reports/' + id, { method: 'PATCH', body: JSON.stringify(data) }),

  // Conteúdo +18 e infrações (rotas do PR A)
  marcarMais18: (tipo: string, id: number, data: { mais18: boolean; infracao?: boolean; motivo?: string }) =>
    adminFetchMsg(`/admin/content/${tipo}/${id}/mais18`, { method: 'POST', body: JSON.stringify(data) }),
  getInfracoesMais18: (userId: number) => adminFetchMsg(`/admin/users/${userId}/infracoes`),
  anularInfracaoMais18: (id: number, motivo: string) =>
    adminFetchMsg(`/admin/infracoes/${id}/anular`, { method: 'POST', body: JSON.stringify({ motivo }) }),

  getFinanceKpis: () => adminFetch('/admin/finance/kpis'),
  getTransactions: (params?: Record<string, string>) =>
    adminFetch('/admin/finance/transactions?' + new URLSearchParams(params)),
  exportTransactions: async () => {
    const token = localStorage.getItem('admin_token');
    const res = await fetch(API_BASE + '/admin/finance/transactions/export', {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  },

  // Casos de menor (interno). Os erros trazem a mensagem do servidor.
  getMenores: (params?: Record<string, string>) => adminFetchMsg('/admin/menores?' + new URLSearchParams(params)),
  getMenor: (id: number) => adminFetchMsg('/admin/menores/' + id),
  getMenorAcessos: (id: number) => adminFetchMsg('/admin/menores/' + id + '/acessos'),
  abrirMenor: (data: { userId: number; descricao: string; reportId?: number | null }) =>
    adminFetchMsg('/admin/menores', { method: 'POST', body: JSON.stringify(data) }),
  confirmarMenor: (id: number, motivo: string) =>
    adminFetchMsg('/admin/menores/' + id + '/confirmar', { method: 'POST', body: JSON.stringify({ motivo }) }),
  arquivarMenor: (id: number, motivo: string) =>
    adminFetchMsg('/admin/menores/' + id + '/arquivar', { method: 'POST', body: JSON.stringify({ motivo }) }),
  registarAutoridadeMenor: (id: number, data: { autoridade: string; comunicadaEm: string; referencia?: string }) =>
    adminFetchMsg('/admin/menores/' + id + '/autoridade', { method: 'PATCH', body: JSON.stringify(data) }),

  getWithdrawals: (params?: Record<string, string>) =>
    adminFetch('/admin/withdrawals?' + new URLSearchParams(params)),
  updateWithdrawal: (id: number, data: any) =>
    adminFetch('/admin/withdrawals/' + id, { method: 'PATCH', body: JSON.stringify(data) }),

  getTopups: (params?: Record<string, string>) =>
    adminFetch('/admin/topups?' + new URLSearchParams(params)),
  updateTopup: (id: number, data: { status: 'aprovado' | 'rejeitado'; notas?: string }) =>
    adminFetch('/admin/topups/' + id, { method: 'PATCH', body: JSON.stringify(data) }),

  sendBroadcast: (data: any) =>
    adminFetch('/admin/broadcast', { method: 'POST', body: JSON.stringify(data) }),
  getBroadcastHistory: () => adminFetch('/admin/broadcast/history'),

  getSettings: () => adminFetch('/admin/settings'),
  updateSettings: (data: any) =>
    adminFetch('/admin/settings', { method: 'PATCH', body: JSON.stringify(data) }),

  getContaOficial: () => adminFetch('/admin/conta-oficial'),
  updateContaOficial: (data: { ativo?: boolean; username?: string }) =>
    adminFetch('/admin/conta-oficial', { method: 'PUT', body: JSON.stringify(data) }),

  /** Ala «Pagamentos» (PR 4 de 5). Alterações só do superadmin (o servidor recusa os outros com 403); nunca devolve chaves nem segredos. */
  getPagamentos: () => adminFetchMsg('/admin/pagamentos'),
  testarLigacaoPagamentos: (fornecedor: string) => adminFetchMsg('/admin/pagamentos/' + fornecedor + '/testar', { method: 'POST', body: '{}' }),
  alterarRecargasPagamentos: (ativo: boolean) =>
    adminFetchMsg('/admin/pagamentos/recargas', { method: 'PUT', body: JSON.stringify({ ativo }) }),
  trocarFornecedorAtivo: (data: { fornecedor: string; confirmo: boolean; confirmoAbrirATodos?: boolean }) =>
    adminFetchMsg('/admin/pagamentos/fornecedor-ativo', { method: 'PATCH', body: JSON.stringify(data) }),
  alterarMinimoPagamentos: (fornecedor: string, valor: number) =>
    adminFetchMsg('/admin/pagamentos/' + fornecedor + '/minimo', { method: 'PATCH', body: JSON.stringify({ valor }) }),
  alterarListaTestePagamentos: (data: { ids?: number[]; usernames?: string[]; confirmoAbrirATodos?: boolean }) =>
    adminFetchMsg('/admin/pagamentos/sellorapay/lista-teste', { method: 'PATCH', body: JSON.stringify(data) }),
  getPagamentosARever: () => adminFetchMsg('/admin/pagamentos/a-rever?limit=50'),
  getPagamentoARever: (id: number) => adminFetchMsg('/admin/pagamentos/a-rever/' + id),
  decidirPagamentoARever: (id: number, acao: 'creditar' | 'rejeitar', justificacao: string) =>
    adminFetchMsg('/admin/pagamentos/a-rever/' + id + '/' + acao, { method: 'POST', body: JSON.stringify({ justificacao }) }),

  getCommissionOverview: () => adminFetch('/admin/users/commission-overview'),
  setCreatorCommission: (id: number, comissaoPersonalizada: number | null) =>
    adminFetch('/admin/users/' + id + '/commission', {
      method: 'PATCH',
      body: JSON.stringify({ comissaoPersonalizada }),
    }),

  getAuditLog: (params?: Record<string, string>) =>
    adminFetch('/admin/audit-log?' + new URLSearchParams(params)),

  /** PR 27 — Colaborações (só leitura). */
  getColaboracoes: (params?: Record<string, string>) =>
    adminFetchMsg('/admin/colaboracoes?' + new URLSearchParams(params)),
  getColaboracao: (id: number) => adminFetchMsg('/admin/colaboracoes/' + id),
};
