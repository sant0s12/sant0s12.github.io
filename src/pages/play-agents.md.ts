import type { APIContext } from "astro";
import text from "@/game/agent-guide.md?raw";
import { publish } from "@/game/publish";

export const GET = (context: APIContext) => publish(text, "text/markdown", context);
