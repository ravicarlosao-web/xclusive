import { createRoot } from 'react-dom/client';

import App from './App';
import PagamentoRetorno from './pages/pagamento-retorno';
import { dentroDeIframeNosso } from './lib/iframeProprio';
import { iniciarPwa } from './lib/pwa';

import './index.css';

// Dentro de um iframe da própria xclusive (o «Voltar à loja» do checkout embutido): só o estado mínimo do pagamento, sem a aplicação (ver lib/iframeProprio.ts).
createRoot(document.getElementById('root')!).render(dentroDeIframeNosso() ? <PagamentoRetorno embutido /> : <App />);

// App instalável: regista o service worker só em produção (ver lib/pwa.ts); falhas são silenciosas.
iniciarPwa();
