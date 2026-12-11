/**
 * Tonalités DTMF du clavier téléphonique (fréquences normalisées UIT-T Q.23),
 * générées par le navigateur (Web Audio). Aucun fichier son n'est chargé.
 */

const ROWS = { 1: 697, 2: 697, 3: 697, 4: 770, 5: 770, 6: 770, 7: 852, 8: 852, 9: 852, "*": 941, 0: 941, "#": 941 };
const COLUMNS = { 1: 1209, 4: 1209, 7: 1209, "*": 1209, 2: 1336, 5: 1336, 8: 1336, 0: 1336, 3: 1477, 6: 1477, 9: 1477, "#": 1477 };

export const KEYPAD = Object.freeze([
  ["1", ""], ["2", "ABC"], ["3", "DEF"],
  ["4", "GHI"], ["5", "JKL"], ["6", "MNO"],
  ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"],
  ["*", ""], ["0", "+"], ["#", ""],
]);

let context = null;

function audioContext() {
  const AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!AudioContextClass) return null;
  context ??= new AudioContextClass();
  if (context.state === "suspended") void context.resume();
  return context;
}

export function dtmfFrequencies(key) {
  const row = ROWS[key];
  const column = COLUMNS[key];
  return row && column ? [row, column] : null;
}

/** Joue la tonalité d'une touche pendant `duration` ms. */
export function playDtmf(key, duration = 140) {
  const frequencies = dtmfFrequencies(key);
  const ctx = frequencies ? audioContext() : null;
  if (!ctx) return;
  const now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(0.08, now + 0.01);
  gain.gain.setValueAtTime(0.08, now + duration / 1000 - 0.02);
  gain.gain.linearRampToValueAtTime(0, now + duration / 1000);
  gain.connect(ctx.destination);
  for (const frequency of frequencies) {
    const oscillator = ctx.createOscillator();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    oscillator.connect(gain);
    oscillator.start(now);
    oscillator.stop(now + duration / 1000 + 0.02);
  }
}
