import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminApi } from '@/lib/api';
import { DataTable, Column } from '@/components/tables/DataTable';
import { format } from 'date-fns';
import { etiquetaAcaoAuditoria } from '@/lib/etiquetas';

export default function AuditLog() {
  const [searchTerm, setSearchTerm] = useState('');

  const { data: logs, isLoading } = useQuery({
    queryKey: ['audit-log'],
    queryFn: () => adminApi.getAuditLog({ limit: '100' })
  });

  const logList: any[] = logs?.data ?? logs ?? [];
  const filteredLogs = logList.filter((l: any) => 
    l.adminUsername?.toLowerCase().includes(searchTerm.toLowerCase()) || 
    l.action?.toLowerCase().includes(searchTerm.toLowerCase()) || (etiquetaAcaoAuditoria(l.action) ?? '').toLowerCase().includes(searchTerm.toLowerCase())
  );

  const columns: Column<any>[] = [
    { header: 'ID', accessorKey: 'id', className: 'w-16 font-mono text-muted-foreground' },
    { 
      header: 'Data/Hora', 
      cell: (item) => <span className="text-muted-foreground text-sm whitespace-nowrap">{format(new Date(item.criadoEm), 'dd MMM yyyy, HH:mm:ss')}</span>
    },
    { header: 'Administrador', cell: (item) => (<span className="font-mono text-sm">{item.adminUsername}{item.utilizador ? <span className="block text-xs text-muted-foreground" data-testid={`audit-utilizador-${item.id}`}>utilizador @{item.utilizador}</span> : null}</span>) },
    { 
      header: 'Ação', 
      // PR 27: as ações das colaborações e das mensagens prioritárias aparecem em português; as restantes ficam como estavam
      cell: (item) => { const e = etiquetaAcaoAuditoria(item.action); return <span className={`${e ? '' : 'uppercase '}text-xs tracking-wider bg-muted px-2 py-1 rounded text-primary`} data-acao={item.action}>{e ?? item.action}</span>; }
    },
    { header: 'Detalhes', accessorKey: 'details', className: 'text-sm text-muted-foreground' }
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Audit Log</h1>
        <p className="text-muted-foreground">Registo imutável de todas as ações administrativas.</p>
      </div>

      <DataTable 
        columns={columns} 
        data={filteredLogs} 
        isLoading={isLoading}
        searchPlaceholder="Pesquisar por admin ou ação..."
        onSearch={setSearchTerm}
      />
    </div>
  );
}
