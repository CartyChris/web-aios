/** How a model is asked to write a project's files. In a file of its own because the store of the
 *  person's apps needs it at startup, and the rest of scaffold.ts (every project template) does not. */
export const FILE_FORMAT = `Return every file using this exact format, and nothing else:

=== path/to/file.ext ===
<the complete file contents>
=== another/file.ext ===
<the complete file contents>

Rules: no prose before, between or after. No markdown fences. Paths are relative with forward slashes. Write each file in full — never abbreviate with "..." or "rest unchanged".`;
