import { useState, useRef, useCallback, useEffect } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useCreatePost, getFreshAuthToken, executeTokenRefresh } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { MobileDataWarningDialog } from './MobileDataWarningDialog';
import {
  ImagePlus, MapPin, Lock, X, ChevronLeft, ChevronRight,
  Film, Upload, Hash, AtSign, Smile, Type,
  Clock, HardDrive, CheckCircle2, AlertCircle,
  Video, RefreshCw, BarChart2
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { motion, AnimatePresence } from 'framer-motion';
import { SeletorMais18 } from './MarcacaoMais18';
import { FormularioEnquete, type DadosEnquete } from './FormularioEnquete';
import { UploadProgressCircle } from './UploadProgressCircle';
import { ShellAssistente } from './publicar/ShellAssistente';
import { usarHistoricoPassos } from './publicar/usarHistoricoPassos';

interface CreatePostModalProps {
  open: boolean;
  onClose: () => void;
  /** Jump straight to a specific step when the modal opens (os nomes antigos continuam a valer: select/preview = ficheiros, details = detalhes) */
  defaultStep?: 'select' | 'preview' | 'details' | 'texto' | 'enquete';
  /** Pre-load these files (e.g. from the inline composer's file picker) */
  initialFiles?: File[];
}

/** Passos do assistente: ficheiros → detalhes → acesso e preço (fluxo de ficheiros); «texto» e «enquete» são fluxos alternativos que saem do passo 1. */
type Step = 'ficheiros' | 'detalhes' | 'acesso' | 'texto' | 'enquete';
const NIVEL: Record<Step, number> = { ficheiros: 1, detalhes: 2, texto: 2, enquete: 2, acesso: 3 };
const PASSOS_FICHEIROS = 3;

interface MediaFile {
  file: File;
  previewUrl: string;
  tipo: 'imagem' | 'video';
  duration?: number;
  width?: number;
  height?: number;
}

const MAX_FILES = 10;
const MAX_SIZE_MB = 500;
const MAX_TEXTO = 2200;

function formatFileSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds?: number): string {
  if (!seconds || Number.isNaN(seconds) || seconds <= 0) return '';
  const totalSecs = Math.round(seconds);
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function getVideoMetadata(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    const url = URL.createObjectURL(file);
    video.src = url;
    video.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve({
        duration: video.duration || 0,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
      });
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ duration: 0, width: 0, height: 0 });
    };
  });
}

function isLongVideo(m?: MediaFile): boolean {
  if (!m || m.tipo !== 'video') return false;
  return (m.duration !== undefined && m.duration > 45) || m.file.size > 15 * 1024 * 1024;
}

/** Upload with real-time XMLHttpRequest progress, proactive token refresh, and 401 retry */
async function uploadWithProgress(
  url: string,
  formData: FormData,
  onProgress: (loaded: number, total: number) => void,
  isRetry = false
): Promise<{ files: { url: string; tipo: string }[] }> {
  // Proactively fetch a 100% fresh token before starting the upload stream
  const token = await getFreshAuthToken(true);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        onProgress(e.loaded, e.total);
      }
    };

    xhr.onload = async () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const json = JSON.parse(xhr.responseText);
          resolve(json);
        } catch {
          reject(new Error('Resposta inválida do servidor.'));
        }
      } else if (xhr.status === 401 && !isRetry) {
        // 401 Interceptor: attempt silent refresh and replay once
        try {
          const newToken = await executeTokenRefresh();
          if (newToken) {
            const retryRes = await uploadWithProgress(url, formData, onProgress, true);
            resolve(retryRes);
            return;
          }
        } catch {
          // Fall through to error
        }
        try {
          const json = JSON.parse(xhr.responseText);
          reject(new Error(json.error || 'Sessão expirada. Inicia sessão novamente.'));
        } catch {
          reject(new Error('Sessão expirada. Faz login novamente.'));
        }
      } else {
        try {
          const json = JSON.parse(xhr.responseText);
          reject(new Error(json.error || 'Não foi possível enviar os ficheiros.'));
        } catch {
          reject(new Error('Não foi possível enviar os ficheiros.'));
        }
      }
    };

    xhr.onerror = () => {
      reject(new Error('Erro de ligação de rede durante o upload.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('Tempo limite de upload excedido.'));
    };

    xhr.send(formData);
  });
}

const AUDIENCIAS = [{ value: 'todos', label: 'Todos' }, { value: 'seguidores', label: 'Seguidores' }, { value: 'subscritores', label: 'Subscritores' }] as const;
type Audiencia = typeof AUDIENCIAS[number]['value'];

const rotulo = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
const campo = 'bg-secondary/50 border-border rounded-xl text-base min-h-11';   // 16 px: o iOS não amplia o ecrã ao focar

function nomePassoInicial(d?: CreatePostModalProps['defaultStep']): Step {
  // select/preview/details (nomes antigos) abrem todos no passo 1: os ficheiros escolhem-se sempre primeiro.
  return d === 'texto' || d === 'enquete' ? d : 'ficheiros';
}

export function CreatePostModal({ open, onClose, defaultStep, initialFiles }: CreatePostModalProps) {
  const queryClient = useQueryClient();
  const { mutate: createPost, isPending: isCreatingPost } = useCreatePost();

  const [step, setStep] = useState<Step>('ficheiros');
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [legenda, setLegenda] = useState('');
  const [localizacao, setLocalizacao] = useState('');
  const [exclusivo, setExclusivo] = useState(false);
  // Marcação +18 obrigatória, sem valor pré-selecionado (null = ainda não escolhida)
  const [mais18, setMais18] = useState<boolean | null>(null);
  const [preco, setPreco] = useState('');
  const [audiencia, setAudiencia] = useState<Audiencia>('todos');

  // Text post state
  const [textoConteudo, setTextoConteudo] = useState('');
  const [textoLocalizacao, setTextoLocalizacao] = useState('');
  const [textoExclusivo, setTextoExclusivo] = useState(false);
  const [textoPreco, setTextoPreco] = useState('');
  const [textoAudiencia, setTextoAudiencia] = useState<Audiencia>('todos');
  const [enqueteValida, setEnqueteValida] = useState(false);

  // Upload progress state
  const [isUploading, setIsUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadLoadedBytes, setUploadLoadedBytes] = useState(0);
  const [uploadTotalBytes, setUploadTotalBytes] = useState(0);
  const [uploadStage, setUploadStage] = useState<'uploading' | 'processing' | 'done' | 'error'>('uploading');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [queueStatus, setQueueStatus] = useState<{ active: number, queued: number } | null>(null);

  // Mobile Data Warning State (> 20MB)
  const [showDataWarning, setShowDataWarning] = useState(false);
  const [dataWarningConfirmed, setDataWarningConfirmed] = useState(false);
  const [largeVideoSizeBytes, setLargeVideoSizeBytes] = useState(0);
  const [descartar, setDescartar] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textoRef = useRef<HTMLTextAreaElement>(null);
  const legendaRef = useRef<HTMLTextAreaElement>(null);
  const enviandoRef = useRef(false);   // guarda síncrona contra duplo envio (o estado só muda no render seguinte)

  const aEnviarSemFim = isUploading && (uploadStage === 'uploading' || uploadStage === 'processing');
  const hasContent = mediaFiles.length > 0 || legenda.trim() !== '' || localizacao.trim() !== '' || textoConteudo.trim() !== '' || textoLocalizacao.trim() !== '';
  // ENCAIXE-PR-RASCUNHO: `hasContent` é o que um rascunho teria de guardar (e restaurar em `handleClose`/abertura); hoje só decide o «Descartar publicação?».

  // ── Histórico por passo (botão voltar do Android/navegador) ──
  const historico = usarHistoricoPassos<Step>({
    aberto: open,
    passoParaNivel: (p) => NIVEL[p],
    aoMudarPasso: (p) => setStep(p),
    aoSairDoPrimeiro: () => {
      if (hasContent) { setDescartar(true); return 'ficar'; }
      handleClose(true);
      return 'sair';
    },
    bloqueado: aEnviarSemFim || isCreatingPost,
  });
  function irPara(p: Step) { historico.avancar(p); setStep(p); }
  function voltarPasso() { if (historico.nivelAtual() > 1) historico.recuar(); else setStep('ficheiros'); }

  useEffect(() => {
    return () => { mediaFiles.forEach(m => URL.revokeObjectURL(m.previewUrl)); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Ao abrir: aplica o passo pedido e os ficheiros recebidos (declarado depois do histórico: a entrada do nível 1 já existe)
  useEffect(() => {
    if (!open) return;
    const p = nomePassoInicial(defaultStep);
    if (p !== 'ficheiros') irPara(p); else setStep('ficheiros');
    if (initialFiles && initialFiles.length > 0) processFiles(initialFiles);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-focus text area when switching to text step
  useEffect(() => {
    if (step !== 'texto') return undefined;
    const t = setTimeout(() => textoRef.current?.focus(), 100); return () => clearTimeout(t);
  }, [step]);

  // Poll queue status when processing
  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    if (uploadStage === 'processing' && isUploading) {
      interval = setInterval(async () => {
        try {
          const res = await fetch(`${(import.meta.env.BASE_URL ?? '/').replace(/\/$/, '')}/api/upload/queue-status`);
          if (res.ok) setQueueStatus(await res.json());
        } catch { /* ignore */ }
      }, 2000);
    }
    return () => clearInterval(interval);
  }, [uploadStage, isUploading]);

  /** `forcar`: ignora as guardas (fecho automático e fecho pelo utilizador nos ecrãs «concluída»/«erro»). */
  function handleClose(forcar = false) {
    if (!forcar && (aEnviarSemFim || isCreatingPost)) return;
    mediaFiles.forEach(m => URL.revokeObjectURL(m.previewUrl));
    historico.limpar();
    enviandoRef.current = false;
    setStep('ficheiros');
    setMediaFiles([]);
    setCurrentIndex(0);
    setLegenda('');
    setLocalizacao('');
    setExclusivo(false);
    setMais18(null);
    setPreco('');
    setAudiencia('todos');
    setTextoConteudo('');
    setTextoLocalizacao('');
    setTextoExclusivo(false);
    setTextoPreco('');
    setTextoAudiencia('todos');
    setIsUploading(false);
    setUploadPercent(0);
    setUploadStage('uploading');
    setUploadError(null);
    setQueueStatus(null);
    setShowDataWarning(false);
    setDataWarningConfirmed(false);
    setLargeVideoSizeBytes(0);
    setDescartar(false);
    onClose();
  }

  /** X, Esc ou clique fora: com conteúdo pergunta «Descartar publicação?». */
  function pedirFecho() {
    if (aEnviarSemFim || isCreatingPost) return;
    if (isUploading) { handleClose(true); return; }   // ecrãs «concluída» e «erro»: o envio já terminou
    if (hasContent) setDescartar(true); else handleClose(true);
  }

  async function processFiles(files: FileList | File[]) {
    const arr = Array.from(files);
    // ENCAIXE-PR-HEIC: aqui validam-se os tipos; a conversão de HEIC/HEIF (e tipos vazios do iOS) entra antes deste filtro.
    const allowed = arr.filter(f => {
      if (!f.type.startsWith('image/') && !f.type.startsWith('video/')) {
        toast.error(`"${f.name}" não é suportado. Usa imagens ou vídeos.`);
        return false;
      }
      if (f.size > MAX_SIZE_MB * 1024 * 1024) {
        toast.error(`"${f.name}" é demasiado grande. Máximo ${MAX_SIZE_MB}MB.`);
        return false;
      }
      return true;
    });

    const total = mediaFiles.length + allowed.length;
    const toAdd = total > MAX_FILES ? allowed.slice(0, MAX_FILES - mediaFiles.length) : allowed;
    if (total > MAX_FILES) toast.warning(`Máximo de ${MAX_FILES} ficheiros. Alguns foram ignorados.`);

    const newMedia = await Promise.all(toAdd.map(async (file): Promise<MediaFile> => {
      const isVid = file.type.startsWith('video/');
      const previewUrl = URL.createObjectURL(file);
      let duration: number | undefined; let width: number | undefined; let height: number | undefined;
      if (isVid) {
        try { const meta = await getVideoMetadata(file); duration = meta.duration; width = meta.width; height = meta.height; } catch { /* ignore metadata failure */ }
      }
      return { file, previewUrl, tipo: isVid ? 'video' : 'imagem', duration, width, height };
    }));

    setMediaFiles(prev => [...prev, ...newMedia]);
    if (toAdd.length > 0) setCurrentIndex(mediaFiles.length);
  }

  function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) processFiles(e.target.files);
    e.target.value = '';
  }

  const handleDragOver = useCallback((e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); }, []);
  const handleDragLeave = useCallback((e: React.DragEvent) => { e.preventDefault(); setIsDragging(false); }, []);
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setIsDragging(false);
    if (e.dataTransfer.files.length > 0) processFiles(e.dataTransfer.files);
  }, [mediaFiles]); // eslint-disable-line react-hooks/exhaustive-deps

  function removeFile(idx: number) {
    URL.revokeObjectURL(mediaFiles[idx].previewUrl);
    setMediaFiles(prev => prev.filter((_, i) => i !== idx));
    setCurrentIndex(prev => Math.max(0, prev >= idx ? prev - 1 : prev));
  }

  /** Insere texto na posição do cursor (botões @ e #). */
  function inserir(ref: React.RefObject<HTMLTextAreaElement | null>, valor: string, set: (v: string) => void, txt: string) {
    const el = ref.current;
    const ini = el?.selectionStart ?? valor.length;
    const fim = el?.selectionEnd ?? ini;
    set((valor.slice(0, ini) + txt + valor.slice(fim)).slice(0, MAX_TEXTO));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(ini + txt.length, ini + txt.length); });
  }

  // ── Submit: media post with live progress ──
  async function handleSubmit(bypassWarning = false) {
    if (enviandoRef.current) return;
    if (mediaFiles.length === 0) return;
    if (mais18 === null) { toast.error('Indica se o conteúdo é +18 (Sim ou Não).'); return; }

    if (!bypassWarning && !dataWarningConfirmed) {
      const largeVideo = mediaFiles.find(m => m.tipo === 'video' && m.file.size > 20 * 1024 * 1024);
      if (largeVideo) { setLargeVideoSizeBytes(largeVideo.file.size); setShowDataWarning(true); return; }
    }
    enviandoRef.current = true;

    const tipo = mediaFiles.length > 1 ? 'carrossel' : mediaFiles[0].tipo === 'video' ? 'video' : 'imagem';
    const precoNumerico = exclusivo && preco
      ? (() => { const v = parseFloat(preco); return Number.isFinite(v) && v >= 0 ? v : undefined; })()
      : undefined;

    setIsUploading(true);
    setUploadPercent(0);
    setUploadLoadedBytes(0);
    setUploadTotalBytes(mediaFiles.reduce((acc, m) => acc + m.file.size, 0));
    setUploadStage('uploading');
    setUploadError(null);

    let uploadedMedia: { url: string; tipo: 'imagem' | 'video' }[] = [];
    try {
      const formData = new FormData();
      mediaFiles.forEach(m => formData.append('files', m.file));
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
      // ENCAIXE-PR-TIMEOUT-CANCELAR: `uploadWithProgress` (xhr.timeout, xhr.abort() e o botão «Cancelar envio» do rodapé do estado «uploading»).
      const uploadJson = await uploadWithProgress(
        `${base}/api/upload${exclusivo ? "?privado=1" : ""}`,
        formData,
        (loaded, total) => {
          const pct = Math.min(99, Math.round((loaded / total) * 100));
          setUploadPercent(pct); setUploadLoadedBytes(loaded); setUploadTotalBytes(total);
          if (pct >= 99) setUploadStage('processing');
        }
      );
      setUploadPercent(100);
      setUploadStage('processing');
      uploadedMedia = uploadJson.files.map(f => ({
        url: new URL(f.url, window.location.origin).href,
        tipo: f.tipo === 'video' ? 'video' : 'imagem',
      }));
    } catch (err: any) {
      // ENCAIXE-PR-RASCUNHO: 401/sessão expirada chega aqui; é onde o rascunho seria guardado antes de pedir novo login.
      console.error('[CreatePostModal] upload error:', err);
      enviandoRef.current = false;
      setUploadStage('error');
      setUploadError(err?.message || 'Falha no upload dos ficheiros. Verifica a tua ligação.');
      toast.error('Erro ao enviar ficheiros. Tenta novamente.');
      return;
    }

    createPost(
      { data: { legenda: legenda.trim() || undefined, localizacao: localizacao.trim() || undefined, tipo, media: uploadedMedia, exclusivo, mais18, precoDesbloqueio: precoNumerico } },
      {
        onSuccess: () => {
          setUploadStage('done');
          queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
          toast.success('Publicação criada com sucesso!');
          setTimeout(() => { handleClose(true); }, 800);   // forçado: este fecho corre num closure antigo
        },
        onError: (err: any) => {
          enviandoRef.current = false;
          setUploadStage('error');
          setUploadError(err?.message || 'Erro ao guardar a publicação no feed.');
          toast.error('Erro ao criar publicação.');
        },
      }
    );
  }

  // ── Submit: text post ──
  async function handleSubmitTexto() {
    if (enviandoRef.current || isCreatingPost) return;
    if (!textoConteudo.trim()) { toast.error('Escreve algo para publicar.'); return; }
    const precoNumerico = textoExclusivo && textoPreco
      ? (() => { const v = parseFloat(textoPreco); return Number.isFinite(v) && v >= 0 ? v : undefined; })()
      : undefined;
    enviandoRef.current = true;
    createPost(
      { data: { legenda: textoConteudo.trim(), localizacao: textoLocalizacao.trim() || undefined, tipo: 'texto', media: [], exclusivo: textoExclusivo, precoDesbloqueio: precoNumerico } },
      {
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/api/feed'] }); toast.success('Publicação criada!'); handleClose(true); },
        onError: () => { toast.error('Erro ao criar publicação.'); handleClose(true); },
      }
    );
  }

  // ── Submit: enquete (post de texto com opções; sem media nem pergunta +18) ──
  function handleSubmitEnquete(d: DadosEnquete) {
    if (enviandoRef.current || isCreatingPost) return;
    enviandoRef.current = true;
    createPost(
      { data: { tipo: 'texto', legenda: d.pergunta, enquete: { opcoes: d.opcoes, duracaoDias: d.duracaoDias, audiencia: d.audiencia } } },
      {
        onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['/api/feed'] }); toast.success('Enquete publicada!'); handleClose(true); },
        onError: (err: any) => { enviandoRef.current = false; toast.error(err?.data?.error || 'Não foi possível publicar a enquete.'); },
      }
    );
  }

  const current = mediaFiles[currentIndex];
  const textoRemaining = MAX_TEXTO - textoConteudo.length;
  const hasVideo = mediaFiles.some(m => m.tipo === 'video');
  const mainVideo = mediaFiles.find(m => m.tipo === 'video');
  const hasLongVideo = mediaFiles.some(isLongVideo);
  const fluxoFicheiros = step === 'ficheiros' || step === 'detalhes' || step === 'acesso';
  const nPasso = NIVEL[step];

  // ── Peças reutilizadas ──
  const botaoAudiencia = (atual: Audiencia, escolher: (v: Audiencia) => void) => (
    <div role="radiogroup" aria-label="Audiência" className="grid grid-cols-3 gap-2">
      {AUDIENCIAS.map(opt => (
        <button key={opt.value} type="button" role="radio" aria-checked={atual === opt.value} onClick={() => escolher(opt.value)}
          className={cn('min-h-11 rounded-xl border px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', atual === opt.value ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-secondary/50 text-muted-foreground hover:border-primary/40')}>
          {opt.label}
        </button>
      ))}
    </div>
  );
  const barraEscrita = (ref: React.RefObject<HTMLTextAreaElement | null>, valor: string, set: (v: string) => void, contador: string) => (
    <div className="flex items-center justify-between">
      <div className="flex items-center text-muted-foreground">
        <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground" title="Emoji" aria-label="Emoji" onClick={() => ref.current?.focus()}><Smile className="h-5 w-5" /></button>
        <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground" title="Mencionar" aria-label="Mencionar" onClick={() => inserir(ref, valor, set, '@')}><AtSign className="h-5 w-5" /></button>
        <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground" title="Hashtag" aria-label="Hashtag" onClick={() => inserir(ref, valor, set, '#')}><Hash className="h-5 w-5" /></button>
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">{contador}</span>
    </div>
  );
  const linhaExclusivo = (testid: string, marcado: boolean, mudar: (v: boolean) => void) => (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-2" data-testid={testid}>
      <div className="flex items-center gap-2.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10"><Lock className="h-4 w-4 text-primary" /></div>
        <div><p className="text-sm font-semibold">Conteúdo exclusivo</p><p className="text-xs text-muted-foreground">Apenas subscritores ativos</p></div>
      </div>
      <Switch checked={marcado} onCheckedChange={mudar} aria-label="Conteúdo exclusivo" />
    </label>
  );
  const campoPreco = (valor: string, set: (v: string) => void, exemplo: string, idc: string) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={idc} className={rotulo}>Preço de desbloqueio (Kz) — opcional</Label>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">Kz</span>
        <Input id={idc} type="number" inputMode="numeric" placeholder={exemplo} min={0} step={100} value={valor} onChange={e => set(e.target.value)} className={cn(campo, 'pl-10')} />
      </div>
      <p className="text-xs text-muted-foreground">Deixa vazio para mostrar apenas a subscritores ativos</p>
    </div>
  );
  const miniatura = current && (
    <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-border bg-black">
      {current.tipo === 'video' ? <video src={current.previewUrl} className="h-full w-full object-cover" muted playsInline preload="metadata" /> : <img src={current.previewUrl} alt="" className="h-full w-full object-cover" />}
    </div>
  );

  // ══════════════ CORPO por passo ══════════════
  const corpoEnvio = (
    <div className="flex flex-col items-center p-6 text-center">
      {uploadStage === 'uploading' || uploadStage === 'processing' ? (
        <div className="mb-4 py-4"><UploadProgressCircle percent={uploadStage === 'uploading' ? uploadPercent : null} /></div>
      ) : (
        <>
          <div className="mb-5 flex h-24 w-24 items-center justify-center rounded-3xl border border-yellow-500/30 bg-yellow-500/10">
            {uploadStage === 'error' ? <AlertCircle className="h-10 w-10 text-destructive" /> : <CheckCircle2 className="h-10 w-10 text-green-700 dark:text-green-400" />}
          </div>
          <h2 className="mb-1 text-xl font-bold tracking-tight text-foreground">{uploadStage === 'done' ? 'Publicação concluída!' : 'Ocorreu um erro'}</h2>
          <p className="mb-5 max-w-sm text-sm text-muted-foreground">{uploadStage === 'done' ? 'A tua publicação já está disponível no feed do Xclusive.' : (uploadError || 'Não foi possível completar o envio.')}</p>
        </>
      )}
      {mainVideo && (
        <div className="mb-2 flex w-full items-center gap-3.5 rounded-2xl border border-border/80 bg-secondary/60 p-4 text-left">
          <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-border bg-black/60">
            <video src={mainVideo.previewUrl} className="h-full w-full object-cover" muted playsInline />
            <div className="absolute inset-0 flex items-center justify-center bg-black/30"><Video className="h-4 w-4 text-white" /></div>
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">{mainVideo.file.name}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {mainVideo.duration ? <span className="flex items-center gap-1 font-mono font-medium text-yellow-700 dark:text-yellow-400/90"><Clock className="h-3 w-3" /> {formatDuration(mainVideo.duration)}</span> : null}
              <span>•</span>
              <span className="flex items-center gap-1"><HardDrive className="h-3 w-3" /> {formatFileSize(uploadTotalBytes || mainVideo.file.size)}</span>
              {isLongVideo(mainVideo) && <span className="rounded border border-yellow-500/30 bg-yellow-500/15 px-1.5 text-[10px] font-bold text-yellow-700 dark:text-yellow-400">Vídeo Longo</span>}
            </div>
          </div>
        </div>
      )}
      {uploadStage === 'processing' && queueStatus && queueStatus.queued > 0 && <p className="text-xs text-muted-foreground">Fila de processamento: {queueStatus.queued} à frente.</p>}
      {uploadStage === 'uploading' && uploadTotalBytes > 0 && <p className="text-xs text-muted-foreground">{formatFileSize(uploadLoadedBytes)} de {formatFileSize(uploadTotalBytes)}</p>}
    </div>
  );

  const corpoFicheiros = mediaFiles.length === 0 ? (
    <div className="flex flex-col gap-3 p-4">
      <input ref={fileInputRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={handleFileInput} />
      <div onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}
        className={cn('relative flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed p-5 text-center transition-colors', isDragging ? 'border-primary bg-primary/5' : 'border-border')}>
        <div className="flex gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10"><ImagePlus className="h-6 w-6 text-primary" strokeWidth={1.5} /></div>
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10"><Film className="h-6 w-6 text-primary" strokeWidth={1.5} /></div>
        </div>
        <div>
          <p className="text-base font-semibold text-foreground">Escolhe as tuas fotos e vídeos</p>
          <p className="text-sm text-muted-foreground">Da galeria ou da câmara</p>
        </div>
        <Button type="button" className="min-h-11 gap-2 rounded-xl px-6 font-semibold" onClick={() => fileInputRef.current?.click()}><Upload className="h-4 w-4" /> Selecionar ficheiros</Button>
        <p className="max-w-sm text-xs text-muted-foreground" data-testid="formatos-recomendados">
          Formatos recomendados: 1:1 e 4:5 (Instagram), 16:9 e 1:1 (X), 9:16 (TikTok). A publicação aparece no feed com a proporção original, sem cortes.
        </p>
        <p className="text-xs text-muted-foreground">JPG · PNG · WEBP · MP4 · MOV · Máx. {MAX_SIZE_MB}MB · Até {MAX_FILES} ficheiros</p>
        {isDragging && <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-2xl bg-primary/5"><p className="text-lg font-bold text-primary">Larga aqui!</p></div>}
      </div>
      <div className="flex items-center gap-3"><div className="h-px flex-1 bg-border" /><span className="text-xs font-medium text-muted-foreground">ou</span><div className="h-px flex-1 bg-border" /></div>
      <button type="button" onClick={() => irPara('texto')} className="group flex min-h-11 items-center gap-4 rounded-2xl border border-border p-3 text-left transition-colors hover:border-primary/50 hover:bg-secondary/50">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10"><Type className="h-5 w-5 text-primary" strokeWidth={1.5} /></div>
        <div><p className="text-sm font-semibold text-foreground">Publicação de texto</p><p className="mt-0.5 text-xs text-muted-foreground">Partilha um pensamento, opinião ou atualização — sem imagens</p></div>
      </button>
      <button type="button" onClick={() => irPara('enquete')} data-testid="criar-enquete" className="group flex min-h-11 items-center gap-4 rounded-2xl border border-border p-3 text-left transition-colors hover:border-primary/50 hover:bg-secondary/50">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10"><BarChart2 className="h-5 w-5 text-primary" strokeWidth={1.5} /></div>
        <div><p className="text-sm font-semibold text-foreground">Enquete</p><p className="mt-0.5 text-xs text-muted-foreground">Faz uma pergunta com 2 a 4 opções para votarem</p></div>
      </button>
    </div>
  ) : (
    <div className="flex flex-col" onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
      <input ref={fileInputRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={handleFileInput} />
      <p className="px-4 py-2 text-xs text-muted-foreground" data-testid="previsao-feed">Assim aparece no feed: com a proporção original, sem cortes.</p>
      {/* Pré-visualização com altura limitada: nunca ocupa mais de ~40 % do ecrã */}
      <div className="relative flex h-[min(40dvh,22rem)] w-full items-center justify-center overflow-hidden bg-black" data-testid="previsao-media">
        <AnimatePresence mode="wait">
          {current && (
            <motion.div key={currentIndex} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} className="flex h-full w-full items-center justify-center">
              {current.tipo === 'video'
                ? <video src={current.previewUrl} className="max-h-full max-w-full object-contain" controls loop muted playsInline />
                : <img src={current.previewUrl} alt={`Pré-visualização ${currentIndex + 1}`} className="max-h-full max-w-full object-contain" />}
            </motion.div>
          )}
        </AnimatePresence>
        <button type="button" onClick={() => removeFile(currentIndex)} aria-label="Remover este ficheiro" data-testid="remover-ficheiro" className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-full bg-black/60 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="h-5 w-5" /></button>
        {mediaFiles.length > 1 && (
          <>
            <button type="button" onClick={() => setCurrentIndex(i => Math.max(0, i - 1))} disabled={currentIndex === 0} aria-label="Ficheiro anterior" className="absolute left-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white disabled:opacity-0"><ChevronLeft className="h-5 w-5" /></button>
            <button type="button" onClick={() => setCurrentIndex(i => Math.min(mediaFiles.length - 1, i + 1))} disabled={currentIndex === mediaFiles.length - 1} aria-label="Ficheiro seguinte" className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white disabled:opacity-0"><ChevronRight className="h-5 w-5" /></button>
            <span className="absolute bottom-2 left-2 rounded-full bg-black/60 px-2 py-0.5 text-xs font-medium text-white tabular-nums">{currentIndex + 1}/{mediaFiles.length}</span>
          </>
        )}
      </div>
      <div className="flex items-center gap-2 overflow-x-auto px-4 py-3" data-testid="miniaturas">
        {mediaFiles.map((m, idx) => (
          <button key={m.previewUrl} type="button" onClick={() => setCurrentIndex(idx)} aria-label={`Ver ficheiro ${idx + 1}`} aria-current={idx === currentIndex}
            className={cn('h-14 w-14 shrink-0 overflow-hidden rounded-lg border-2 bg-black transition-colors', idx === currentIndex ? 'border-primary' : 'border-transparent opacity-70')}>
            {m.tipo === 'video' ? <video src={m.previewUrl} className="h-full w-full object-cover" muted playsInline preload="metadata" /> : <img src={m.previewUrl} alt="" className="h-full w-full object-cover" />}
          </button>
        ))}
        {mediaFiles.length < MAX_FILES && (
          <button type="button" onClick={() => fileInputRef.current?.click()} aria-label="Adicionar mais ficheiros" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border-2 border-dashed border-border hover:border-primary/50"><ImagePlus className="h-5 w-5 text-muted-foreground" /></button>
        )}
      </div>
      <p className="px-4 pb-3 text-xs text-muted-foreground">{mediaFiles.length}/{MAX_FILES} ficheiros · {formatFileSize(mediaFiles.reduce((s, m) => s + m.file.size, 0))}{current?.tipo === 'video' && current.duration ? ` · Duração ${formatDuration(current.duration)}` : ''}</p>
    </div>
  );

  const corpoDetalhes = (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-start gap-3">
        {miniatura}
        <div className="min-w-0 text-xs text-muted-foreground">
          <p className="font-semibold text-foreground">{mediaFiles.length} {mediaFiles.length === 1 ? 'ficheiro' : 'ficheiros'}</p>
          {hasVideo && <p className="flex items-center gap-1"><Film className="h-3 w-3" /> Vídeo {mainVideo?.duration ? `(${formatDuration(mainVideo.duration)})` : ''}</p>}
        </div>
      </div>
      {hasLongVideo && (
        <div className="flex items-start gap-3 rounded-xl border border-yellow-500/30 bg-yellow-500/10 p-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-yellow-500/20"><Film className="h-4 w-4 text-yellow-700 dark:text-yellow-400" /></div>
          <p className="flex items-center gap-1.5 text-xs font-bold text-foreground">Vídeo longo detetado <span className="rounded bg-yellow-500/20 px-1.5 font-mono text-[10px] text-yellow-700 dark:text-yellow-400">{mainVideo?.duration ? formatDuration(mainVideo.duration) : ''}</span></p>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Label htmlFor="publicar-legenda" className={rotulo}>Legenda</Label>
        <Textarea id="publicar-legenda" ref={legendaRef} value={legenda} onChange={e => setLegenda(e.target.value.slice(0, MAX_TEXTO))} maxLength={MAX_TEXTO}
          placeholder="Escreve uma legenda, adiciona hashtags ou menciona pessoas…" className={cn(campo, 'min-h-[120px] resize-none')} />
        {barraEscrita(legendaRef, legenda, setLegenda, `${legenda.length}/${MAX_TEXTO}`)}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="publicar-localizacao" className={cn(rotulo, 'flex items-center gap-1.5')}><MapPin className="h-3.5 w-3.5" /> Localização</Label>
        <Input id="publicar-localizacao" placeholder="Luanda, Angola" value={localizacao} onChange={e => setLocalizacao(e.target.value)} className={campo} />
      </div>
    </div>
  );

  const corpoAcesso = (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-2">
        <p className={rotulo} id="rotulo-audiencia">Audiência</p>
        {botaoAudiencia(audiencia, v => { setAudiencia(v); setExclusivo(v === 'subscritores'); })}
      </div>
      <div id="escolha-mais18" data-testid="escolha-mais18">
        <SeletorMais18 valor={mais18} onChange={setMais18} disabled={isCreatingPost} className="border-t border-border py-3" />
        <p className="text-xs text-muted-foreground">Esta marcação é obrigatória: os conteúdos +18 só aparecem a quem confirmou ter 18 anos ou mais.</p>
      </div>
      <div className="border-t border-border pt-2">
        {linhaExclusivo('linha-exclusivo', exclusivo, v => { setExclusivo(v); setAudiencia(v ? 'subscritores' : 'todos'); })}
      </div>
      {exclusivo && campoPreco(preco, setPreco, 'ex: 2990', 'publicar-preco')}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs text-muted-foreground" data-testid="resumo-publicacao">
        {miniatura}
        <span className="rounded-full bg-secondary px-2.5 py-1">{mediaFiles.length} {mediaFiles.length === 1 ? 'ficheiro' : 'ficheiros'}</span>
        {hasVideo && <span className="flex items-center gap-1 rounded-full border border-yellow-500/20 bg-yellow-500/10 px-2.5 py-1 font-medium text-yellow-700 dark:text-yellow-400"><Film className="h-3 w-3" /> Vídeo {mainVideo?.duration ? `(${formatDuration(mainVideo.duration)})` : ''}</span>}
        <span className="rounded-full bg-secondary px-2.5 py-1">{AUDIENCIAS.find(a => a.value === audiencia)?.label}</span>
        {exclusivo && <span className="flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-primary"><Lock className="h-3 w-3" /> Exclusivo{preco && ` · ${Number(preco).toLocaleString('pt-PT')} Kz`}</span>}
      </div>
    </div>
  );

  const corpoTexto = (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="publicar-texto" className="sr-only">Texto da publicação</Label>
        <Textarea id="publicar-texto" ref={textoRef} value={textoConteudo} onChange={e => setTextoConteudo(e.target.value.slice(0, MAX_TEXTO))} maxLength={MAX_TEXTO}
          placeholder="O que está a acontecer?" className="min-h-[150px] resize-none border-none bg-transparent p-0 text-lg font-medium shadow-none focus-visible:ring-0" />
        {barraEscrita(textoRef, textoConteudo, setTextoConteudo, `${textoRemaining}`)}
      </div>
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <Label htmlFor="publicar-texto-localizacao" className={cn(rotulo, 'flex items-center gap-1.5')}><MapPin className="h-3.5 w-3.5" /> Localização</Label>
        <Input id="publicar-texto-localizacao" placeholder="Localização (opcional)" value={textoLocalizacao} onChange={e => setTextoLocalizacao(e.target.value)} className={campo} />
      </div>
      <div className="flex flex-col gap-2">
        <p className={rotulo}>Audiência</p>
        {botaoAudiencia(textoAudiencia, v => { setTextoAudiencia(v); setTextoExclusivo(v === 'subscritores'); })}
      </div>
      {linhaExclusivo('linha-exclusivo-texto', textoExclusivo, v => { setTextoExclusivo(v); setTextoAudiencia(v ? 'subscritores' : 'todos'); })}
      {textoExclusivo && campoPreco(textoPreco, setTextoPreco, 'ex: 990', 'publicar-texto-preco')}
    </div>
  );

  // ══════════════ RODAPÉ e título por passo ══════════════
  const principal = 'min-h-12 w-full rounded-xl text-base font-bold';
  let rodape: React.ReactNode; let aviso: React.ReactNode; let titulo = 'Nova publicação'; let corpo: React.ReactNode;
  let esquerda: 'voltar' | 'fechar' | 'nenhum' = step === 'ficheiros' ? 'fechar' : 'voltar';

  if (isUploading) {
    corpo = corpoEnvio;
    esquerda = aEnviarSemFim ? 'nenhum' : 'fechar';
    titulo = aEnviarSemFim ? 'A publicar…' : 'Publicar';   // o texto «concluída»/«erro» fica só no miolo (um único título visível)
    if (uploadStage === 'done') rodape = <Button className={principal} onClick={() => handleClose(true)} data-testid="publicacao-fechar">Fechar</Button>;
    else if (uploadStage === 'error') rodape = (
      <div className="flex gap-3">
        <Button variant="outline" className="min-h-12 flex-1 rounded-xl" onClick={() => { setIsUploading(false); setUploadStage('uploading'); }}>Voltar e Rever</Button>
        <Button className="min-h-12 flex-1 gap-1.5 rounded-xl font-bold" onClick={() => handleSubmit(true)}><RefreshCw className="h-4 w-4" /> Tentar Novamente</Button>
      </div>
    );
    else rodape = <Button className={principal} disabled data-testid="assistente-principal">A publicar…</Button>;   // ENCAIXE-PR-TIMEOUT-CANCELAR: o botão «Cancelar envio» entra aqui, ao lado/por baixo deste
  } else if (step === 'ficheiros') {
    corpo = corpoFicheiros;
    aviso = mediaFiles.length === 0 ? 'Escolhe pelo menos 1 foto ou vídeo para continuar.' : undefined;
    rodape = <Button className={principal} disabled={mediaFiles.length === 0} onClick={() => irPara('detalhes')} data-testid="assistente-principal">Seguinte</Button>;
  } else if (step === 'detalhes') {
    titulo = 'Detalhes'; corpo = corpoDetalhes;
    rodape = <Button className={principal} onClick={() => irPara('acesso')} data-testid="assistente-principal">Seguinte</Button>;
  } else if (step === 'acesso') {
    titulo = 'Acesso e preço'; corpo = corpoAcesso;
    aviso = mais18 === null ? <span data-testid="partilhar-motivo">Responde à pergunta «Este conteúdo é +18?» para publicar.</span> : undefined;
    rodape = <Button className={principal} disabled={isCreatingPost || mediaFiles.length === 0 || mais18 === null} onClick={() => handleSubmit()} data-testid="assistente-principal">Publicar</Button>;
  } else if (step === 'texto') {
    corpo = corpoTexto;
    aviso = !textoConteudo.trim() ? 'Escreve algo para publicar.' : undefined;
    rodape = <Button className={principal} disabled={isCreatingPost || !textoConteudo.trim()} onClick={handleSubmitTexto} data-testid="assistente-principal">Publicar</Button>;
  } else {
    titulo = 'Nova enquete';
    corpo = <FormularioEnquete idFormulario="form-enquete" semBotao aPublicar={isCreatingPost} onPublicar={handleSubmitEnquete} aoValidar={setEnqueteValida} />;
    rodape = <Button type="submit" form="form-enquete" className={principal} disabled={isCreatingPost || !enqueteValida} data-testid="enquete-publicar">Publicar enquete</Button>;
  }

  return (
    <>
      <ShellAssistente
        aberto={open}
        aoPedirFecho={pedirFecho}
        titulo={titulo}
        passoTexto={!isUploading && fluxoFicheiros ? `Passo ${nPasso} de ${PASSOS_FICHEIROS}` : undefined}
        passoAtual={!isUploading && fluxoFicheiros ? nPasso : undefined}
        passosTotal={!isUploading && fluxoFicheiros ? PASSOS_FICHEIROS : undefined}
        esquerda={esquerda}
        aoVoltar={esquerda === 'fechar' ? pedirFecho : voltarPasso}
        rodape={rodape}
        aviso={aviso}
      >
        {corpo}
      </ShellAssistente>

      <AlertDialog open={descartar} onOpenChange={setDescartar}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Descartar publicação?</AlertDialogTitle>
            <AlertDialogDescription>Os ficheiros e o texto que preparaste vão perder-se.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Continuar a editar</AlertDialogCancel>
            <AlertDialogAction className="min-h-11" onClick={() => handleClose(true)}>Descartar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <MobileDataWarningDialog
        open={showDataWarning}
        fileSizeBytes={largeVideoSizeBytes}
        onConfirm={() => { setShowDataWarning(false); setDataWarningConfirmed(true); handleSubmit(true); }}
        onCancel={() => { setShowDataWarning(false); }}
      />
    </>
  );
}
