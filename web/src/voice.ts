/**
 * Voice in and out with the browser's Web Speech API (bonus). Recognition uses
 * en-IN by default (handles Indian English and most Hinglish), hi-IN optional.
 * Nothing leaves the browser except what the browser's speech service does.
 */

type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: any) => void) | null;
  onerror: ((e: any) => void) | null;
  onend: (() => void) | null;
};

export function speechSupported(): boolean {
  return typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);
}

export function listen(
  lang: string,
  handlers: { onInterim: (t: string) => void; onFinal: (t: string) => void; onEnd: () => void; onError: (msg: string) => void },
): () => void {
  const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!Ctor) {
    handlers.onError("Voice input isn't supported in this browser. Try Chrome or Edge.");
    return () => undefined;
  }
  const rec: Recognition = new Ctor();
  rec.lang = lang;
  rec.interimResults = true;
  rec.continuous = false;
  rec.onresult = (e: any) => {
    let interim = "";
    let final = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) final += t;
      else interim += t;
    }
    if (interim) handlers.onInterim(interim);
    if (final) handlers.onFinal(final.trim());
  };
  rec.onerror = (e: any) => handlers.onError(e.error === "not-allowed" ? "Microphone permission was denied." : `Voice error: ${e.error}`);
  rec.onend = handlers.onEnd;
  rec.start();
  return () => rec.stop();
}

export function speak(text: string, lang = "en-IN") {
  if (!("speechSynthesis" in window)) return;
  const clean = text.replace(/[*_`#>]/g, "").replace(/₹/g, "rupees ").slice(0, 600);
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = lang;
  const voice = window.speechSynthesis.getVoices().find((v) => v.lang === lang) ?? window.speechSynthesis.getVoices().find((v) => v.lang.startsWith("en-IN"));
  if (voice) u.voice = voice;
  u.rate = 1.02;
  window.speechSynthesis.speak(u);
}
