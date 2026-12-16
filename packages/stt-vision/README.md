# `@134ch/tldr-stt-vision`

Zero-retention Push-to-Talk Speech-to-Text and Screenshot Vision inspection engines for **TLDR** Lock Cards.

- Zero external npm dependencies (runs natively on Node 22 using built-in `node:crypto` and Web `fetch` / `FormData`).
- **Buffer Integrity & Zeroing (`purgeEphemeralBuffer`, `sha256Hex`)**: computes SHA-256 digests and deterministically zero-fills media `Uint8Array` buffers in place.
- **Push-to-Talk ASR (`EphemeralSttEngine`)**: implements `SpeechToTextProvider`, parses WAV/RIFF header duration/sample-rate metadata or delegates to an optional HTTP ASR `endpointUrl`, and ALWAYS zero-fills `frame.buffer` inside `finally {}`.
- **Screenshot Vision (`EphemeralVisionEngine`)**: implements `VisionInspectProvider`, verifies/computes `sha256Hex`, parses PNG (`IHDR`), JPEG, and WebP header dimensions or delegates to an optional VLM `endpointUrl`, scopes output strictly to `request.lockId`, and ALWAYS zero-fills `request.imageBytes` inside `finally {}`.

## Exports

- Types: `EphemeralAudioFrame`, `TranscriptResult`, `ScreenshotInspectionRequest`, `ScreenshotInspectionResult`, `SpeechToTextProvider`, `VisionInspectProvider`, `EphemeralSttOptions`, `EphemeralVisionOptions`
- Functions & Classes: `purgeEphemeralBuffer`, `sha256Hex`, `EphemeralSttEngine`, `EphemeralVisionEngine`

## Test

```bash
node --test packages/stt-vision/test/stt-vision.test.ts
```
