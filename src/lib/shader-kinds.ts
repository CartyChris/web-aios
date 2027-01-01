/* Which wallpapers are drawn by a shader. The shaders themselves (lib/wallpaper-shaders.ts) are fetched
   only when one of these is chosen: they were 6 KB of every start. PURE. */

export const SHADER_KINDS: ReadonlySet<string> = new Set(["borealis", "chrome", "nebula", "biolume", "silk", "contours", "horizon", "ink"]);
export const isShaderWallpaper = (id: string): boolean => SHADER_KINDS.has(id);
