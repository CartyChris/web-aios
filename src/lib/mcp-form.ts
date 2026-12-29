/* The form for an MCP tool, from its input schema, and the typed arguments back. Pure.

   A server checks types strictly: "true" is not true and "[1]" is not a list. So each argument
   gets the control that can only produce its type, and what no control fits is typed as JSON.
   Schemas come from strangers' servers, so nothing here trusts their shape. */

export type FieldKind = "text" | "number" | "integer" | "boolean" | "choice" | "json";

export interface ToolField {
  name: string;
  kind: FieldKind;
  required: boolean;
  description?: string;
  /** "choice": what each row shows, and the value it sends. */
  options?: Array<{ label: string; value: unknown }>;
  /** "json": the type the server wants, when it says. */
  shape?: "object" | "array";
  /** What the control starts with, from the schema's default. */
  start?: string | boolean;
}

/** One control's content: text, a tick, or for "choice" the option's place in the list. */
export type RawArgs = Record<string, string | boolean | undefined>;

/** What a number box holds while its text is not a number; the browser reports such text as "". */
export const NOT_A_NUMBER = "NaN";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: unknown, k: string): unknown => (isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

/** Follow "#/$defs/X", and unwrap "X or null", the two ways generators write a plain type. */
function plain(schema: unknown, root: unknown, depth = 0): Obj {
  if (!isObj(schema) || depth > 5) return {};
  const ref = schema.$ref;
  if (typeof ref === "string" && ref.startsWith("#/")) {
    const found = ref.slice(2).split("/").reduce<unknown>((o, k) => own(o, k.replace(/~1/g, "/").replace(/~0/g, "~")), root);
    return { ...plain(found, root, depth + 1), ...schema };
  }
  const either = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null;
  if (either) {
    const real = either.filter((o) => !(isObj(o) && o.type === "null"));
    if (real.length === 1) return { ...plain(real[0], root, depth + 1), ...schema };
  }
  return schema;
}

function fieldOf(name: string, raw: unknown, root: unknown, required: boolean): ToolField {
  const s = plain(raw, root);
  const types = (Array.isArray(s.type) ? s.type : [s.type]).filter((t) => t !== "null" && t !== undefined);
  const either = Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : [];
  const values = Array.isArray(s.enum) ? s.enum
    : either.length && either.every((o) => own(o, "const") !== undefined) ? either.map((o) => own(o, "const")) : null;

  const f: ToolField = { name, kind: "text", required };
  if (typeof s.description === "string" && s.description) f.description = s.description;
  if (values?.length) {
    f.kind = "choice";
    f.options = values.map((value) => ({ value, label: typeof value === "string" ? value || "(empty)" : JSON.stringify(value) }));
  } else if (types.length === 1 && (types[0] === "boolean" || types[0] === "number" || types[0] === "integer")) f.kind = types[0];
  else if (types.length === 1 && (types[0] === "object" || types[0] === "array")) { f.kind = "json"; f.shape = types[0]; }
  else if (types.length === 0 && (isObj(s.properties) || either.some((o) => ["object", "array"].includes(String(plain(o, root).type))))) f.kind = "json";

  const d = s.default;
  if (d === undefined || d === null) return f;
  if (f.kind === "boolean") { if (typeof d === "boolean") f.start = d; }
  else if (f.kind === "choice") {
    const at = f.options!.findIndex((o) => JSON.stringify(o.value) === JSON.stringify(d));
    if (at >= 0) f.start = String(at);
  } else if (f.kind === "json") f.start = JSON.stringify(d, null, 2);
  else if (typeof d === "string" || typeof d === "number") f.start = String(d);
  return f;
}

export function toolFields(inputSchema: unknown): ToolField[] {
  const props = own(inputSchema, "properties");
  const required = own(inputSchema, "required");
  const need = new Set(Array.isArray(required) ? required : []);
  return isObj(props) ? Object.entries(props).map(([name, raw]) => fieldOf(name, raw, inputSchema, need.has(name))) : [];
}

export const startArgs = (fields: ToolField[]): RawArgs => Object.fromEntries(fields.filter((f) => f.start !== undefined).map((f) => [f.name, f.start]));

/** An optional field left empty is left out: "" is a value to a server, and rarely a wanted one. */
export function toolArguments(fields: ToolField[], raw: RawArgs): { ok: true; args: Obj } | { ok: false; errors: Record<string, string> } {
  const args: Array<[string, unknown]> = [];
  const errors: Array<[string, string]> = [];
  for (const f of fields) {
    const v = own(raw, f.name);
    if (f.kind === "boolean") {
      // An unticked box is a "no" where an answer is needed, and "not said" where it is not.
      if (typeof v === "boolean" || f.required) args.push([f.name, v === true]);
      continue;
    }
    const text = typeof v === "string" ? v : "";
    if (!text.trim()) { if (f.required) errors.push([f.name, "Needed."]); continue; }
    if (f.kind === "text") args.push([f.name, text]);
    else if (f.kind === "choice") {
      const o = f.options?.[Number(text)];
      if (o) args.push([f.name, o.value]); else errors.push([f.name, "Choose one from the list."]);
    } else if (f.kind === "json") {
      let value: unknown;
      try { value = JSON.parse(text); } catch { errors.push([f.name, "This is not valid JSON."]); continue; }
      if (f.shape === "array" && !Array.isArray(value)) errors.push([f.name, "This needs a list, like [1, 2]."]);
      else if (f.shape === "object" && !isObj(value)) errors.push([f.name, 'This needs an object, like {"name": "value"}.']);
      else args.push([f.name, value]);
    } else {
      const n = Number(text);
      if (!Number.isFinite(n)) errors.push([f.name, "This needs a number."]);
      else if (f.kind === "integer" && !Number.isInteger(n)) errors.push([f.name, "This needs a whole number."]);
      else args.push([f.name, n]);
    }
  }
  return errors.length ? { ok: false, errors: Object.fromEntries(errors) } : { ok: true, args: Object.fromEntries(args) };
}
