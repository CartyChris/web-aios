/* Which office app a file belongs to, from its name alone. Apart from files.ts, which reads the
   documents and so brings the whole suite: the shell asks this at startup. PURE. */

export type OfficeApp = "writer" | "sheets" | "impress" | "draw" | "math" | "base";

export const NATIVE_EXT: Record<OfficeApp, string> = {
  writer: "wdoc", sheets: "wsheet", impress: "wslides", draw: "wdraw", math: "wmath", base: "wbase",
};

export function extOf(path: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(path);
  return m ? m[1].toLowerCase() : "";
}

/** The office app that opens a path, or null for anything else. */
export function appForPath(path: string): OfficeApp | null {
  const e = extOf(path);
  for (const [app, ext] of Object.entries(NATIVE_EXT) as Array<[OfficeApp, string]>) if (e === ext) return app;
  return null;
}
