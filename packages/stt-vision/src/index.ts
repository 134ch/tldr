export interface EphemeralAudioFrame {
  readonly mimeType: 'audio/webm' | 'audio/wav' | 'audio/ogg';
  readonly buffer: Uint8Array;
  readonly durationMs: number;
}

export interface TranscriptResult {
  readonly transcript: string;
  readonly languageCode?: string;
  readonly purgedAudioBytes: number;
}

export interface ScreenshotInspectionRequest {
  readonly lockId: string;
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly imageBytes: Uint8Array;
  readonly sha256: string;
  readonly prompt?: string;
}

export interface ScreenshotInspectionResult {
  readonly lockId: string;
  readonly sha256: string;
  readonly answer: string;
}

export interface SpeechToTextProvider {
  readonly providerName: string;
  transcribeEphemeral(frame: EphemeralAudioFrame): Promise<TranscriptResult>;
}

export interface VisionInspectProvider {
  readonly providerName: string;
  inspectScreenshot(
    request: ScreenshotInspectionRequest
  ): Promise<ScreenshotInspectionResult>;
}

export { purgeEphemeralBuffer, sha256Hex } from './buffer.ts';
export { EphemeralSttEngine } from './stt.ts';
export type { EphemeralSttOptions } from './stt.ts';
export { EphemeralVisionEngine } from './vision.ts';
export type { EphemeralVisionOptions } from './vision.ts';
