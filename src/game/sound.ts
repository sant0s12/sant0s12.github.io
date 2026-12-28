/** Short tunes. Nothing in the game makes a sound except for things that players made. */
import type { Voice } from './things.ts';

const KEY = 'play-sound';
const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NOTE_TIME = 0.14;

let context: AudioContext | null = null;
let on = true;
try {
  on = localStorage.getItem(KEY) !== 'off';
} catch {
  // Not allowed to remember anything
}

/** Phones only allow sound that starts with a touch. */
export function allowSound() {
  if (!on || typeof AudioContext === 'undefined') return;
  context ??= new AudioContext();
  if (context.state === 'suspended') void context.resume();
}

export const soundOn = () => on;
export function setSound(wanted: boolean) {
  on = wanted;
  localStorage.setItem(KEY, on ? 'on' : 'off');
  if (on) allowSound();
}

const pitch = (note: string) => {
  const [, letter, sign, octave] = /^([A-G])([#b]?)(\d)$/.exec(note)!;
  return 440 * 2 ** ((STEPS[letter] + (sign === '#' ? 1 : sign === 'b' ? -1 : 0) + (Number(octave) + 1) * 12 - 69) / 12);
};

/** `volume` is from 0 to 1. */
export function play(notes: string, voice: Voice, volume: number) {
  if (!on || !context || context.state !== 'running' || volume <= 0) return;
  const start = context.currentTime + 0.01;
  notes.split(' ').forEach((note, i) => {
    if (note === '-') return;
    const at = start + i * NOTE_TIME;
    const gain = context!.createGain();
    const tone = context!.createOscillator();
    const drum = voice === 'drum';
    tone.type = drum ? 'sine' : voice;
    tone.frequency.setValueAtTime(pitch(note), at);
    if (drum) tone.frequency.exponentialRampToValueAtTime(30, at + 0.12);
    // Rough voices sound louder.
    const loud = volume * (voice === 'square' || voice === 'sawtooth' ? 0.045 : 0.13);
    const long = drum ? 0.16 : 0.38;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(loud, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + long);
    tone.connect(gain).connect(context!.destination);
    tone.start(at);
    tone.stop(at + long + 0.02);
  });
}
