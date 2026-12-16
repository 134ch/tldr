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

/** Zero-fills an ephemeral media buffer immediately after in-memory inference. */
export function purgeEphemeralBuffer(buffer: Uint8Array): number {
  const length = buffer.byteLength;
  buffer.fill(0);
  return length;
}
