import type { APIContext } from "astro";
import text from "@/game/open-player.py?raw";
import { publish } from "@/game/publish";

export const GET = (context: APIContext) => publish(text, "text/x-python", context);
