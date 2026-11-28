import {
  assertZeroPiiLeak,
  maskPii,
  normalizeClinicalTranscript,
  PiiVault,
} from '../../shared/piiMasker';
import { PatientFormInput, TranscriptNormalization } from '../../shared/types';

export type SpeechCaptureStatus = 'idle' | 'recording' | 'paused' | 'stopped';

export const PEDIATRIC_MEDICAL_VOCABULARY: readonly string[] = Object.freeze([
  'seftriakson',
  'amoksisilin-klavulanat',
  'takipne',
  'retraksiyon',
  'otore',
  'kapiller dolum',
  'azitromisin',
  'sefiksim',
  'mukuslu ishal',
  'lökosit',
  'fontanel',
  'dehidratasyon',
]);

export interface MaskedDictationPayload {
  normalizedRawText: string;
  maskedText: string;
  vault: PiiVault;
  normalizations: TranscriptNormalization[];
}

/**
 * KVKK / Sıfır PII Sızıntı Kuralı:
 * Canlı dikte metni `incrementalAnalyzer.ts` veya herhangi bir uzak API'ye gönderilmeden ÖNCE
 * mutlaka bu fonksiyondan (`normalizeClinicalTranscript` -> `maskPii` -> `assertZeroPiiLeak`) geçer.
 */
export function prepareMaskedDictationForAnalyzer(
  rawDictatedText: string,
  formContext?: Partial<PatientFormInput>
): MaskedDictationPayload {
  const { normalizedText, normalizations } =
    normalizeClinicalTranscript(rawDictatedText);
  const { maskedText, vault } = maskPii(normalizedText, formContext);

  const leakCheck = assertZeroPiiLeak(maskedText, [
    formContext?.adSoyad,
    formContext?.tcKimlikNo,
    formContext?.telefon,
    formContext?.eposta,
    formContext?.adres,
    formContext?.veliAdSoyad,
  ]);

  if (!leakCheck.safe) {
    throw new Error(
      `KVKK Güvenlik Duvarı: Maskelenmemiş kişisel veri tespit edildi (${leakCheck.leaked.join(
        ', '
      )}). Analiz/ağ aktarımı durduruldu.`
    );
  }

  return {
    normalizedRawText: normalizedText,
    maskedText,
    vault,
    normalizations,
  };
}

export type ServerTranscribeTransport = (params: {
  audioBytes: Uint8Array;
  mimeType: string;
  endpointUrl: string;
}) => Promise<{ transcript: string }>;

export interface SpeechCaptureOptions {
  formContext?: Partial<PatientFormInput>;
  enableServerBackupTranscribe?: boolean;
  transcribeEndpoint?: string;
  chunkIntervalMs?: number; // varsayılan 10_000 ms (10 sn)
  customTranscribeTransport?: ServerTranscribeTransport;
  onInterimTranscript?: (interimText: string) => void;
  onFinalMaskedSegment?: (payload: MaskedDictationPayload) => void;
  onAudioLevel?: (levelPercent: number) => void;
  onElapsedSeconds?: (seconds: number) => void;
  onStatusChange?: (status: SpeechCaptureStatus) => void;
  onError?: (messageTr: string) => void;
}

export interface SpeechMemoryCleanupState {
  status: SpeechCaptureStatus;
  audioChunksIsNull: boolean;
  lastArrayBufferIsNull: boolean;
  finalBlobIsNull: boolean;
  activeStreamTracksStopped: boolean;
  persistedToBrowserStorage: false;
}

interface BrowserSpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((event: {
        resultIndex?: number;
        results: ArrayLike<{
          isFinal?: boolean;
          0: { transcript: string };
        }>;
      }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
}

async function defaultTranscribeHttpTransport(params: {
  audioBytes: Uint8Array;
  mimeType: string;
  endpointUrl: string;
}): Promise<{ transcript: string }> {
  const audioBase64 = uint8ToBase64(params.audioBytes);
  const resp = await fetch(params.endpointUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      audioBase64,
      mimeType: params.mimeType,
      vocabularyHints: PEDIATRIC_MEDICAL_VOCABULARY,
    }),
  });

  if (!resp.ok) {
    throw new Error(`Ses transkripsiyon sunucu hatası (HTTP ${resp.status})`);
  }
  const data = (await resp.json()) as { ok?: boolean; transcript?: string };
  return { transcript: data.transcript ?? '' };
}

/**
 * Çift Modlu Canlı Mikrofon Kaydı ve Türkçe Pediatrik STT Denetleyicisi:
 * 1) Birincil Mod: Web Speech API (`tr-TR`, `continuous: true`, `interimResults: true`)
 * 2) Yedek / Yüksek Doğruluk Modu: `MediaRecorder` (`audio/webm;codecs=opus` / 16kHz mono) + `/api/transcribe`
 * 3) Canlı Ses Seviyesi: Web Audio API `AnalyserNode`
 * 4) KVKK Sıfır Ham Ses Kuralı: Kayıt bittiğinde `Blob` ve `ArrayBuffer` referansları sıfırlanıp `null` atanır.
 */
export class SpeechCaptureController {
  private status: SpeechCaptureStatus = 'idle';
  private options: SpeechCaptureOptions;
  private speechRec: BrowserSpeechRecognitionLike | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyserNode: AnalyserNode | null = null;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private elapsedSeconds = 0;

  // Ham ses tamponları — kayıt durduğunda anında temizlenir ve null atanır!
  private audioChunks: Blob[] | null = null;
  private lastArrayBuffer: ArrayBuffer | null = null;
  private finalAudioBlob: Blob | null = null;
  private webSpeechProducedFinalText = false;

  constructor(options: SpeechCaptureOptions = {}) {
    this.options = options;
  }

  updateFormContext(formContext?: Partial<PatientFormInput>): void {
    this.options.formContext = formContext;
  }

  getStatus(): SpeechCaptureStatus {
    return this.status;
  }

  getElapsedSeconds(): number {
    return this.elapsedSeconds;
  }

  /**
   * Testler ve çalışma zamanı denetimi için bellek temizlik durumunu döndürür.
   */
  getMemoryCleanupState(): SpeechMemoryCleanupState {
    const tracksStopped =
      !this.mediaStream ||
      this.mediaStream.getTracks().every((t) => t.readyState === 'ended');
    return {
      status: this.status,
      audioChunksIsNull: this.audioChunks === null,
      lastArrayBufferIsNull: this.lastArrayBuffer === null,
      finalBlobIsNull: this.finalAudioBlob === null,
      activeStreamTracksStopped: tracksStopped,
      persistedToBrowserStorage: false,
    };
  }

  private setStatus(next: SpeechCaptureStatus): void {
    this.status = next;
    this.options.onStatusChange?.(next);
  }

  async start(): Promise<void> {
    if (this.status === 'recording') return;

    this.elapsedSeconds = 0;
    this.webSpeechProducedFinalText = false;
    this.audioChunks = [];
    this.setStatus('recording');

    this.startElapsedClock();
    this.startWebSpeechPrimary();
    await this.startMediaRecorderAndAnalyser();
  }

  pause(): void {
    if (this.status !== 'recording') return;
    this.setStatus('paused');
    this.stopClocks();

    try {
      this.speechRec?.stop();
    } catch {
      // yoksay
    }
    try {
      if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
        this.mediaRecorder.pause();
      }
    } catch {
      // yoksay
    }
    this.options.onAudioLevel?.(0);
  }

  resume(): void {
    if (this.status !== 'paused') return;
    this.setStatus('recording');
    this.startElapsedClock();
    this.startLevelMeterLoop();

    try {
      this.speechRec?.start();
    } catch {
      // yoksay
    }
    try {
      if (this.mediaRecorder && this.mediaRecorder.state === 'paused') {
        this.mediaRecorder.resume();
      }
    } catch {
      // yoksay
    }
  }

  /**
   * Kaydı durdurur, varsa son ses parçasını `/api/transcribe` üzerinden metne çevirir
   * ve TÜM ham ses tamponlarını (`Blob[]`, `ArrayBuffer`, `MediaStream`) anında sıfırlayıp `null` atar.
   */
  async stop(): Promise<void> {
    if (this.status === 'idle' || this.status === 'stopped') {
      this.wipeRawAudioBuffers();
      this.setStatus('stopped');
      return;
    }

    this.stopClocks();
    this.options.onInterimTranscript?.('');
    this.options.onAudioLevel?.(0);

    try {
      this.speechRec?.stop();
    } catch {
      // yoksay
    }
    this.speechRec = null;

    try {
      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          const rec = this.mediaRecorder!;
          const prevOnStop = rec.onstop;
          rec.onstop = (ev) => {
            if (typeof prevOnStop === 'function') {
              prevOnStop.call(rec, ev);
            }
            resolve();
          };
          rec.stop();
        });
      }

      // Yedek sunucu transkripsiyonu aktifse (veya Web Speech API çıktı üretmediyse) kalan parçayı gönder
      const shouldFlushToServer =
        (this.options.enableServerBackupTranscribe ?? false) ||
        (!this.webSpeechProducedFinalText &&
          Boolean(this.options.customTranscribeTransport));

      if (
        shouldFlushToServer &&
        this.audioChunks &&
        this.audioChunks.length > 0
      ) {
        const mimeType =
          this.mediaRecorder?.mimeType || 'audio/webm;codecs=opus';
        this.finalAudioBlob = new Blob(this.audioChunks, { type: mimeType });
        await this.transcribeBlobAndZeroBuffer(this.finalAudioBlob, mimeType);
      }
    } catch (err) {
      this.options.onError?.(
        err instanceof Error
          ? `Yedek ses transkripsiyon uyarısı: ${err.message}`
          : 'Ses kaydı sonlandırılırken bağlantı uyarısı oluştu.'
      );
    } finally {
      // KVKK KURALI: Her koşulda tüm ham ses tamponlarını bellekten anında temizle!
      this.wipeRawAudioBuffers();
      this.setStatus('stopped');
    }
  }

  /**
   * Test veya simülasyon için ham ses parçasını besler (`stop()` çağrıldığında silindiğini doğrulamak için).
   */
  ingestRawAudioChunkForBuffer(chunk: Blob, rawBuffer?: ArrayBuffer): void {
    if (!this.audioChunks) {
      this.audioChunks = [];
    }
    this.audioChunks.push(chunk);
    if (rawBuffer) {
      this.lastArrayBuffer = rawBuffer;
    }
  }

  private async readBlobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
    if (typeof blob.arrayBuffer === 'function') {
      const buf = await blob.arrayBuffer();
      if (buf.byteLength > 0 || !this.lastArrayBuffer) {
        return buf;
      }
    }
    if (this.lastArrayBuffer && this.lastArrayBuffer.byteLength > 0) {
      return this.lastArrayBuffer;
    }
    if (typeof FileReader !== 'undefined') {
      return await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () =>
          reject(reader.error ?? new Error('FileReader okuma hatası'));
        reader.readAsArrayBuffer(blob);
      });
    }
    return new ArrayBuffer(0);
  }

  private async transcribeBlobAndZeroBuffer(
    blob: Blob,
    mimeType: string
  ): Promise<void> {
    let arrayBuf: ArrayBuffer | null = await this.readBlobToArrayBuffer(blob);
    const prevBufferRef = this.lastArrayBuffer;
    this.lastArrayBuffer = arrayBuf;
    const view = new Uint8Array(arrayBuf);

    try {
      const transport =
        this.options.customTranscribeTransport ?? defaultTranscribeHttpTransport;
      const endpointUrl = this.options.transcribeEndpoint ?? '/api/transcribe';
      const { transcript } = await transport({
        audioBytes: view,
        mimeType,
        endpointUrl,
      });

      if (transcript && transcript.trim()) {
        const maskedPayload = prepareMaskedDictationForAnalyzer(
          transcript.trim(),
          this.options.formContext
        );
        this.options.onFinalMaskedSegment?.(maskedPayload);
      }
    } finally {
      // Ham PCM/Opus baytlarını sıfırla ve referansı kopar
      view.fill(0);
      if (prevBufferRef && prevBufferRef !== arrayBuf) {
        new Uint8Array(prevBufferRef).fill(0);
      }
      arrayBuf = null;
      this.lastArrayBuffer = null;
    }
  }

  private wipeRawAudioBuffers(): void {
    if (this.lastArrayBuffer) {
      try {
        new Uint8Array(this.lastArrayBuffer).fill(0);
      } catch {
        // yoksay
      }
    }
    this.audioChunks = null;
    this.lastArrayBuffer = null;
    this.finalAudioBlob = null;
    this.mediaRecorder = null;

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // yoksay
        }
      }
      this.mediaStream = null;
    }

    if (this.audioContext) {
      try {
        void this.audioContext.close();
      } catch {
        // yoksay
      }
      this.audioContext = null;
      this.analyserNode = null;
    }
  }

  private startElapsedClock(): void {
    this.stopElapsedClock();
    this.elapsedTimer = setInterval(() => {
      if (this.status === 'recording') {
        this.elapsedSeconds += 1;
        this.options.onElapsedSeconds?.(this.elapsedSeconds);
      }
    }, 1000);
  }

  private stopElapsedClock(): void {
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
  }

  private stopClocks(): void {
    this.stopElapsedClock();
    if (this.levelTimer) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
  }

  private startWebSpeechPrimary(): void {
    if (typeof window === 'undefined') return;
    const win = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognitionLike;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognitionLike;
    };
    const SpeechRecCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRecCtor) return;

    try {
      const rec = new SpeechRecCtor();
      rec.lang = 'tr-TR';
      rec.continuous = true;
      rec.interimResults = true;

      rec.onresult = (event) => {
        let interimCombined = '';
        const startIdx = event.resultIndex ?? 0;
        for (let i = startIdx; i < event.results.length; i++) {
          const res = event.results[i];
          const textPiece = res?.[0]?.transcript ?? '';
          if (!textPiece) continue;
          if (res.isFinal) {
            this.webSpeechProducedFinalText = true;
            try {
              const maskedPayload = prepareMaskedDictationForAnalyzer(
                textPiece,
                this.options.formContext
              );
              this.options.onFinalMaskedSegment?.(maskedPayload);
            } catch (err) {
              this.options.onError?.(
                err instanceof Error
                  ? err.message
                  : 'Maskeleme doğrulama hatası'
              );
            }
          } else {
            interimCombined += `${textPiece} `;
          }
        }
        this.options.onInterimTranscript?.(interimCombined.trim());
      };

      rec.onerror = () => {
        // Web Speech API çevrimdışı/desteklenmiyorsa MediaRecorder yedek modu devrededir
      };

      rec.start();
      this.speechRec = rec;
    } catch {
      // Tarayıcı kısıtı varsa MediaRecorder ile devam et
    }
  }

  private async startMediaRecorderAndAnalyser(): Promise<void> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      this.mediaStream = stream;

      // Web Audio API AnalyserNode ile canlı ses seviyesi göstergesi
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtxCtor) {
        this.audioContext = new AudioCtxCtor();
        const source = this.audioContext.createMediaStreamSource(stream);
        this.analyserNode = this.audioContext.createAnalyser();
        this.analyserNode.fftSize = 256;
        source.connect(this.analyserNode);
        this.startLevelMeterLoop();
      }

      // MediaRecorder (audio/webm;codecs=opus öncelikli)
      if (typeof MediaRecorder !== 'undefined') {
        const preferredMimes = [
          'audio/webm;codecs=opus',
          'audio/webm',
          'audio/ogg;codecs=opus',
        ];
        const chosenMime =
          preferredMimes.find((m) =>
            typeof MediaRecorder.isTypeSupported === 'function'
              ? MediaRecorder.isTypeSupported(m)
              : false
          ) ?? '';

        const recorder = chosenMime
          ? new MediaRecorder(stream, { mimeType: chosenMime })
          : new MediaRecorder(stream);

        const chunkIntervalMs = this.options.chunkIntervalMs ?? 10_000;
        recorder.ondataavailable = (ev: BlobEvent) => {
          if (!ev.data || ev.data.size === 0) return;
          if (this.options.enableServerBackupTranscribe) {
            // Her 10 sn'lik parçayı sunucuya gönderip belleği anında temizle
            void this.transcribeBlobAndZeroBuffer(
              ev.data,
              recorder.mimeType || 'audio/webm;codecs=opus'
            );
          } else if (this.audioChunks) {
            this.audioChunks.push(ev.data);
          }
        };

        recorder.start(chunkIntervalMs);
        this.mediaRecorder = recorder;
      }
    } catch {
      // Mikrofon izni verilmediyse kullanıcı elle veya dosya yükleyerek devam edebilir
    }
  }

  private startLevelMeterLoop(): void {
    if (!this.analyserNode) return;
    if (this.levelTimer) clearInterval(this.levelTimer);

    const bufferLength = this.analyserNode.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    this.levelTimer = setInterval(() => {
      if (!this.analyserNode || this.status !== 'recording') return;
      this.analyserNode.getByteTimeDomainData(dataArray);
      let sumSquares = 0;
      for (let i = 0; i < bufferLength; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sumSquares += normalized * normalized;
      }
      const rms = Math.sqrt(sumSquares / bufferLength);
      const levelPercent = Math.min(100, Math.round(rms * 280));
      this.options.onAudioLevel?.(levelPercent);
    }, 100);
  }
}
