/* The hands and eyes of the Operator: reads a document as text with refs, and acts on it
   with the events a person's mouse and keyboard would cause.

   `operatorCore` is ONE SELF-CONTAINED FUNCTION on purpose. Apps the user installs run in
   sandboxed frames the desktop cannot look into, so the same code is also sent into them as
   source text (operatorFrameScript below) and answers over postMessage. It may therefore
   use nothing from outside its own braces: no imports, no module constants. */

export interface CoreKey { key: string; code: string; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean; times: number }
export interface CoreTarget { label: string; role: string; secret: boolean; x: number; y: number; w: number; h: number; windowId: string | null }
export interface CoreSnapshotOptions { root?: Element | null; skip?: string; only?: string }
export type CoreResult = { ok: true; note?: string } | { ok: false; reason: string };
export interface OperatorCore {
  snapshot(o?: CoreSnapshotOptions): string[];
  target(ref: string): CoreTarget | null;
  element(ref: string): Element | null;
  /** What pressing Enter or Space would activate, so the same question can be asked of it. */
  focusedLabel(): string;
  click(ref: string, o?: { button?: string; count?: number; x?: number; y?: number }): CoreResult;
  type(ref: string, text: string, o?: { append?: boolean; submit?: boolean }): CoreResult;
  set(ref: string, value: string): CoreResult;
  keys(presses: CoreKey[], o?: { ref?: string; root?: Element | null; hold?: number }): Promise<CoreResult>;
  drag(ref: string, o: { to?: string; dx?: number; dy?: number; x?: number; y?: number }): Promise<CoreResult>;
  scroll(direction: string, ref?: string, root?: Element | null): CoreResult;
  settle(max?: number): Promise<void>;
  /** A cheap fingerprint of every canvas, so a game's move counts as a change. */
  pixels(root?: Element | null): string;
}

export function operatorCore(win: Window & typeof globalThis, secretSource: string): OperatorCore {
  const doc = win.document;
  const SECRET = new win.RegExp(secretSource, "i");
  const refs = new Map<string, WeakRef<Element>>();
  // Once masked, always secret: "Show" turns a password field into a plain text one.
  const masked = new WeakSet<Element>();
  const ids = new WeakMap<Element, string>();
  let next = 0;
  const HUMAN = "[data-operator-ui],[data-human-only]";
  const ACTIVE = "a[href],button,input,select,textarea,summary,canvas,iframe,audio,video,[role=button],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=switch],[role=slider],[role=link],[role=textbox],[role=radio],[contenteditable=''],[contenteditable=true],[tabindex='0'],[draggable=true]";
  const clean = (s: string | null | undefined, n = 120) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const pause = (ms: number) => new win.Promise<void>((r) => win.setTimeout(r, ms));
  const refOf = (el: Element) => { let id = ids.get(el); if (!id) { id = "e" + ++next; ids.set(el, id); refs.set(id, new WeakRef(el)); } return id; };
  const element = (ref: string) => { const el = refs.get(ref)?.deref(); return el && el.isConnected ? el : null; };
  const shown = (el: Element) => (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : true);

  const nameOf = (el: Element): string => {
    const by = el.getAttribute("aria-labelledby");
    const byText = by ? by.split(/\s+/).map((i) => doc.getElementById(i)?.textContent ?? "").join(" ") : "";
    const f = el as HTMLInputElement;
    const isField = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    const lab = isField && f.labels?.length ? clean(f.labels[0].textContent) : "";
    const text = isField || el.tagName === "CANVAS" || el.tagName === "IFRAME" ? "" : clean((el as HTMLElement).innerText ?? el.textContent);
    // A field with no label of its own is usually named by the words just before it.
    const near = isField ? clean(el.previousElementSibling?.textContent ?? el.parentElement?.previousElementSibling?.textContent ?? "", 50) : "";
    return clean(el.getAttribute("aria-label")) || clean(byText) || lab || (isField && (f.type === "submit" || f.type === "button") ? clean(f.value) : "") || text || clean(el.getAttribute("placeholder")) || clean(el.getAttribute("title")) || clean(el.getAttribute("alt")) || clean(el.querySelector?.("img[alt]")?.getAttribute("alt")) || near;
  };
  const roleOf = (el: Element): string => {
    const r = el.getAttribute("role"); if (r) return r;
    const t = el.tagName;
    if (t === "A") return "link"; if (t === "SELECT") return "dropdown"; if (t === "TEXTAREA") return "textbox"; if (t === "IFRAME") return "frame";
    if (t === "INPUT") { const y = (el as HTMLInputElement).type; return /^(checkbox|radio|button|submit|range|date|time|number|color|file|password)$/.test(y) ? (y === "range" ? "slider" : y === "submit" ? "button" : y) : "textbox"; }
    if (t === "CANVAS" || t === "BUTTON" || t === "SUMMARY" || t === "AUDIO" || t === "VIDEO") return t.toLowerCase();
    return (el as HTMLElement).isContentEditable ? "textbox" : "item";
  };
  const isSecret = (el: Element) => {
    if (!/^(INPUT|TEXTAREA)$/.test(el.tagName)) return false;
    const f = el as HTMLInputElement;
    if (f.type === "password" || f.autocomplete === "one-time-code" || el.hasAttribute("data-secret")) masked.add(el);
    if (masked.has(el)) return true;
    if (/^(number|range|checkbox|radio|date|color)$/.test(f.type)) return false;
    return SECRET.test(`${nameOf(el)} ${f.name} ${f.id} ${f.placeholder}`.replace(/max(imum)?[\s_-]*tokens?|tokens?[\s_-]*(limit|count|budget|per)/gi, ""));
  };
  const line = (el: Element): string => {
    const role = roleOf(el), bits: string[] = [], f = el as HTMLInputElement;
    if (isSecret(el)) bits.push(f.value ? "(secret, filled)" : "(secret, empty)");
    else if (/^(TEXTAREA|SELECT)$/.test(el.tagName) || (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|file)$/.test(f.type))) {
      const v = el.tagName === "SELECT" ? clean((el as unknown as HTMLSelectElement).selectedOptions[0]?.textContent) : clean(f.value, 200);
      bits.push(`value "${v}"`);
      if (el.tagName === "SELECT") { const o = [...(el as unknown as HTMLSelectElement).options].map((x) => clean(x.textContent, 30)); bits.push(`options: ${o.slice(0, 14).join(" | ")}${o.length > 14 ? ` | (${o.length - 14} more)` : ""}`); }
      if (f.type === "range") bits.push(`${f.min || 0} to ${f.max || 100}`);
    }
    if (/^(checkbox|radio)$/.test(f.type ?? "") ? f.checked : el.getAttribute("aria-checked") === "true") bits.push("checked");
    if (el.getAttribute("aria-pressed") === "true") bits.push("pressed");
    if (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-current") === "true") bits.push("selected");
    if (el.hasAttribute("aria-expanded")) bits.push(el.getAttribute("aria-expanded") === "true" ? "expanded" : "collapsed");
    if (f.disabled || el.getAttribute("aria-disabled") === "true") bits.push("disabled");
    if (el === doc.activeElement) bits.push("focused");
    if (el.tagName === "CANVAS") { const r = el.getBoundingClientRect(); bits.push(`${Math.round(r.width)}x${Math.round(r.height)}`); }
    return `[${refOf(el)}] ${role} "${nameOf(el) || "(no name)"}"${bits.length ? " " + bits.join(", ") : ""}`;
  };

  const snapshot = (o: CoreSnapshotOptions = {}): string[] => {
    const out: string[] = [];
    let buf = "";
    const flush = () => { const t = clean(buf, 400); buf = ""; if (t) out.push(t); };
    const walk = (el: Element, inside: boolean) => {
      if (el.matches(HUMAN) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META)$/.test(el.tagName)) return;
      if (o.skip && el.matches(o.skip)) return;
      if (el.tagName === "CANVAS" && el.getAttribute("aria-hidden") === "true") return;
      if (!shown(el)) return;
      if (el.tagName === "svg" || el.tagName === "SVG") { const t = clean(el.getAttribute("aria-label")); if (t && !inside) buf += ` ${t} `; return; }
      const hot = el.matches(ACTIVE) || (!inside && win.getComputedStyle(el).cursor === "pointer" && clean((el as HTMLElement).innerText).length > 0);
      if (hot) {
        flush(); out.push(line(el));
        // Its text is its name already; only controls nested inside it are new.
        if (!/^(SELECT|TEXTAREA|IFRAME|CANVAS|AUDIO|VIDEO)$/.test(el.tagName)) for (const c of el.children) walk(c, true);
        return;
      }
      if (inside) { for (const c of el.children) walk(c, true); return; }
      if (/^H[1-6]$/.test(el.tagName)) { flush(); buf = "# "; }
      const block = !win.getComputedStyle(el).display.startsWith("inline");
      if (block) { const keep = buf === "# " ? buf : ""; if (!keep) flush(); }
      for (const n of (el as HTMLElement).shadowRoot?.childNodes ?? el.childNodes) {
        if (n.nodeType === 3) buf += n.nodeValue ?? "";
        else if (n.nodeType === 1) walk(n as Element, false);
      }
      if (block) flush(); else buf += " ";
    };
    const roots = o.only ? [...doc.querySelectorAll(o.only)] : [o.root ?? doc.body];
    for (const r of roots) { walk(r, false); flush(); }
    return out;
  };

  const point = (el: Element, dx?: number, dy?: number) => {
    const r0 = el.getBoundingClientRect();
    if (r0.top < 0 || r0.left < 0 || r0.bottom > win.innerHeight || r0.right > win.innerWidth || !hits(el, r0.left + r0.width / 2, r0.top + r0.height / 2)) el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" as ScrollBehavior });
    const r = el.getBoundingClientRect();
    return { x: r.left + (dx ?? r.width / 2), y: r.top + (dy ?? r.height / 2), r };
  };
  const hits = (el: Element, x: number, y: number): boolean => {
    const h = doc.elementFromPoint(x, y);
    return !!h && (h === el || el.contains(h) || h.contains(el) || (h.closest("label") as HTMLLabelElement | null)?.control === el);
  };
  const mouse = (el: Element, type: string, x: number, y: number, o: MouseEventInit & { pid?: number } = {}) => {
    const init = { bubbles: true, cancelable: true, composed: true, view: win, clientX: x, clientY: y, screenX: x, screenY: y, ...o };
    const down = /down|move/.test(type) && o.buttons !== 0;
    return el.dispatchEvent(type.startsWith("pointer")
      ? new win.PointerEvent(type, { ...init, pointerId: 1, isPrimary: true, pointerType: "mouse", buttons: o.buttons ?? (down ? 1 : 0), pressure: down ? 0.5 : 0 })
      : new win.MouseEvent(type, { ...init, buttons: o.buttons ?? (down ? 1 : 0) }));
  };
  /* A made-up pointer cannot be captured: the browser throws. While the Operator's own
     gesture runs, capture is remembered here and the gesture is routed by hand. */
  const withCapture = async <T,>(run: (held: () => Element | null) => Promise<T> | T): Promise<T> => {
    const P = win.Element.prototype, set = P.setPointerCapture, rel = P.releasePointerCapture, has = P.hasPointerCapture;
    let held: Element | null = null;
    const hold = (e: Element) => { held = e; };
    P.setPointerCapture = function (this: Element) { hold(this); };
    P.releasePointerCapture = function () { held = null; };
    P.hasPointerCapture = function (this: Element) { return held === this; };
    try { return await run(() => held); } finally { P.setPointerCapture = set; P.releasePointerCapture = rel; P.hasPointerCapture = has; }
  };
  const gone: CoreResult = { ok: false, reason: "That control is no longer on screen. Take a new ui_snapshot." };
  const focus = (el: Element) => { const f = el.closest("input,textarea,select,button,a[href],[tabindex],[contenteditable]") as HTMLElement | null; if (f) f.focus({ preventScroll: true }); else (doc.activeElement as HTMLElement | null)?.blur?.(); };
  const blocked = (el: Element): CoreResult | null => {
    if (el.closest(HUMAN)) return { ok: false, reason: "That control is for the person, not for an agent." };
    if ((el as HTMLButtonElement).disabled) return { ok: false, reason: "That control is disabled." };
    return null;
  };
  const write = (el: Element, value: string) => {
    const proto = el.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
    // Through the prototype's setter: React watches the element's own and would see no change.
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  };
  const submitFrom = (el: Element) => { const form = (el as HTMLInputElement).form; if (form) form.requestSubmit(); };
  const press = (el: Element, p: CoreKey, type: string) => el.dispatchEvent(new win.KeyboardEvent(type, { key: p.key, code: p.code, ctrlKey: p.ctrl, metaKey: p.meta, altKey: p.alt, shiftKey: p.shift, bubbles: true, cancelable: true, composed: true, view: win }));
  const editable = (el: Element | null): el is HTMLInputElement => !!el && ((el.tagName === "INPUT" && /^(text|search|email|url|tel|number|)$/.test((el as HTMLInputElement).type)) || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable);

  const api: OperatorCore = {
    snapshot, element,
    target(ref) {
      const el = element(ref); if (!el) return null;
      const r = el.getBoundingClientRect();
      return { label: nameOf(el), role: roleOf(el), secret: isSecret(el), x: r.left, y: r.top, w: r.width, h: r.height, windowId: el.closest("[data-window-id]")?.getAttribute("data-window-id") ?? null };
    },
    focusedLabel() { const a = doc.activeElement; return a && a !== doc.body && /^(BUTTON|A|SUMMARY)$/.test(a.tagName) ? nameOf(a) : ""; },
    click(ref, o = {}) {
      const el = element(ref); if (!el) return gone;
      const no = blocked(el); if (no) return no;
      const { x, y } = point(el, o.x, o.y);
      if (!hits(el, x, y)) {
        const over = doc.elementFromPoint(x, y);
        return { ok: false, reason: over ? `Something covers it: ${roleOf(over)} "${nameOf(over).slice(0, 60)}". Close or move that first.` : "It is outside the screen." };
      }
      const at = (doc.elementFromPoint(x, y) && el.contains(doc.elementFromPoint(x, y)) ? doc.elementFromPoint(x, y) : el) as Element;
      const right = o.button === "right", btn = right ? 2 : 0;
      void withCapture(() => {
        mouse(at, "pointerover", x, y, { buttons: 0 }); mouse(at, "mouseover", x, y, { buttons: 0 }); mouse(at, "pointermove", x, y, { buttons: 0 }); mouse(at, "mousemove", x, y, { buttons: 0 });
        for (let i = 1; i <= Math.min(3, Math.max(1, o.count ?? 1)); i++) {
          const go = mouse(at, "pointerdown", x, y, { button: btn, buttons: right ? 2 : 1, detail: i });
          if (go && mouse(at, "mousedown", x, y, { button: btn, buttons: right ? 2 : 1, detail: i })) focus(at);
          mouse(at, "pointerup", x, y, { button: btn, buttons: 0, detail: i }); mouse(at, "mouseup", x, y, { button: btn, buttons: 0, detail: i });
          if (right) mouse(at, "contextmenu", x, y, { button: 2, buttons: 0 });
          else { mouse(at, "click", x, y, { button: 0, buttons: 0, detail: i }); if (i === 2) mouse(at, "dblclick", x, y, { button: 0, buttons: 0, detail: 2 }); }
        }
      });
      return { ok: true };
    },
    type(ref, text, o = {}) {
      const el = element(ref) as HTMLInputElement | null; if (!el) return gone;
      const no = blocked(el); if (no) return no;
      if (isSecret(el)) return { ok: false, reason: "That field holds a secret. Only the person may fill it in." };
      if (el.readOnly) return { ok: false, reason: "That field is read-only." };
      if (!editable(el)) return { ok: false, reason: "That is not a text field. Use ui_set for dropdowns, sliders, dates and checkboxes." };
      el.scrollIntoView({ block: "nearest" }); el.focus({ preventScroll: true });
      if (el.isContentEditable) {
        if (!o.append) doc.execCommand("selectAll");
        doc.execCommand("insertText", false, text);
      } else {
        write(el, o.append ? el.value + text : text);
        el.dispatchEvent(new win.InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
        el.dispatchEvent(new win.Event("change", { bubbles: true }));
      }
      if (o.submit) {
        const enter: CoreKey = { key: "Enter", code: "Enter", ctrl: false, meta: false, alt: false, shift: false, times: 1 };
        // A beat first, so the page has re-rendered with the new text before Enter arrives.
        win.setTimeout(() => { if (press(el, enter, "keydown")) submitFrom(el); press(el, enter, "keyup"); }, 30);
      }
      return { ok: true };
    },
    set(ref, value) {
      const el = element(ref) as HTMLInputElement | null; if (!el) return gone;
      const no = blocked(el); if (no) return no;
      if (isSecret(el)) return { ok: false, reason: "That field holds a secret. Only the person may fill it in." };
      el.scrollIntoView({ block: "nearest" }); focus(el);
      const role = el.getAttribute("role");
      if (el.type === "checkbox" || el.type === "radio" || role === "switch" || role === "checkbox") {
        const want = /^(true|on|yes|1|checked)$/i.test(value), is = role && el.type !== "checkbox" ? el.getAttribute("aria-checked") === "true" : el.checked;
        if (want !== is) el.click();
        return { ok: true };
      }
      if (el.tagName === "SELECT") {
        const opts = [...(el as unknown as HTMLSelectElement).options], v = value.trim().toLowerCase();
        const hit = opts.find((x) => x.value === value) ?? opts.find((x) => clean(x.textContent).toLowerCase() === v) ?? opts.find((x) => clean(x.textContent).toLowerCase().includes(v));
        if (!hit) return { ok: false, reason: `No option "${value}". Options: ${opts.map((x) => clean(x.textContent, 30)).slice(0, 30).join(" | ")}` };
        write(el, hit.value);
      } else if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
        if (el.type === "file") return { ok: false, reason: "Only the person can choose a file from their computer." };
        write(el, value);
        if (el.type !== "text" && value && !el.value) return { ok: false, reason: `"${value}" is not a valid ${el.type} value.` };
      } else return { ok: false, reason: "Nothing to set there. Try ui_click." };
      el.dispatchEvent(new win.Event("input", { bubbles: true })); el.dispatchEvent(new win.Event("change", { bubbles: true }));
      return { ok: true };
    },
    async keys(presses, o = {}) {
      if (o.ref) { const el = element(o.ref); if (!el) return gone; const no = blocked(el); if (no) return no; focus(el); }
      const root = o.root ?? doc.body;
      const aim = () => { const a = doc.activeElement; return a && a !== doc.body && root.contains(a) && !a.closest(HUMAN) ? a : root; };
      if (isSecret(aim())) return { ok: false, reason: "The focused field holds a secret. Only the person may type there." };
      for (const p of presses) for (let i = 0; i < p.times; i++) {
        const el = aim(), plain = !p.ctrl && !p.meta && !p.alt;
        if (press(el, p, "keydown") && plain) {
          if (editable(el)) {
            if (p.key.length === 1) { if (el.isContentEditable) doc.execCommand("insertText", false, p.key); else { const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? s; write(el, el.value.slice(0, s) + p.key + el.value.slice(e)); try { el.setSelectionRange(s + 1, s + 1); } catch { /* number fields have no caret */ } el.dispatchEvent(new win.InputEvent("input", { bubbles: true, data: p.key, inputType: "insertText" })); } }
            else if (p.key === "Backspace" && !el.isContentEditable) { const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? s; const from = s === e ? Math.max(0, s - 1) : s; write(el, el.value.slice(0, from) + el.value.slice(e)); try { el.setSelectionRange(from, from); } catch { /* as above */ } el.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })); }
            else if (p.key === "Enter" && el.tagName === "INPUT") submitFrom(el);
          } else if ((p.key === "Enter" || p.key === " ") && el !== root && /^(BUTTON|A|SUMMARY)$/.test(el.tagName)) (el as HTMLElement).click();
          if (p.key === "Tab") {
            const all = [...root.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex='0']")].filter((x) => shown(x) && !(x as HTMLButtonElement).disabled && !x.closest(HUMAN));
            const at = all.indexOf(doc.activeElement as HTMLElement); all[(at + (p.shift ? -1 : 1) + all.length) % all.length]?.focus();
          }
        }
        if (o.hold && p === presses[presses.length - 1] && i === p.times - 1) await pause(Math.min(5000, o.hold));
        press(aim(), p, "keyup");
        // Two frames apart, so a game loop sees each press.
        if (presses.length > 1 || p.times > 1) await pause(34);
      }
      return { ok: true };
    },
    async drag(ref, o) {
      const el = element(ref); if (!el) return gone;
      const no = blocked(el); if (no) return no;
      const to = o.to ? element(o.to) : null; if (o.to && !to) return gone;
      const a = point(el, o.x, o.y);
      const tr = to?.getBoundingClientRect();
      const bx = tr ? tr.left + tr.width / 2 : a.x + (o.dx ?? 0), by = tr ? tr.top + tr.height / 2 : a.y + (o.dy ?? 0);
      const from = doc.elementFromPoint(a.x, a.y); if (!from || !hits(el, a.x, a.y)) return { ok: false, reason: "Something covers it, so it cannot be picked up." };
      const item = from.closest("[draggable=true]");
      if (item) {
        const data = new win.DataTransfer(), ev = (t: Element, type: string, x: number, y: number) => t.dispatchEvent(new win.DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: data }));
        ev(item, "dragstart", a.x, a.y); await pause(40);
        const over = doc.elementFromPoint(bx, by) ?? doc.body;
        ev(over, "dragenter", bx, by); ev(over, "dragover", bx, by); await pause(40); ev(doc.elementFromPoint(bx, by) ?? over, "drop", bx, by); ev(item, "dragend", bx, by);
        return { ok: true };
      }
      await withCapture(async (held) => {
        const at = (x: number, y: number) => held() ?? doc.elementFromPoint(x, y) ?? el;
        mouse(from, "pointerdown", a.x, a.y, { button: 0, buttons: 1 }); mouse(from, "mousedown", a.x, a.y, { button: 0, buttons: 1 });
        const steps = Math.max(8, Math.min(40, Math.round(Math.hypot(bx - a.x, by - a.y) / 12)));
        for (let i = 1; i <= steps; i++) {
          const x = a.x + ((bx - a.x) * i) / steps, y = a.y + ((by - a.y) * i) / steps;
          mouse(at(x, y), "pointermove", x, y, { buttons: 1 }); mouse(at(x, y), "mousemove", x, y, { buttons: 1 });
          if (i % 3 === 0) await pause(10);
        }
        const end = at(bx, by);
        mouse(end, "pointerup", bx, by, { button: 0, buttons: 0 }); mouse(end, "mouseup", bx, by, { button: 0, buttons: 0 });
      });
      return { ok: true };
    },
    scroll(direction, ref, root) {
      const start = ref ? element(ref) : null; if (ref && !start) return gone;
      const horizontal = direction === "left" || direction === "right";
      const can = (e: Element) => { const s = win.getComputedStyle(e); return horizontal ? e.scrollWidth > e.clientWidth + 2 && /auto|scroll/.test(s.overflowX) : e.scrollHeight > e.clientHeight + 2 && /auto|scroll/.test(s.overflowY); };
      let el: Element | null = start;
      while (el && !can(el)) el = el.parentElement;
      // No ref: the biggest thing in the window that can scroll that way.
      if (!el && !ref) el = [...(root ?? doc.body).querySelectorAll("*")].filter((e) => shown(e) && can(e)).sort((p, q) => q.clientWidth * q.clientHeight - p.clientWidth * p.clientHeight)[0] ?? (can(doc.documentElement) ? doc.documentElement : doc.scrollingElement);
      if (!el) return { ok: false, reason: "Nothing here scrolls that way." };
      const was = [el.scrollLeft, el.scrollTop], page = 0.85;
      if (direction === "top") el.scrollTop = 0; else if (direction === "bottom") el.scrollTop = el.scrollHeight;
      else if (direction === "up") el.scrollTop -= el.clientHeight * page; else if (direction === "down") el.scrollTop += el.clientHeight * page;
      else if (direction === "left") el.scrollLeft -= el.clientWidth * page; else if (direction === "right") el.scrollLeft += el.clientWidth * page;
      else return { ok: false, reason: "direction is up, down, left, right, top or bottom." };
      const moved = was[0] !== el.scrollLeft || was[1] !== el.scrollTop;
      return { ok: true, note: moved ? `Scrolled; now at ${Math.round((100 * el.scrollTop) / Math.max(1, el.scrollHeight - el.clientHeight))}%.` : "Already at that end." };
    },
    settle(max = 1200) {
      return new win.Promise<void>((resolve) => {
        let quiet = 0; const t0 = win.performance.now();
        const ob = new win.MutationObserver(() => { win.clearTimeout(quiet); arm(); });
        const end = () => { ob.disconnect(); win.clearTimeout(quiet); win.clearTimeout(cap); resolve(); };
        const arm = () => { quiet = win.setTimeout(end, win.performance.now() - t0 > max ? 0 : 90); };
        const cap = win.setTimeout(end, max);
        ob.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true }); arm();
      });
    },
    pixels(root) {
      const t = doc.createElement("canvas"); t.width = t.height = 24;
      const c = t.getContext("2d", { willReadFrequently: true }); if (!c) return "";
      let h = 7;
      for (const cv of (root ?? doc.body).querySelectorAll("canvas")) {
        if (!cv.width || !cv.height || !shown(cv)) continue;
        try { c.clearRect(0, 0, 24, 24); c.drawImage(cv, 0, 0, 24, 24); for (const v of c.getImageData(0, 0, 24, 24).data) h = (Math.imul(h, 31) + v) | 0; } catch { /* a tainted canvas cannot be read */ }
      }
      return String(h);
    },
  };
  return api;
}

export const FRAME_KEY = "__aios_operator";

/** Source text for a sandboxed frame: the same core, answering its parent's messages only. */
export function operatorFrameScript(secretSource: string): string {
  const body = `(function(){try{var core=(${operatorCore.toString()})(window,${JSON.stringify(secretSource)});
addEventListener("message",function(e){var m=e.data;if(e.source!==parent||!m||m.k!==${JSON.stringify(FRAME_KEY)}||!m.op)return;
Promise.resolve().then(function(){if(["snapshot","target","focusedLabel","click","type","set","keys","drag","scroll","settle","pixels"].indexOf(m.op)<0)throw new Error("no such operation");return core[m.op].apply(core,m.args||[])}).then(function(v){parent.postMessage({k:m.k,id:m.id,v:v},"*")},function(x){parent.postMessage({k:m.k,id:m.id,err:String(x&&x.message||x)},"*")})})}catch(e){}})();`;
  // "</script" inside the text would end the element early.
  return `<script>${body.replace(/<\/(script)/gi, "<\\/$1")}</script>`;
}
