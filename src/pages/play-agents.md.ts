import guide from "@/game/agent-guide.md?raw";

/** The guide that agents read before they play. */
export const GET = () => new Response(guide, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
