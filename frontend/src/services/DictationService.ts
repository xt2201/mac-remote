/** Safe Web Speech API dictation wrapper with explicit fallback messaging for iOS PWA. */

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

export interface DictationCallbacks {
  onResult: (text: string) => void;
  onError: (hint: string) => void;
  onStateChange: (listening: boolean) => void;
  onUnsupported: () => void;
}

export class DictationService {
  private recognition: SpeechRecognitionInstance | null = null;
  private listening = false;

  isListening(): boolean {
    return this.listening;
  }

  toggle(callbacks: DictationCallbacks): void {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!Ctor) {
      callbacks.onUnsupported();
      return;
    }

    if (this.listening && this.recognition) {
      this.recognition.stop();
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = "vi-VN";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      this.recognition = rec;
      this.listening = true;
      callbacks.onStateChange(true);

      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript?.trim() ?? "";
        if (transcript) callbacks.onResult(transcript);
      };
      rec.onerror = (ev) => {
        const blocked = ev.error === "not-allowed" || ev.error === "service-not-allowed";
        callbacks.onError(
          blocked
            ? "Safari chặn micro — hãy dùng nút micro trên bàn phím iOS"
            : "Dùng nút micro trên bàn phím iOS để đọc",
        );
      };
      rec.onend = () => {
        this.listening = false;
        this.recognition = null;
        callbacks.onStateChange(false);
      };
      rec.start();
    } catch (err) {
      console.warn("[dictation] Failed to start:", (err as Error)?.name ?? "unknown");
      this.listening = false;
      this.recognition = null;
      callbacks.onStateChange(false);
      callbacks.onUnsupported();
    }
  }

  stop(): void {
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch (err) {
        console.warn("[dictation] Stop error:", (err as Error)?.name ?? "unknown");
      }
      this.recognition = null;
    }
    this.listening = false;
  }
}
