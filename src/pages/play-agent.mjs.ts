import { build } from "esbuild";

/** The game as one file that agents run with Node. Not minified, so they can read it first. */
export const GET = async () => {
  const { outputFiles } = await build({
    entryPoints: ["src/game/terminal/main.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node22",
    charset: "utf8",
    legalComments: "inline",
    define: {
      "import.meta.env.BASE_URL": JSON.stringify(import.meta.env.BASE_URL),
      "import.meta.env.SITE": JSON.stringify(import.meta.env.SITE ?? "http://localhost:4321"),
    },
    plugins: [
      {
        name: "raw",
        setup({ onResolve, onLoad }) {
          onResolve({ filter: /\?raw$/ }, ({ path, resolveDir }) => ({
            path: new URL(path.replace(/\?raw$/, ""), `file://${resolveDir}/`).pathname,
            namespace: "raw",
          }));
          onLoad({ filter: /.*/, namespace: "raw" }, async ({ path }) => ({
            contents: await import("node:fs/promises").then(({ readFile }) => readFile(path, "utf8")),
            loader: "text",
          }));
        },
      },
    ],
  });
  return new Response(outputFiles[0].text, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
};
