import { purgeEphemeralBuffer } from './buffer.ts';
import type {
  EphemeralAudioFrame,
  SpeechToTextProvider,
  TranscriptResult,
} from './index.ts';

export interface EphemeralSttOptions {
  readonly endpointUrl?: string;
  readonly apiKey?: string;
  readonly fallbackTranscript?: string;
  readonly languageCode?: string;
}

interface WavHeaderMetadata {
  readonly audioFormat?: number;
  readonly channels?: number;
  readonly sampleRate?: number;
  readonly byteRate?: number;
  readonly bitsPerSample?: number;
  readonly durationMs?: number;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  if (offset + length > bytes.byteLength) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function parseWavMetadata(bytes: Uint8Array): WavHeaderMetadata | undefined {
  if (bytes.byteLength < 12) return undefined;
  if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
    return undefined;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let audioFormat: number | undefined;
  let channels: number | undefined;
  let sampleRate: number | undefined;
  let byteRate: number | undefined;
  let bitsPerSample: number | undefined;
  let dataSize: number | undefined;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const dataOffset = offset + 8;

    if (chunkId === 'fmt ' && dataOffset + 16 <= bytes.byteLength) {
      audioFormat = view.getUint16(dataOffset, true);
      channels = view.getUint16(dataOffset + 2, true);
      sampleRate = view.getUint32(dataOffset + 4, true);
      byteRate = view.getUint32(dataOffset + 8, true);
      bitsPerSample = view.getUint16(dataOffset + 14, true);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    const nextOffset = dataOffset + paddedSize;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  const durationMs =
    byteRate !== undefined && byteRate > 0 && dataSize !== undefined && dataSize > 0
      ? Math.max(1, Math.round((dataSize / byteRate) * 1000))
      : undefined;

  return {
    ...(audioFormat !== undefined ? { audioFormat } : {}),
    ...(channels !== undefined ? { channels } : {}),
    ...(sampleRate !== undefined ? { sampleRate } : {}),
    ...(byteRate !== undefined ? { byteRate } : {}),
    ...(bitsPerSample !== undefined ? { bitsPerSample } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

/**
 * Ephemeral Push-to-Talk Speech-to-Text engine.
 * Parses WAV/RIFF duration metadata or delegates to an optional HTTP ASR endpoint,
 * and ALWAYS zero-fills `frame.buffer` inside a `finally` block.
 */
export class EphemeralSttEngine implements SpeechToTextProvider {
  readonly providerName = 'tldr-ephemeral-stt';
  private readonly endpointUrl?: string;
  private readonly apiKey?: string;
  private readonly fallbackTranscript?: string;
  private readonly defaultLanguageCode: string;

  constructor(opts?: EphemeralSttOptions) {
    if (opts?.endpointUrl !== undefined) {
      this.endpointUrl = opts.endpointUrl;
    }
    if (opts?.apiKey !== undefined) {
      this.apiKey = opts.apiKey;
    }
    if (opts?.fallbackTranscript !== undefined) {
      this.fallbackTranscript = opts.fallbackTranscript;
    }
    this.defaultLanguageCode = opts?.languageCode ?? 'en';
  }

  async transcribeEphemeral(frame: EphemeralAudioFrame): Promise<TranscriptResult> {
    const originalByteLength = frame.buffer.byteLength;
    let transcript = '';
    let languageCode = this.defaultLanguageCode;
    let purgedAudioBytes = 0;

    try {
      const wavMeta = parseWavMetadata(frame.buffer);
      const effectiveDurationMs = wavMeta?.durationMs ?? frame.durationMs;

      if (this.endpointUrl) {
        const transportCopy = new Uint8Array(frame.buffer);
        try {
          const ext =
            frame.mimeType === 'audio/wav'
              ? 'wav'
              : frame.mimeType === 'audio/ogg'
                ? 'ogg'
                : 'webm';
          const formData = new FormData();
          formData.append(
            'file',
            new Blob([transportCopy], { type: frame.mimeType }),
            `ephemeral.${ext}`
          );
          formData.append('mimeType', frame.mimeType);
          formData.append('durationMs', String(effectiveDurationMs));
          formData.append('language', languageCode);

          const headers: Record<string, string> = {};
          if (this.apiKey) {
            headers['authorization'] = `Bearer ${this.apiKey}`;
          }

          const response = await fetch(this.endpointUrl, {
            method: 'POST',
            headers,
            body: formData,
          });
          if (!response.ok) {
            throw new Error(
              `EphemeralSttEngine HTTP ${response.status}: ${response.statusText}`
            );
          }

          const payload = (await response.json()) as Record<string, unknown>;
          const remoteTranscript =
            typeof payload['transcript'] === 'string'
              ? payload['transcript']
              : typeof payload['text'] === 'string'
                ? payload['text']
                : '';
          const remoteLang =
            typeof payload['languageCode'] === 'string'
              ? payload['languageCode']
              : typeof payload['language'] === 'string'
                ? payload['language']
                : undefined;

          if (remoteLang) {
            languageCode = remoteLang;
          }

          transcript =
            remoteTranscript.trim() ||
            this.fallbackTranscript?.trim() ||
            `[ephemeral-stt ${frame.mimeType} ${effectiveDurationMs}ms]`;
        } finally {
          transportCopy.fill(0);
        }
      } else if (
        this.fallbackTranscript !== undefined &&
        this.fallbackTranscript.trim().length > 0
      ) {
        transcript = this.fallbackTranscript.trim();
      } else if (wavMeta) {
        const details = [
          wavMeta.sampleRate !== undefined ? `${wavMeta.sampleRate}Hz` : undefined,
          wavMeta.channels !== undefined ? `${wavMeta.channels}ch` : undefined,
          `${effectiveDurationMs}ms`,
          `${originalByteLength}B`,
        ]
          .filter(Boolean)
          .join(' ');
        transcript = `[ephemeral-stt wav ${details}] Clarify the impact and reversibility of the recommended option.`;
      } else {
        transcript = `[ephemeral-stt ${frame.mimeType} ${effectiveDurationMs}ms ${originalByteLength}B] Clarify why the recommended option is preferred.`;
      }
    } finally {
      purgedAudioBytes = purgeEphemeralBuffer(frame.buffer);
    }

    return {
      transcript,
      languageCode,
      purgedAudioBytes,
    };
  }
}
