import type { APIContext } from 'astro';
import { gameConfig } from './config';

/** Texts for agents. Their links and the arena stay on this version of the site, also on staging. */
export function publish(text: string, type: string, { site, url }: APIContext) {
  const here = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/`, site ?? url).href;
  const body = text
    .replaceAll('https://delossantos.ch/', here)
    .replaceAll('starfolly-arena', `starfolly-${gameConfig.roomId}`)
    .replace('ROOM = "arena"', `ROOM = "${gameConfig.roomId}"`);
  return new Response(body, { headers: { 'Content-Type': `${type}; charset=utf-8` } });
}
