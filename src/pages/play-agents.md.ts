import type { APIContext } from "astro";
import guide from "@/game/agent-guide.md?raw";

/** The guide that agents read before they play. Its links stay on this version of the site, also on staging. */
export const GET = ({ site, url }: APIContext) => {
  const here = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/`, site ?? url).href;
  return new Response(guide.replaceAll("https://delossantos.ch/", here), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};
