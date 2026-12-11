/**
 * Synthèse vocale du navigateur (Web Speech API), utilisée par le simulateur quand aucune
 * annonce audio n'est associée. Fonctionne hors ligne avec les voix installées sur l'appareil ;
 * seules les voix françaises sont utilisées. Les langues nationales nécessitent des annonces enregistrées.
 */

export function speechAvailable() {
  return typeof globalThis.speechSynthesis !== "undefined" &&
    typeof globalThis.SpeechSynthesisUtterance !== "undefined";
}

function frenchVoice() {
  const voices = globalThis.speechSynthesis.getVoices();
  return voices.find((voice) => voice.lang === "fr-FR") ??
    voices.find((voice) => voice.lang?.toLowerCase().startsWith("fr")) ??
    null;
}

/** Lit `text` en français. `onEnd` est appelé à la fin, en cas d'erreur ou si la synthèse est indisponible. */
export function speak(text, onEnd = () => {}) {
  if (!speechAvailable() || !text) {
    onEnd();
    return;
  }
  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "fr-FR";
  utterance.rate = 0.95;
  const voice = frenchVoice();
  if (voice) utterance.voice = voice;
  let done = false;
  // Filet de sécurité : certains navigateurs sans voix installée ne signalent jamais la fin.
  const fallback = setTimeout(() => finish(), Math.max(3000, text.length * 90));
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(fallback);
    onEnd();
  };
  utterance.onend = finish;
  utterance.onerror = finish;
  globalThis.speechSynthesis.speak(utterance);
}

export function stopSpeaking() {
  if (speechAvailable()) globalThis.speechSynthesis.cancel();
}

/** « 08:00 » → « 8 heures », « 16:30 » → « 16 heures 30 ». */
export function spokenTime(value) {
  const [hours, minutes] = String(value).split(":").map(Number);
  return minutes ? `${hours} heures ${minutes}` : `${hours} heures`;
}
