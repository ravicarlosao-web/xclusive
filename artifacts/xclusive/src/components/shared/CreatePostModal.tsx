import { useState, useRef, useCallback, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
  Film, Upload, Hash, AtSign, Smile, Layers, Type,
  Clock, HardDrive, CheckCircle2, AlertCircle,
  Video, RefreshCw, BarChart2
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { motion, AnimatePresence } from 'framer-motion';
import { SeletorMais18 } from './MarcacaoMais18';
import { FormularioEnquete, type DadosEnquete } from './FormularioEnquete';
import { UploadProgressCircle } from './UploadProgressCircle';

interface CreatePostModalProps {
  open: boolean;
  onClose: () => void;
  /** Jump straight to a specific step when the modal opens */
  defaultStep?: 'select' | 'preview' | 'details' | 'texto' | 'enquete';
  /** Pre-load these files (e.g. from the inline composer's file picker) */
  initialFiles?: File[];
}

type Step = 'select' | 'preview' | 'details' | 'texto' | 'enquete';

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

export function CreatePostModal({ open, onClose, defaultStep, initialFiles }: CreatePostModalProps) {
  const queryClient = useQueryClient();
  const { mutate: createPost, isPending: isCreatingPost } = useCreatePost();

  const [step, setStep] = useState<Step>('select');
  const [mediaFiles, setMediaFiles] = useState<MediaFile[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [legenda, setLegenda] = useState('');
  const [localizacao, setLocalizacao] = useState('');
  const [exclusivo, setExclusivo] = useState(false);
  // Marcação +18 obrigatória, sem valor pré-selecionado (null = ainda não escolhida)
  const [mais18, setMais18] = useState<boolean | null>(null);
  const [preco, setPreco] = useState('');
  const [audiencia, setAudiencia] = useState<'todos' | 'seguidores' | 'subscritores'>('todos');

  // Text post state
  const [textoConteudo, setTextoConteudo] = useState('');
  const [textoLocalizacao, setTextoLocalizacao] = useState('');
  const [textoExclusivo, setTextoExclusivo] = useState(false);
  const [textoPreco, setTextoPreco] = useState('');
  const [textoAudiencia, setTextoAudiencia] = useState<'todos' | 'seguidores' | 'subscritores'>('todos');

  // Video Upload Progress Card State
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

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const textoRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    return () => {
      mediaFiles.forEach(m => URL.revokeObjectURL(m.previewUrl));
    };
  }, []);

  // When modal opens with defaultStep / initialFiles, apply them
  useEffect(() => {
    if (!open) return;
    if (defaultStep) setStep(defaultStep);
    if (initialFiles && initialFiles.length > 0) {
      processFiles(initialFiles);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-focus text area when switching to text step
  useEffect(() => {
    if (step === 'texto') {
      setTimeout(() => textoRef.current?.focus(), 100);
    }
  }, [step]);

  // Poll queue status when processing
  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;
    if (uploadStage === 'processing' && isUploading) {
      interval = setInterval(async () => {
        try {
          const res = await fetch(`${(import.meta.env.BASE_URL ?? '/').replace(/\/$/, '')}/api/upload/queue-status`);
          if (res.ok) {
            const data = await res.json();
            setQueueStatus(data);
          }
        } catch {
          // ignore
        }
      }, 2000);
    }
    return () => clearInterval(interval);
  }, [uploadStage, isUploading]);

  // Envio a decorrer (a enviar ou a processar): não se fecha. Nos ecrãs «concluída» e «erro» o envio já terminou e o modal pode fechar (X, Esc, clique fora, botão).
  const aEnviarSemFim = isUploading && (uploadStage === 'uploading' || uploadStage === 'processing');
  /** `forcar`: ignora as guardas (fecho automático e fecho pelo utilizador nos ecrãs «concluída»/«erro»). */
  function handleClose(forcar = false) {
    if (!forcar && (aEnviarSemFim || isCreatingPost)) return;
    mediaFiles.forEach(m => URL.revokeObjectURL(m.previewUrl));
    setStep('select');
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
    onClose();
  }

  async function processFiles(files: FileList | File[]) {
    const arr = Array.from(files);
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

    const newMediaPromises: Promise<MediaFile>[] = toAdd.map(async (file) => {
      const isVid = file.type.startsWith('video/');
      const previewUrl = URL.createObjectURL(file);
      let duration: number | undefined;
      let width: number | undefined;
      let height: number | undefined;

      if (isVid) {
        try {
          const meta = await getVideoMetadata(file);
          duration = meta.duration;
          width = meta.width;
          height = meta.height;
        } catch {
          // ignore metadata failure
        }
      }

      return {
        file,
        previewUrl,
        tipo: (isVid ? 'video' : 'imagem') as 'imagem' | 'video',
        duration,
        width,
        height,
      };
    });

    const newMedia = await Promise.all(newMediaPromises);

    setMediaFiles(prev => [...prev, ...newMedia]);

    if (toAdd.length > 0) {
      setStep('preview');
      setCurrentIndex(mediaFiles.length);
    }
  }

  function handleFileInput(e: React.ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      processFiles(e.target.files);
    }
    e.target.value = '';
  }

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files.length > 0) processFiles(e.dataTransfer.files);
  }, [mediaFiles]);

  function removeFile(idx: number) {
    URL.revokeObjectURL(mediaFiles[idx].previewUrl);
    setMediaFiles(prev => prev.filter((_, i) => i !== idx));
    setCurrentIndex(prev => Math.max(0, prev >= idx ? prev - 1 : prev));
    if (mediaFiles.length === 1) setStep('select');
  }

  // ── Submit: media post with live progress ──
  async function handleSubmit(bypassWarning = false) {
    if (mediaFiles.length === 0) return;
    if (mais18 === null) { toast.error('Indica se o conteúdo é +18 (Sim ou Não).'); return; }

    // Check if any video file is > 20MB and warning not yet acknowledged
    if (!bypassWarning && !dataWarningConfirmed) {
      const largeVideo = mediaFiles.find(m => m.tipo === 'video' && m.file.size > 20 * 1024 * 1024);
      if (largeVideo) {
        setLargeVideoSizeBytes(largeVideo.file.size);
        setShowDataWarning(true);
        return;
      }
    }

    const tipo = mediaFiles.length > 1
      ? 'carrossel'
      : mediaFiles[0].tipo === 'video' ? 'video' : 'imagem';

    const precoNumerico = exclusivo && preco
      ? (() => { const v = parseFloat(preco); return Number.isFinite(v) && v >= 0 ? v : undefined; })()
      : undefined;

    // Start progress upload state
    setIsUploading(true);
    setUploadPercent(0);
    setUploadLoadedBytes(0);
    const totalBytes = mediaFiles.reduce((acc, m) => acc + m.file.size, 0);
    setUploadTotalBytes(totalBytes);
    setUploadStage('uploading');
    setUploadError(null);

    let uploadedMedia: { url: string; tipo: 'imagem' | 'video' }[] = [];

    try {
      const formData = new FormData();
      mediaFiles.forEach(m => formData.append('files', m.file));
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');

      const uploadJson = await uploadWithProgress(
        `${base}/api/upload${exclusivo ? "?privado=1" : ""}`,
        formData,
        (loaded, total) => {
          const pct = Math.min(99, Math.round((loaded / total) * 100));
          setUploadPercent(pct);
          setUploadLoadedBytes(loaded);
          setUploadTotalBytes(total);
          if (pct >= 99) {
            setUploadStage('processing');
          }
        }
      );

      setUploadPercent(100);
      setUploadStage('processing');

      uploadedMedia = uploadJson.files.map(f => ({
        url: new URL(f.url, window.location.origin).href,
        tipo: f.tipo === 'video' ? 'video' : 'imagem',
      }));
    } catch (err: any) {
      console.error('[CreatePostModal] upload error:', err);
      setUploadStage('error');
      setUploadError(err?.message || 'Falha no upload dos ficheiros. Verifica a tua ligação.');
      toast.error('Erro ao enviar ficheiros. Tenta novamente.');
      return;
    }

    // Now create the post record
    createPost(
      {
        data: {
          legenda: legenda.trim() || undefined,
          localizacao: localizacao.trim() || undefined,
          tipo,
          media: uploadedMedia,
          exclusivo,
          mais18,
          precoDesbloqueio: precoNumerico,
        },
      },
      {
        onSuccess: () => {
          setUploadStage('done');
          queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
          toast.success('Publicação criada com sucesso!');
          setTimeout(() => {
            handleClose(true);   // forçado: este fecho corre num closure antigo (isUploading/isCreatingPost de quando se carregou em Publicar)
          }, 800);
        },
        onError: (err: any) => {
          setUploadStage('error');
          setUploadError(err?.message || 'Erro ao guardar a publicação no feed.');
          toast.error('Erro ao criar publicação.');
        },
      }
    );
  }

  // ── Submit: text post ──
  async function handleSubmitTexto() {
    if (!textoConteudo.trim()) { toast.error('Escreve algo para publicar.'); return; }

    const precoNumerico = textoExclusivo && textoPreco
      ? (() => { const v = parseFloat(textoPreco); return Number.isFinite(v) && v >= 0 ? v : undefined; })()
      : undefined;

    createPost(
      {
        data: {
          legenda: textoConteudo.trim(),
          localizacao: textoLocalizacao.trim() || undefined,
          tipo: 'texto',
          media: [],
          exclusivo: textoExclusivo,
          precoDesbloqueio: precoNumerico,
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
          toast.success('Publicação criada!');
          handleClose();
        },
        onError: () => {
          toast.error('Erro ao criar publicação.');
          handleClose();
        },
      }
    );
  }

  // ── Submit: enquete (post de texto com opções; sem media nem pergunta +18) ──
  function handleSubmitEnquete(d: DadosEnquete) {
    createPost(
      { data: { tipo: 'texto', legenda: d.pergunta, enquete: { opcoes: d.opcoes, duracaoDias: d.duracaoDias, audiencia: d.audiencia } } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ['/api/feed'] });
          toast.success('Enquete publicada!');
          handleClose();
        },
        onError: (err: any) => {
          toast.error(err?.data?.error || 'Não foi possível publicar a enquete.');
        },
      }
    );
  }

  const current = mediaFiles[currentIndex];
  const charCount = legenda.length;
  const textoRemaining = MAX_TEXTO - textoConteudo.length;
  const hasVideo = mediaFiles.some(m => m.tipo === 'video');
  const mainVideo = mediaFiles.find(m => m.tipo === 'video');
  const hasLongVideo = mediaFiles.some(isLongVideo);

  return (
    <Dialog open={open} onOpenChange={v => { if (!v && !aEnviarSemFim && !isCreatingPost) handleClose(true); }}>
      <DialogContent
        className="p-0 overflow-hidden gap-0 border-border bg-card max-h-[calc(100dvh-1rem)]"
        style={{ maxWidth: isUploading ? '520px' : step === 'details' ? '860px' : '540px', width: '95vw' }}
      >
        {/* ══════════════ UPLOADING / PROCESSING OVERLAY CARD ══════════════ */}
        {isUploading ? (
          <div className="p-6 sm:p-8 flex flex-col items-center text-center">
            {uploadStage === 'uploading' || uploadStage === 'processing' ? (
              /* Carregamento: só o círculo de progresso (percentagem real no envio; indeterminado no processamento) */
              <div className="py-4 mb-4">
                <UploadProgressCircle percent={uploadStage === 'uploading' ? uploadPercent : null} />
              </div>
            ) : (
              <>
                <div className="relative mb-6">
                  <div className="w-24 h-24 rounded-3xl bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center relative overflow-hidden shadow-none dark:shadow-[0_0_30px_rgba(234,179,8,0.15)]">
                    {uploadStage === 'error' ? (
                      <AlertCircle className="w-10 h-10 text-destructive animate-bounce" />
                    ) : (
                      <CheckCircle2 className="w-10 h-10 text-green-700 dark:text-green-400" />
                    )}
                  </div>
                </div>

                <h2 className="text-xl sm:text-2xl font-bold tracking-tight mb-1 text-foreground">
                  {uploadStage === 'done' && 'Publicação concluída!'}
                  {uploadStage === 'error' && 'Ocorreu um erro'}
                </h2>

                <p className="text-sm text-muted-foreground mb-6 max-w-sm">
                  {uploadStage === 'done' && 'A tua publicação já está disponível no feed do Xclusive.'}
                  {uploadStage === 'error' && (uploadError || 'Não foi possível completar o envio.')}
                </p>
              </>
            )}

            {/* Video Details Card */}
            {mainVideo && (
              <div className="w-full bg-secondary/60 border border-border/80 rounded-2xl p-4 mb-6 text-left flex items-center gap-3.5 shadow-inner">
                <div className="w-12 h-12 rounded-xl bg-black/60 overflow-hidden relative shrink-0 border border-border">
                  <video src={mainVideo.previewUrl} className="w-full h-full object-cover" />
                  <div className="absolute inset-0 flex items-center justify-center bg-black/30">
                    <Video className="w-4 h-4 text-white" />
                  </div>
                </div>

                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate text-foreground">{mainVideo.file.name}</p>
                  <div className="flex items-center gap-2 mt-0.5 text-xs text-muted-foreground flex-wrap">
                    {mainVideo.duration && (
                      <span className="flex items-center gap-1 font-mono text-yellow-700 dark:text-yellow-400/90 font-medium">
                        <Clock className="w-3 h-3" /> {formatDuration(mainVideo.duration)}
                      </span>
                    )}
                    <span>•</span>
                    <span className="flex items-center gap-1">
                      <HardDrive className="w-3 h-3" /> {formatFileSize(uploadTotalBytes || mainVideo.file.size)}
                    </span>
                    {isLongVideo(mainVideo) && (
                      <span className="bg-yellow-500/15 text-yellow-700 dark:text-yellow-400 border border-yellow-500/30 px-1.5 py-0.2 rounded text-[10px] font-bold">
                        Vídeo Longo
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {uploadStage === 'done' && (
              <Button className="w-full rounded-xl" onClick={() => handleClose(true)} data-testid="publicacao-fechar">Fechar</Button>
            )}

            {/* Action Buttons if Error */}
            {uploadStage === 'error' && (
              <div className="flex gap-3 w-full">
                <Button
                  variant="outline"
                  className="flex-1 rounded-xl"
                  onClick={() => {
                    setIsUploading(false);
                    setUploadStage('uploading');
                  }}
                >
                  Voltar e Rever
                </Button>
                <Button
                  className="flex-1 bg-yellow-500 hover:bg-yellow-400 text-black font-bold rounded-xl gap-1.5"
                  onClick={() => handleSubmit(true)}
                >
                  <RefreshCw className="w-4 h-4" /> Tentar Novamente
                </Button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* ── Normal Header ── */}
            <DialogHeader className="py-2 pl-4 pr-14 border-b border-border">   {/* pr-14: deixa o «X» de fechar (44 px) fora dos botões «Seguinte»/«Partilhar» */}
              <div className="flex items-center justify-between">
                {(step === 'preview' || step === 'details' || step === 'texto' || step === 'enquete') && (
                  <Button
                    variant="ghost" size="sm"
                    className="text-muted-foreground hover:text-foreground -ml-2 gap-1 min-h-11 px-3"
                    onClick={() => {
                      if (step === 'preview') setStep('select');
                      else if (step === 'details') setStep('preview');
                      else if (step === 'texto' || step === 'enquete') setStep('select');
                    }}
                    disabled={isCreatingPost}
                  >
                    <ChevronLeft className="w-4 h-4" /> Voltar
                  </Button>
                )}
                <DialogTitle className={cn('text-[15px] font-semibold', (step === 'preview' || step === 'details' || step === 'texto') && 'max-[400px]:sr-only', (step === 'select') && 'mx-auto', step === 'enquete' && 'pr-8')}>   {/* ≤ 400 px: o título só para leitores de ecrã, para «Voltar» e «Partilhar» caberem sem o «X» */}
                  {step === 'select' && 'Nova publicação'}
                  {step === 'preview' && 'Pré-visualização'}
                  {step === 'details' && 'Detalhes'}
                  {step === 'texto' && 'Nova publicação'}
                  {step === 'enquete' && 'Nova enquete'}
                </DialogTitle>
                {step === 'preview' && (
                  <Button size="sm" className="bg-transparent text-primary hover:bg-primary/10 font-semibold rounded-lg h-11 px-4 text-sm" onClick={() => setStep('details')}>
                    Seguinte
                  </Button>
                )}
                {step === 'details' && (
                  <Button
                    size="sm"
                    className="bg-primary hover:bg-primary/90 text-white rounded-lg h-11 px-4 text-sm font-semibold gap-1.5 shadow-sm"
                    aria-describedby={mais18 === null ? 'partilhar-motivo' : undefined}
                    onClick={() => handleSubmit()}
                    disabled={isCreatingPost || mediaFiles.length === 0 || mais18 === null}
                  >
                    <Upload className="w-3.5 h-3.5" /> Partilhar
                  </Button>
                )}
                {step === 'texto' && (
                  <Button size="sm" className="bg-primary hover:bg-primary/90 text-white rounded-lg h-11 px-4 text-sm font-semibold" onClick={handleSubmitTexto} disabled={isCreatingPost || !textoConteudo.trim()}>
                    Publicar
                  </Button>
                )}
              </div>
            </DialogHeader>

            {/* Por que «Partilhar» está desligado: a escolha +18 é obrigatória e está mais abaixo; o motivo fica logo ao pé do botão, com atalho para ela. */}
            {step === 'details' && mais18 === null && (
              <div id="partilhar-motivo" role="status" data-testid="partilhar-motivo" className="flex items-center justify-between gap-3 border-b border-border bg-primary/5 px-4 py-2 text-sm">
                <span>Para partilhares, responde primeiro: «Este conteúdo é +18?»</span>
                <button type="button" className="min-h-11 shrink-0 px-2 font-semibold text-primary underline" data-testid="partilhar-motivo-ir"
                  onClick={() => document.getElementById('escolha-mais18')?.scrollIntoView({ block: 'center', behavior: 'smooth' })}>Responder</button>
              </div>
            )}

            {/* ══════════════ STEP: SELECT ══════════════ */}
            {step === 'select' && (
              <div className="p-6 flex flex-col gap-4">
                {/* Drop Zone */}
                <div
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={cn(
                    'relative flex flex-col items-center justify-center gap-4 rounded-2xl border-2 border-dashed cursor-pointer transition-all py-12 px-6 text-center',
                    isDragging ? 'border-primary bg-primary/10 scale-[0.99]' : 'border-border hover:border-primary/50 hover:bg-secondary/50'
                  )}
                >
                  <input ref={fileInputRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={handleFileInput} />
                  <div className="flex items-center gap-3">
                    <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center">
                      <ImagePlus className="w-8 h-8 text-primary" strokeWidth={1.5} />
                    </div>
                    <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center">
                      <Film className="w-8 h-8 text-primary" strokeWidth={1.5} />
                    </div>
                  </div>
                  <div>
                    <p className="text-lg font-semibold text-foreground mb-1">Arrasta as tuas fotos e vídeos</p>
                    <p className="text-sm text-muted-foreground">Vídeos curtos ou longos em MP4, MOV, WEBP</p>
                  </div>
                  <Button type="button" className="bg-primary hover:bg-primary/90 text-white rounded-xl h-10 px-6 font-semibold gap-2 pointer-events-none">
                    <Upload className="w-4 h-4" /> Selecionar ficheiros
                  </Button>
                  <p className="text-xs text-muted-foreground max-w-sm" data-testid="formatos-recomendados">
                    Formatos recomendados: 1:1 e 4:5 (Instagram), 16:9 e 1:1 (X), 9:16 (TikTok). A publicação aparece no feed com a proporção original, sem cortes.
                  </p>
                  <div className="flex items-center gap-4 text-xs text-muted-foreground">
                    <span>JPG · PNG · WEBP · MP4 · MOV</span>
                    <span>·</span>
                    <span>Máx. {MAX_SIZE_MB}MB</span>
                    <span>·</span>
                    <span>Até {MAX_FILES} ficheiros</span>
                  </div>
                  {isDragging && (
                    <div className="absolute inset-0 rounded-2xl bg-primary/5 flex items-center justify-center pointer-events-none">
                      <p className="text-primary font-bold text-lg">Larga aqui!</p>
                    </div>
                  )}
                </div>

                {/* Divider */}
                <div className="flex items-center gap-3">
                  <div className="flex-1 h-px bg-border" />
                  <span className="text-xs text-muted-foreground font-medium">ou</span>
                  <div className="flex-1 h-px bg-border" />
                </div>

                {/* Text Post Option */}
                <button
                  onClick={() => setStep('texto')}
                  className="flex items-center gap-4 p-4 rounded-2xl border border-border hover:border-primary/50 hover:bg-secondary/50 transition-all text-left group"
                >
                  <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center shrink-0 group-hover:bg-primary/20 transition-colors">
                    <Type className="w-6 h-6 text-primary" strokeWidth={1.5} />
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-foreground">Publicação de texto</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Partilha um pensamento, opinião ou actualização — sem imagens</p>
                  </div>
                </button>

                {/* Enquete Option */}
                <button
                  onClick={() => setStep('enquete')}
                  data-testid="criar-enquete"
                  className="flex items-center gap-4 p-4 rounded-2xl border border-border hover:border-primary/50 hover:bg-secondary/50 transition-all text-left group"
                >
                  <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center shrink-0 group-hover:bg-primary/20 transition-colors">
                    <BarChart2 className="w-6 h-6 text-primary" strokeWidth={1.5} />
                  </div>
                  <div>
                    <p className="font-semibold text-sm text-foreground">Enquete</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Faz uma pergunta com 2 a 4 opções para votarem</p>
                  </div>
                </button>

                {/* If already has some files */}
                {mediaFiles.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      Ficheiros selecionados ({mediaFiles.length}/{MAX_FILES})
                    </p>
                    <div className="flex gap-2 flex-wrap">
                      {mediaFiles.map((m, idx) => (
                        <div key={idx} className="relative w-20 h-20 rounded-xl overflow-hidden bg-secondary border border-border shrink-0 group">
                          {m.tipo === 'video'
                            ? <video src={m.previewUrl} className="w-full h-full object-cover" />
                            : <img src={m.previewUrl} alt="" className="w-full h-full object-cover" />
                          }
                          {m.tipo === 'video' && (
                            <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                              <Film className="w-5 h-5 text-white drop-shadow" />
                            </div>
                          )}
                          <button onClick={e => { e.stopPropagation(); removeFile(idx); }} className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/70 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                            <X className="w-3 h-3 text-white" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <Button className="bg-primary hover:bg-primary/90 text-white rounded-xl h-10 font-semibold" onClick={() => setStep('preview')}>
                      Ver pré-visualização
                    </Button>
                  </div>
                )}
              </div>
            )}

            {/* ══════════════ STEP: ENQUETE ══════════════ */}
            {step === 'enquete' && <FormularioEnquete aPublicar={isCreatingPost} onPublicar={handleSubmitEnquete} />}

            {/* ══════════════ STEP: TEXTO ══════════════ */}
            {step === 'texto' && (
              <div className="flex flex-col">
                <div className="p-4 sm:p-5 flex flex-col gap-4 min-h-[320px]">
                  <Textarea
                    ref={textoRef}
                    placeholder="O que está a acontecer?"
                    value={textoConteudo}
                    onChange={e => setTextoConteudo(e.target.value.slice(0, MAX_TEXTO))}
                    className="bg-transparent border-none shadow-none resize-none text-lg font-medium placeholder:text-muted-foreground dark:placeholder:text-muted-foreground/60 focus-visible:ring-0 p-0 min-h-[180px]"
                    maxLength={MAX_TEXTO}
                  />

                  {/* Toolbar */}
                  <div className="flex items-center gap-3 text-muted-foreground border-t border-border pt-3">
                    <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground transition-colors" title="Emoji" aria-label="Emoji"><Smile className="w-5 h-5" /></button>
                    <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground transition-colors" title="Mencionar" aria-label="Mencionar"><AtSign className="w-5 h-5" /></button>
                    <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground transition-colors" title="Hashtag" aria-label="Hashtag"><Hash className="w-5 h-5" /></button>
                    <div className="flex-1" />
                    {/* Character counter */}
                    <div className="relative w-8 h-8">
                      <svg className="w-8 h-8 -rotate-90" viewBox="0 0 32 32">
                        <circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-border" />
                        <circle
                          cx="16" cy="16" r="13" fill="none"
                          stroke="currentColor" strokeWidth="2.5"
                          strokeDasharray={`${2 * Math.PI * 13}`}
                          strokeDashoffset={`${2 * Math.PI * 13 * (1 - textoConteudo.length / MAX_TEXTO)}`}
                          className={textoRemaining <= 20 ? 'text-destructive' : textoRemaining <= 100 ? 'text-yellow-700 dark:text-yellow-500' : 'text-primary'}
                          strokeLinecap="round"
                        />
                      </svg>
                      {textoRemaining <= 100 && (
                        <span className={cn('absolute inset-0 flex items-center justify-center text-[9px] font-bold', textoRemaining <= 20 ? 'text-destructive' : 'text-muted-foreground')}>
                          {textoRemaining}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Options */}
                <div className="border-t border-border p-4 sm:p-5 flex flex-col gap-4 bg-secondary/20">
                  <div className="flex items-center gap-3">
                    <MapPin className="w-4 h-4 text-muted-foreground shrink-0" />
                    <Input
                      placeholder="Localização (opcional)"
                      value={textoLocalizacao}
                      onChange={e => setTextoLocalizacao(e.target.value)}
                      className="bg-transparent border-none shadow-none p-0 text-sm focus-visible:ring-0 placeholder:text-muted-foreground dark:placeholder:text-muted-foreground/60 h-auto"
                    />
                  </div>

                  {/* Audience */}
                  <div className="flex flex-col gap-2">
                    <Label className="text-xs text-muted-foreground uppercase tracking-wide">Audiência</Label>
                    <div className="grid grid-cols-3 gap-2">
                      {([
                        { value: 'todos', label: 'Todos' },
                        { value: 'seguidores', label: 'Seguidores' },
                        { value: 'subscritores', label: 'Subscritores' },
                      ] as const).map(opt => (
                        <button
                          key={opt.value}
                          onClick={() => { setTextoAudiencia(opt.value); setTextoExclusivo(opt.value === 'subscritores'); }}
                          className={cn(
                            'py-2 px-3 rounded-xl text-xs font-semibold border transition-all',
                            textoAudiencia === opt.value ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card text-muted-foreground hover:border-primary/40'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Exclusive */}
                  <label className="flex min-h-11 cursor-pointer items-center justify-between" data-testid="linha-exclusivo-texto">
                    <div className="flex items-center gap-2.5">
                      <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center">
                        <Lock className="w-3.5 h-3.5 text-primary" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">Conteúdo exclusivo</p>
                        <p className="text-xs text-muted-foreground">Apenas subscritores ativos</p>
                      </div>
                    </div>
                    <Switch
                      checked={textoExclusivo}
                      onCheckedChange={v => { setTextoExclusivo(v); setTextoAudiencia(v ? 'subscritores' : 'todos'); }}
                    />
                  </label>

                  {textoExclusivo && (
                    <div className="flex flex-col gap-1.5">
                      <Label className="text-xs text-muted-foreground uppercase tracking-wide">Preço de desbloqueio (Kz) — opcional</Label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">Kz</span>
                        <Input
                          type="number" placeholder="ex: 990" min={0} step={100}
                          value={textoPreco} onChange={e => setTextoPreco(e.target.value)}
                          className="bg-secondary/50 border-border text-sm rounded-xl pl-10"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ══════════════ STEP: PREVIEW ══════════════ */}
            {step === 'preview' && (
              <div className="flex flex-col">
                <p className="px-4 py-2 text-xs text-muted-foreground border-b border-border" data-testid="previsao-feed">
                  Assim aparece no feed: com a proporção original, sem cortes.
                </p>
                <div className="relative w-full bg-black aspect-square flex items-center justify-center overflow-hidden">
                  <AnimatePresence mode="wait">
                    {current && (
                      <motion.div key={currentIndex} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} className="w-full h-full flex items-center justify-center">
                        {current.tipo === 'video'
                          ? <video ref={videoRef} src={current.previewUrl} className="max-w-full max-h-full object-contain" controls autoPlay loop muted />
                          : <img src={current.previewUrl} alt="Preview" className="max-w-full max-h-full object-contain" />
                        }
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {mediaFiles.length > 1 && (
                    <>
                      <button onClick={() => setCurrentIndex(i => Math.max(0, i - 1))} disabled={currentIndex === 0} className="absolute left-3 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/60 flex items-center justify-center disabled:opacity-0 hover:bg-black/80 transition-all z-10">
                        <ChevronLeft className="w-5 h-5 text-white" />
                      </button>
                      <button onClick={() => setCurrentIndex(i => Math.min(mediaFiles.length - 1, i + 1))} disabled={currentIndex === mediaFiles.length - 1} className="absolute right-3 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/60 flex items-center justify-center disabled:opacity-0 hover:bg-black/80 transition-all z-10">
                        <ChevronRight className="w-5 h-5 text-white" />
                      </button>
                      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex gap-1.5 z-10">
                        {mediaFiles.map((_, i) => (
                          <button key={i} onClick={() => setCurrentIndex(i)} className={cn('w-1.5 h-1.5 rounded-full transition-all', i === currentIndex ? 'bg-primary w-4' : 'bg-white/60')} />
                        ))}
                      </div>
                      <div className="absolute top-3 right-3 bg-black/60 backdrop-blur-sm rounded-full px-2.5 py-1 flex items-center gap-1.5 z-10">
                        <Layers className="w-3.5 h-3.5 text-white" />
                        <span className="text-xs text-white font-semibold">{currentIndex + 1}/{mediaFiles.length}</span>
                      </div>
                    </>
                  )}

                  {current?.tipo === 'video' && (
                    <div className="absolute top-3 left-3 bg-black/70 backdrop-blur-md rounded-full px-3 py-1 flex items-center gap-2 z-10 border border-white/10 shadow-lg">
                      <Film className="w-3.5 h-3.5 text-yellow-400" />
                      <span className="text-xs text-white font-semibold">
                        {current.duration ? formatDuration(current.duration) : 'Vídeo'}
                      </span>
                      {isLongVideo(current) && (
                        <span className="bg-yellow-500 text-black font-extrabold text-[10px] px-1.5 py-0.5 rounded-full">
                          Longo
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {mediaFiles.length > 1 && (
                  <div className="flex gap-1.5 p-3 overflow-x-auto border-t border-border bg-card">
                    {mediaFiles.map((m, idx) => (
                      <div key={idx} className="relative group shrink-0">
                        <button onClick={() => setCurrentIndex(idx)} className={cn('w-14 h-14 rounded-lg overflow-hidden border-2 transition-all', idx === currentIndex ? 'border-primary scale-105' : 'border-transparent opacity-70 hover:opacity-100')}>
                          {m.tipo === 'video' ? <video src={m.previewUrl} className="w-full h-full object-cover" /> : <img src={m.previewUrl} alt="" className="w-full h-full object-cover" />}
                          {m.tipo === 'video' && <div className="absolute inset-0 flex items-center justify-center bg-black/30"><Film className="w-3.5 h-3.5 text-white" /></div>}
                        </button>
                        <button onClick={() => removeFile(idx)} className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-destructive flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity z-10 shadow">
                          <X className="w-2.5 h-2.5 text-white" />
                        </button>
                      </div>
                    ))}
                    {mediaFiles.length < MAX_FILES && (
                      <button onClick={() => fileInputRef.current?.click()} className="w-14 h-14 rounded-lg border-2 border-dashed border-border flex items-center justify-center shrink-0 hover:border-primary/50 hover:bg-secondary/50 transition-colors">
                        <input ref={fileInputRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={handleFileInput} />
                        <ImagePlus className="w-5 h-5 text-muted-foreground" />
                      </button>
                    )}
                  </div>
                )}

                {/* Video Info Strip */}
                <div className="px-4 py-2.5 border-t border-border bg-secondary/30 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>{formatFileSize(mediaFiles.reduce((s, m) => s + m.file.size, 0))} total</span>
                    {current?.tipo === 'video' && current.duration && (
                      <>
                        <span>•</span>
                        <span className="text-foreground font-medium flex items-center gap-1">
                          <Clock className="w-3 h-3 text-yellow-700 dark:text-yellow-400" /> Duração: {formatDuration(current.duration)}
                        </span>
                      </>
                    )}
                  </div>

                </div>
              </div>
            )}

            {/* ══════════════ STEP: DETAILS ══════════════ */}
            {step === 'details' && (
              <div className="flex flex-col sm:flex-row min-h-0 max-h-[calc(100dvh-4.5rem)] overflow-y-auto sm:max-h-[80vh] sm:overflow-hidden">
                <div className="sm:w-[380px] bg-black flex-shrink-0 flex flex-col items-center justify-center aspect-square sm:aspect-auto relative">
                  {current && (
                    <>
                      {current.tipo === 'video'
                        ? <video src={current.previewUrl} className="max-w-full max-h-full object-contain w-full" controls loop muted />
                        : <img src={current.previewUrl} alt="Preview" className="max-w-full max-h-full object-contain w-full" />
                      }
                      {mediaFiles.length > 1 && (
                        <>
                          <button onClick={() => setCurrentIndex(i => Math.max(0, i - 1))} disabled={currentIndex === 0} className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/60 flex items-center justify-center disabled:opacity-0">
                            <ChevronLeft className="w-5 h-5 text-white" />
                          </button>
                          <button onClick={() => setCurrentIndex(i => Math.min(mediaFiles.length - 1, i + 1))} disabled={currentIndex === mediaFiles.length - 1} className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/60 flex items-center justify-center disabled:opacity-0">
                            <ChevronRight className="w-5 h-5 text-white" />
                          </button>
                          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex gap-1">
                            {mediaFiles.map((_, i) => (
                              <div key={i} className={cn('h-1.5 rounded-full transition-all', i === currentIndex ? 'w-4 bg-primary' : 'w-1.5 bg-white/60')} />
                            ))}
                          </div>
                        </>
                      )}
                    </>
                  )}
                </div>

                <div className="flex-1 min-h-0 p-4 sm:p-5 flex flex-col gap-4 min-w-0">
                  {/* Long video notification card */}
                  {hasLongVideo && (
                    <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-xl p-3 flex items-start gap-3">
                      <div className="w-8 h-8 rounded-lg bg-yellow-500/20 flex items-center justify-center shrink-0 mt-0.5">
                        <Film className="w-4 h-4 text-yellow-700 dark:text-yellow-400" />
                      </div>
                      <div className="text-xs">
                        <p className="font-bold text-foreground flex items-center gap-1.5">
                          Vídeo longo detetado
                          <span className="bg-yellow-500/20 text-yellow-700 dark:text-yellow-400 px-1.5 py-0.2 rounded font-mono text-[10px]">
                            {mainVideo?.duration ? formatDuration(mainVideo.duration) : ''}
                          </span>
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-muted-foreground uppercase tracking-wide">Legenda</Label>
                    <Textarea
                      placeholder="Escreve uma legenda, adiciona hashtags ou menciona pessoas…"
                      value={legenda} onChange={e => setLegenda(e.target.value)}
                      className="bg-secondary/50 border-border resize-none text-sm min-h-[90px] rounded-xl" maxLength={2200}
                    />
                    <div className="flex items-center justify-between">
                      <div className="-ml-3 flex text-muted-foreground">
                        <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground transition-colors" title="Emoji" aria-label="Emoji"><Smile className="w-4 h-4" /></button>
                        <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground transition-colors" title="Mencionar" aria-label="Mencionar"><AtSign className="w-4 h-4" /></button>
                        <button type="button" className="flex h-11 w-11 items-center justify-center hover:text-foreground transition-colors" title="Hashtag" aria-label="Hashtag"><Hash className="w-4 h-4" /></button>
                      </div>
                      <span className={cn('text-xs', charCount > 2000 ? 'text-destructive' : 'text-muted-foreground')}>{charCount}/2200</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5" /> Localização
                    </Label>
                    <Input placeholder="Luanda, Angola" value={localizacao} onChange={e => setLocalizacao(e.target.value)} className="bg-secondary/50 border-border text-sm rounded-xl" />
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label className="text-xs text-muted-foreground uppercase tracking-wide">Audiência</Label>
                    <div className="grid grid-cols-3 gap-2">
                      {([{ value: 'todos', label: 'Todos' }, { value: 'seguidores', label: 'Seguidores' }, { value: 'subscritores', label: 'Subscritores' }] as const).map(opt => (
                        <button key={opt.value} onClick={() => { setAudiencia(opt.value); if (opt.value === 'subscritores') setExclusivo(true); else setExclusivo(false); }}
                          className={cn('min-h-11 py-2 px-3 rounded-xl text-xs font-semibold border transition-all', audiencia === opt.value ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-secondary/50 text-muted-foreground hover:border-primary/40')}>
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div id="escolha-mais18"><SeletorMais18 valor={mais18} onChange={setMais18} disabled={isCreatingPost} className="py-3 border-t border-border" /></div>

                  <label className="flex min-h-11 cursor-pointer items-center justify-between py-3 border-t border-border" data-testid="linha-exclusivo">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center"><Lock className="w-4 h-4 text-primary" /></div>
                      <div>
                        <p className="text-sm font-semibold">Conteúdo exclusivo</p>
                        <p className="text-xs text-muted-foreground">Apenas subscritores ativos</p>
                      </div>
                    </div>
                    <Switch checked={exclusivo} onCheckedChange={v => { setExclusivo(v); if (v) setAudiencia('subscritores'); else setAudiencia('todos'); }} />
                  </label>

                  {exclusivo && (
                    <div className="flex flex-col gap-1.5">
                      <Label className="text-xs text-muted-foreground uppercase tracking-wide">Preço de desbloqueio (Kz) — opcional</Label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">Kz</span>
                        <Input type="number" placeholder="ex: 2990" min={0} step={100} value={preco} onChange={e => setPreco(e.target.value)} className="bg-secondary/50 border-border text-sm rounded-xl pl-10" />
                      </div>
                      <p className="text-xs text-muted-foreground">Deixa vazio para mostrar apenas a subscritores ativos</p>
                    </div>
                  )}

                  <div className="mt-auto pt-3 border-t border-border">
                    <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                      <span className="bg-secondary rounded-full px-2.5 py-1">{mediaFiles.length} {mediaFiles.length === 1 ? 'ficheiro' : 'ficheiros'}</span>
                      {hasVideo && (
                        <span className="bg-yellow-500/10 text-yellow-700 dark:text-yellow-400 border border-yellow-500/20 rounded-full px-2.5 py-1 flex items-center gap-1 font-medium">
                          <Film className="w-3 h-3" /> Vídeo {mainVideo?.duration ? `(${formatDuration(mainVideo.duration)})` : ''}
                        </span>
                      )}
                      {exclusivo && <span className="bg-primary/10 text-primary rounded-full px-2.5 py-1 flex items-center gap-1"><Lock className="w-3 h-3" /> Exclusivo{preco && ` · ${Number(preco).toLocaleString('pt-PT')} Kz`}</span>}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </DialogContent>

      <MobileDataWarningDialog
        open={showDataWarning}
        fileSizeBytes={largeVideoSizeBytes}
        onConfirm={() => {
          setShowDataWarning(false);
          setDataWarningConfirmed(true);
          handleSubmit(true);
        }}
        onCancel={() => {
          setShowDataWarning(false);
        }}
      />
    </Dialog>
  );
}
