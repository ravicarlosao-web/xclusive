import { ArrowLeft, Image as ImagemIcone, Users } from 'lucide-react';
import { PerfilMenu } from './PerfilMenu';
import { BotaoTornarCriadorMovel } from '@/components/shared/BotaoTornarCriadorMovel';

import { VerifiedIcon } from '@/components/shared/VerifiedIcon';
const Verificado = () => (
  <VerifiedIcon className="h-5 w-5 shrink-0 fill-current text-white" aria-hidden="true" />
);

export interface EstatisticasPerfil {
  publicacoes: number | null;
  fas: number | null;
  seguindo: number | null;
}

/**
 * Faixa de capa (proporção 10:3) com scrim escuro para o texto por cima ser legível com ou sem imagem. `capaUrl` é o único ponto
 * de entrada da imagem (hoje definida em Definições); sem capa mostra o cinzento neutro do tema. Seta de voltar, nome e estatísticas
 * em cima à esquerda; menu ⋮ (copiar ligação, denunciar) em cima à direita.
 */
export function PerfilBanner({ capaUrl, nome, verificado, stats, onVoltar, onAbrirFas, onAbrirSeguindo, onCopiarLigacao, onDenunciar, onBloquear, bloqueado, usernameBloqueio, slotDono }: {
  capaUrl?: string | null;
  nome: string;
  verificado: boolean;
  stats: EstatisticasPerfil;
  onVoltar: () => void;
  onAbrirFas: () => void;
  onAbrirSeguindo: () => void;
  onCopiarLigacao: () => void;
  onDenunciar?: () => void;
  onBloquear?: () => void;
  bloqueado?: boolean;
  usernameBloqueio?: string;
  /** Só para o dono: botão de alterar banner e pré-visualização (sobre a faixa). */
  slotDono?: React.ReactNode;
}) {
  const btn = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white';
  const tem = stats.publicacoes !== null || stats.fas !== null || stats.seguindo !== null;
  return (
    <div className="@container relative aspect-[10/3] w-full bg-secondary" data-testid="perfil-banner">
      {capaUrl ? <img src={capaUrl} alt="" className="absolute inset-0 h-full w-full object-cover" decoding="async" data-testid="perfil-capa" /> : <div className="absolute inset-0 bg-gradient-to-r from-secondary to-background" data-testid="perfil-sem-capa" />}
      <div className="absolute inset-0 bg-gradient-to-b from-black/80 via-black/50 to-black/20" aria-hidden="true" data-testid="perfil-scrim" />

      <div className="relative flex min-h-[8.25rem] items-start justify-between gap-x-2 px-1 pt-1 text-white @max-[32rem]:flex-wrap @max-[32rem]:pb-10">
        <div className="flex min-w-0 flex-1 items-start gap-0.5 @max-[32rem]:contents">
          <button type="button" onClick={onVoltar} aria-label="Voltar" className={btn} data-testid="perfil-voltar"><ArrowLeft className="h-5 w-5" aria-hidden="true" /></button>
          <div className="min-w-0 @max-[32rem]:contents">
            <p className="flex items-center gap-1.5 pt-2.5 text-base font-bold leading-tight sm:text-lg @max-[32rem]:min-w-0 @max-[32rem]:flex-1" aria-hidden="true"><span className="truncate">{nome}</span>{verificado && <Verificado />}</p>
            {tem && (
        <ul className={`flex flex-wrap items-center gap-x-3 @max-[32rem]:order-last @max-[32rem]:basis-full @max-[32rem]:pl-[2.875rem] ${slotDono ? '@max-[32rem]:pr-14' : ''} text-xs font-medium text-white sm:text-sm`} data-testid="perfil-stats" aria-label="Estatísticas do perfil">
          {stats.publicacoes !== null && <li className="flex min-h-[44px] items-center gap-1 whitespace-nowrap @max-[17rem]:whitespace-normal @max-[17rem]:text-left"><ImagemIcone className="h-3.5 w-3.5 @max-[17rem]:hidden" aria-hidden="true" /><span><b>{stats.publicacoes}</b> publicações</span></li>}
          {stats.fas !== null && <li><button type="button" onClick={onAbrirFas} className="flex min-h-[44px] min-w-11 items-center gap-1 whitespace-nowrap @max-[17rem]:whitespace-normal @max-[17rem]:text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" data-testid="perfil-fas"><Users className="h-3.5 w-3.5 @max-[17rem]:hidden" aria-hidden="true" /><span><b>{stats.fas}</b> fãs</span></button></li>}
          {stats.seguindo !== null && <li><button type="button" onClick={onAbrirSeguindo} className="flex min-h-[44px] min-w-11 items-center gap-1 whitespace-nowrap @max-[17rem]:whitespace-normal @max-[17rem]:text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white" data-testid="perfil-a-seguir"><span><b>{stats.seguindo}</b> a seguir</span></button></li>}
        </ul>
        )}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1"><BotaoTornarCriadorMovel compacto /><PerfilMenu onCopiarLigacao={onCopiarLigacao} onDenunciar={onDenunciar} onBloquear={onBloquear} bloqueado={bloqueado} usernameBloqueio={usernameBloqueio} /></div>
      </div>

      {slotDono}
    </div>
  );
}
