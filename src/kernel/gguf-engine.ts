/* The part of the GGUF engine the shell loads at startup: one door, and nothing behind it.

   useAI.ts is part of the startup graph, so everything it imports statically is downloaded
   before any window opens. The engine, the settings model, the saved settings and the driver
   (kernel/gguf-core.ts and what it imports) are therefore fetched the first time a GGUF reply
   is asked for, not at startup. The Settings screen imports gguf-core directly (it is loaded
   with the Settings app). tests/gguf-run.test.mjs walks the startup graph and fails if a
   static import ever brings the core back. */

type Prompt = typeof import("./gguf-core").promptGguf;

/** Stream a reply from the imported model, in the same shape as the other providers. */
export async function* promptGguf(...args: Parameters<Prompt>): AsyncGenerator<string> {
  const core = await import("./gguf-core");
  yield* core.promptGguf(...args);
}
