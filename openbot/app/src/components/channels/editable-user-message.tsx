import { IconCopy, IconPencil } from "@tabler/icons-react";
import { type ReactNode, useRef, useState } from "react";
import { UI_LOCALE } from "@/lib/locale";

export type EditMessage = (id: string, original: string, revised: string) => Promise<void>;
const clock = new Intl.DateTimeFormat(UI_LOCALE, { hour: "2-digit", minute: "2-digit" });
const action = "inline-flex size-8 items-center justify-center rounded-md hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-duet-accent";

export function EditableUserMessage({ children, words, id, started, edit, version }: {
  children: ReactNode; words: string; id: string; started?: number; edit?: EditMessage; version?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const close = () => {
    setDraft(null);
    requestAnimationFrame(() => pencil.current?.focus({ preventScroll: true }));
  };
  const submit = async () => {
    const revised = draft?.trim();
    if (!edit || !revised || revised === words.trim() || lock.current) return;
    lock.current = true;
    setSaving(true);
    setStatus("");
    try {
      await edit(id, words, revised);
      setDraft(null);
    } catch {
      setStatus("No se pudo enviar la edición. Puedes volver a intentarlo.");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };

  return <div className="group/entry flex w-full min-w-0 flex-col items-end" data-slot="user-entry" role="group" aria-label="Tu mensaje">
    {draft === null ? children : <form className="w-full max-w-xl rounded-2xl bg-duet-user p-3" aria-label="Editar mensaje" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <textarea autoFocus aria-label="Texto del mensaje" rows={Math.min(8, Math.max(2, draft.split("\n").length))}
        className="w-full resize-y rounded-lg p-2 text-[15px] text-duet-ink outline-duet-accent" value={draft} disabled={saving}
        onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) { event.preventDefault(); close(); }
        }} />
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2 text-sm">
        <span className="mr-auto text-xs text-duet-ink-2">Se enviará como una nueva versión.</span>
        <button type="button" className="rounded-lg px-3 py-2 hover:bg-foreground/10" disabled={saving} onClick={close}>Cancelar</button>
        <button type="submit" className="rounded-lg bg-duet-reply px-3 py-2 text-white disabled:opacity-50"
          disabled={saving || !edit || !draft.trim() || draft.trim() === words.trim()}>{saving ? "Enviando…" : "Enviar"}</button>
      </div>
    </form>}
    {draft === null && (
      <div data-slot="message-actions" className="flex items-center gap-1 text-xs text-duet-ink-2 opacity-0 transition-opacity group-hover/entry:opacity-100 group-focus-within/entry:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none">
        {version && <span>{version}</span>}
        {started !== undefined && <time dateTime={new Date(started).toISOString()} title={new Date(started).toLocaleString(UI_LOCALE)}>{clock.format(started)}</time>}
        <button type="button" className={action} aria-label="Copiar mensaje" title="Copiar mensaje" onClick={async () => {
          try { await navigator.clipboard.writeText(words); setStatus("Copiado"); }
          catch { setStatus("No se pudo copiar el mensaje."); }
        }}><IconCopy size={16} /></button>
        <button type="button" className={action} ref={pencil} disabled={!edit} aria-label="Editar mensaje" title="Editar mensaje"
          onClick={() => { setStatus(""); setDraft(words); }}><IconPencil size={16} /></button>
      </div>
    )}
    <span role="status" className="text-xs text-duet-ink-2 empty:hidden">{status}</span>
  </div>;
}
