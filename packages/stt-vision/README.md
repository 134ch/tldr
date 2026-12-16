# `@134ch/tldr-stt-vision`

Provider-agnostic multimodal adapter contracts for **TLDR** Lock Cards.

- **Push-to-Talk ASR:** In-memory audio transcription (`purgeEphemeralBuffer` zeros `Uint8Array` frames immediately after transcription; zero disk persistence).
- **Screenshot Paste/Drop (Vision VLM):** Scoped image inspection bounded strictly to the active `LockEnvelope`.
