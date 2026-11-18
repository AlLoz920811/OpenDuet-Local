import {
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconExternalLink,
  IconPlus,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useMemo, useState } from "react";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { UI_LOCALE } from "@/lib/locale";
import { extractMemoryMail, memoryWebLink } from "@/lib/memory-mail";
import {
  createMemoryMutationOptions,
  deleteMemoryMutationOptions,
  isOutlookMemory,
  memoryKeys,
  type MemoryRecord,
  memoriesQueryOptions,
  outlookArchivesQueryOptions,
  type OutlookMemoryArchive,
  outlookPageQueryOptions,
  startOutlookImport,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * A fact the person tells their Bots directly. It reaches every one of them.
 *
 * The page's one primary verb, so it is a button for `PageShell`'s `action` that opens a dialog,
 * rather than a form standing above the list somebody came to read.
 */
export function RememberFact() {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const formId = useId();
  const remember = useMutation(createMemoryMutationOptions(queryClient));
  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) {
          // Opening starts clean: no draft or failure left from an earlier attempt.
          setContent("");
          remember.reset();
        }
        setOpen(next);
      }}
      open={open}
    >
      <DialogTrigger render={<Button size="sm" variant="ghost" />}>
        <IconPlus />
        Guardar un dato
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Guardar un dato</DialogTitle>
          <DialogDescription>
            Todos tus asistentes podrán consultarlo.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              remember.mutate(content, {
                onSuccess: () => {
                  setContent("");
                  setOpen(false);
                },
              });
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-content`}>
                Algo que quieras que tus asistentes sepan
              </FieldLabel>
              <Textarea
                id={`${formId}-content`}
                required
                maxLength={6000}
                value={content}
                onChange={(event) => setContent(event.target.value)}
                placeholder="Prefiero las reuniones por la mañana."
              />
            </Field>
          </form>
          {remember.error ? (
            <p role="alert" className="text-destructive text-sm">
              {remember.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => setOpen(false)} size="sm" variant="outline">
            Cancelar
          </Button>
          <Button
            disabled={remember.isPending || !content.trim()}
            form={formId}
            size="sm"
            type="submit"
          >
            Guardar en memoria
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Everything the person's Bots remember about them, with who formed each memory. `action` and
 * `description` belong to the section, since the page heading above it is the whole Plugins screen.
 */
export function MemoryList({
  action,
  description,
}: {
  action?: ReactNode;
  description?: ReactNode;
} = {}) {
  const memories = useQuery(memoriesQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const archives = useQuery({
    ...outlookArchivesQueryOptions(),
    enabled: memories.data?.some(isOutlookMemory) ?? false,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const mailSectionId = useId();
  const records = useMemo(
    () =>
      memories.data?.map((memory) => ({
        memory,
        mail:
          extractMemoryMail(memory.content) ??
          (isOutlookMemory(memory) ? { messages: [], partial: false } : null),
      })) ?? [],
    [memories.data],
  );
  const selected =
    records.find(({ memory, mail }) => mail && memory.id === selectedId) ??
    records.find(({ mail }) => mail);
  const botName = (id: string | null) =>
    agents.data?.find((agent) => agent.id === id)?.name ?? "tu asistente";
  return (
    <PageSection
      action={action}
      className="mt-8"
      description={description}
      title="Tus memorias"
    >
      {memories.isPending ? null : memories.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {memories.error.message}
        </p>
      ) : records.length ? (
        <>
          <div className="mt-4 min-w-0 rounded-xl border border-border">
            <table className="w-full table-fixed border-collapse text-left text-sm">
              <caption className="sr-only">Tus memorias</caption>
              <thead className="border-b border-border bg-muted/40 text-muted-foreground text-xs">
                <tr>
                  <th scope="col" className={tableHeading}>
                    Memoria
                  </th>
                  <th
                    scope="col"
                    className={cn(tableHeading, "hidden w-1/5 @2xl:table-cell")}
                  >
                    Origen
                  </th>
                  <th
                    scope="col"
                    className={cn(tableHeading, "w-24 @2xl:w-28")}
                  >
                    Estado
                  </th>
                  <th
                    scope="col"
                    className={cn(tableHeading, "hidden w-32 @2xl:table-cell")}
                  >
                    Actualizada
                  </th>
                  <th
                    scope="col"
                    className={cn(
                      tableHeading,
                      "w-12 @2xl:w-24 @2xl:text-right",
                    )}
                  >
                    <span className="sr-only @2xl:not-sr-only">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {records.map(({ memory, mail }) => (
                  <MemoryRow
                    key={memory.id}
                    botName={botName(memory.formedByAgentId)}
                    mail={mail}
                    archiveCount={
                      archives.data?.find(
                        (archive) => archive.memoryId === memory.id,
                      )?.importedCount
                    }
                    mailSectionId={mailSectionId}
                    memory={memory}
                    selected={selected?.memory.id === memory.id}
                    onSelect={() => setSelectedId(memory.id)}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {selected?.mail &&
            (isOutlookMemory(selected.memory) ? (
              <OutlookDetails
                key={selected.memory.id}
                id={mailSectionId}
                mail={selected.mail}
                memory={selected.memory}
                archive={archives.data?.find(
                  (archive) => archive.memoryId === selected.memory.id,
                )}
              />
            ) : (
              <MailDetails
                id={mailSectionId}
                mail={selected.mail}
                source={memorySource(selected.memory)}
              />
            ))}
        </>
      ) : (
        <PageEmpty>
          Aún no tienes memorias. Agrega una con «Guardar un dato».
        </PageEmpty>
      )}
    </PageSection>
  );
}

type MemoryMailBatch = NonNullable<ReturnType<typeof extractMemoryMail>>;
const tableHeading = "px-3 py-2.5 text-left font-medium @2xl:px-4";
const tableCell = "px-3 py-3 align-top @2xl:px-4";

const calendarDate = new Intl.DateTimeFormat(UI_LOCALE, {
  dateStyle: "medium",
});
const clockTime = new Intl.DateTimeFormat(UI_LOCALE, {
  timeStyle: "short",
});

function MemoryDate({ value }: { value: string | null | undefined }) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  const date = new Date(value);
  return (
    <time dateTime={value}>
      {calendarDate.format(date)}
      <span className="@2xl:mt-0.5 @2xl:block"> {clockTime.format(date)}</span>
    </time>
  );
}

function memorySource(memory: MemoryRecord) {
  return (memory.sourceApp ?? memory.provenance).replace(
    /:\s*outlook_list_messages$/i,
    "",
  );
}

function mailCount(count: number) {
  return count === 1 ? "1 correo guardado" : `${count} correos guardados`;
}

/**
 * One memory: the fact itself, then where it came from. Whether Bots use it is a switch; editing
 * its words opens a dialog, and confirming or forgetting it are the buttons beneath.
 */
function MemoryRow({
  memory,
  botName,
  mail,
  archiveCount,
  selected,
  onSelect,
  mailSectionId,
}: {
  memory: MemoryRecord;
  botName: string;
  mail: MemoryMailBatch | null;
  archiveCount?: number;
  selected: boolean;
  onSelect: () => void;
  mailSectionId: string;
}) {
  const [editing, setEditing] = useState(false);
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const update = (input: {
    content?: string;
    enabled?: boolean;
    reviewState?: "confirmed";
  }) => save.mutate({ id: memory.id, input });
  // Intelligence keeps only the words of a memory it holds for this person, so it can be edited or
  // forgotten here but not paused or reviewed.
  const heldByIntelligence = memory.formedBy === "intelligence";
  const origin = {
    person: "Agregada por ti",
    import: "Importada",
    bot: `Aprendida por ${botName}`,
    intelligence: "Intelligence",
  }[memory.formedBy];
  const source = memorySource(memory);
  const sourceLink = memoryWebLink(memory.sourceLink);
  const label = mail ? source || "Correos guardados" : clip(memory.content);
  const count = archiveCount ?? mail?.messages.length ?? 0;
  const review = {
    unreviewed: "Por revisar",
    confirmed: "Confirmada",
    edited: "Editada",
  }[memory.reviewState];
  return (
    <>
      <tr className={selected ? "bg-muted/30" : undefined}>
        <th scope="row" className={cn(tableCell, "font-normal wrap-anywhere")}>
          {mail ? (
            <button
              type="button"
              aria-label={`Ver ${mailCount(count)} de ${label}`}
              aria-controls={mailSectionId}
              aria-pressed={selected}
              onClick={onSelect}
              className="-ml-1 flex min-h-8 items-center gap-1 rounded-md px-1 text-left font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              {selected ? (
                <IconChevronDown className="size-4 shrink-0" />
              ) : (
                <IconChevronRight className="size-4 shrink-0" />
              )}
              {mailCount(count)}
            </button>
          ) : (
            <p className="whitespace-pre-wrap font-medium">{memory.content}</p>
          )}
          <div className="mt-1 text-muted-foreground text-xs @2xl:hidden">
            <p>{source || origin}</p>
            <MemoryDate value={memory.updatedAt} />
            {sourceLink && (
              <p>
                <a
                  className="underline underline-offset-4"
                  href={sourceLink}
                  target="_blank"
                  rel="noreferrer"
                >
                  Abrir registro
                </a>
              </p>
            )}
          </div>
          {!editing && (save.error || forget.error) && (
            <p role="alert" className="mt-2 text-destructive text-xs">
              {save.error?.message || forget.error?.message}
            </p>
          )}
        </th>
        <td className={cn(tableCell, "hidden wrap-anywhere @2xl:table-cell")}>
          {source || origin}
          {source && source !== origin && (
            <p className="mt-0.5 text-muted-foreground text-xs">{origin}</p>
          )}
          {sourceLink && (
            <a
              className="text-xs underline underline-offset-4"
              href={sourceLink}
              target="_blank"
              rel="noreferrer"
            >
              Abrir registro
            </a>
          )}
        </td>
        <td className={cn(tableCell, "text-xs")}>
          {heldByIntelligence ? (
            <span className="text-muted-foreground">En Intelligence</span>
          ) : (
            <>
              <div className="flex min-h-5 items-center gap-2">
                <Switch
                  aria-label={`Usar esta memoria: ${label}`}
                  checked={memory.enabled}
                  disabled={save.isPending}
                  onCheckedChange={(enabled) => update({ enabled })}
                  size="sm"
                />
                <span>{memory.enabled ? "Activa" : "Pausada"}</span>
              </div>
              <p className="mt-1 text-muted-foreground">{review}</p>
            </>
          )}
        </td>
        <td
          className={cn(
            tableCell,
            "hidden text-muted-foreground text-xs tabular-nums @2xl:table-cell",
          )}
        >
          <MemoryDate value={memory.updatedAt} />
          {memory.observedAt && memory.observedAt !== memory.updatedAt && (
            <p className="mt-1">
              Consulta: <MemoryDate value={memory.observedAt} />
            </p>
          )}
        </td>
        <td className={cn(tableCell, "px-1 text-right")}>
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Acciones de memoria: ${label}`}
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="min-h-10 min-w-10 @2xl:min-h-0 @2xl:min-w-0"
                />
              }
            >
              <IconDots />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() => {
                  save.reset();
                  setEditing(true);
                }}
              >
                Editar
              </DropdownMenuItem>
              {!heldByIntelligence && memory.reviewState === "unreviewed" && (
                <DropdownMenuItem
                  disabled={save.isPending}
                  onClick={() => update({ reviewState: "confirmed" })}
                >
                  Confirmar
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                disabled={forget.isPending}
                onClick={() => forget.mutate(memory.id)}
                variant="destructive"
              >
                Olvidar
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </td>
      </tr>
      {editing ? (
        <EditMemoryDialog
          memory={memory}
          onClose={() => setEditing(false)}
          onSave={(content) =>
            save.mutate(
              { id: memory.id, input: { content } },
              { onSuccess: () => setEditing(false) },
            )
          }
          error={save.error?.message ?? null}
          saving={save.isPending}
        />
      ) : null}
    </>
  );
}

function OutlookDetails({
  id,
  memory,
  mail,
  archive,
}: {
  id: string;
  memory: MemoryRecord;
  mail: MemoryMailBatch;
  archive?: OutlookMemoryArchive;
}) {
  const [page, setPage] = useState(1);
  const query = useQuery({
    ...outlookPageQueryOptions(memory.id, page),
    enabled: !!archive,
  });
  const start = useMutation({
    mutationFn: () => startOutlookImport(memory.id),
    onSuccess: async () => {
      setPage(1);
      await queryClient.invalidateQueries({
        queryKey: memoryKeys.outlookArchives,
      });
      await queryClient.invalidateQueries({
        queryKey: memoryKeys.outlookPage(memory.id, 1),
      });
    },
  });
  const total = archive?.importedCount ?? mail.messages.length;
  const pageSize = query.data?.pageSize ?? 25;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const shownPage = query.data?.page ?? page;
  const imported = query.data?.messages;
  const reading = !!archive && query.isPending;
  return (
    <MailDetails
      id={id}
      source={memorySource(memory)}
      total={total}
      emptyText={
        reading
          ? "Cargando correos…"
          : archive?.state === "importing"
            ? "Esperando los primeros correos…"
            : undefined
      }
      mail={
        archive
          ? {
              partial: false,
              messages:
                imported?.map((message, offset) => ({ ...message, offset })) ??
                [],
            }
          : mail
      }
      toolbar={
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            {archive?.state === "importing" ? (
              <p className="text-muted-foreground text-xs" role="status">
                {archive.error ?? "Importando el buzón…"}
              </p>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={start.isPending}
                onClick={() => start.mutate()}
              >
                {archive?.state === "complete"
                  ? "Actualizar buzón"
                  : archive?.state === "error"
                    ? "Reintentar importación"
                    : "Importar buzón completo"}
              </Button>
            )}
            {(archive?.state === "error" || start.error || query.error) && (
              <p role="alert" className="mt-1 text-destructive text-xs">
                {start.error?.message ?? query.error?.message ?? archive?.error}
              </p>
            )}
          </div>
          {archive && pages > 1 && (
            <nav
              aria-label="Páginas de correos"
              className="flex items-center gap-2"
            >
              <Button
                size="sm"
                variant="ghost"
                disabled={page <= 1 || reading}
                onClick={() => setPage(shownPage - 1)}
              >
                Anterior
              </Button>
              <span
                className="text-muted-foreground text-xs tabular-nums"
                aria-live="polite"
              >
                {shownPage} de {pages}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={page >= pages || reading}
                onClick={() => setPage(shownPage + 1)}
              >
                Siguiente
              </Button>
            </nav>
          )}
        </div>
      }
    />
  );
}

function MailDetails({
  id,
  mail,
  source,
  total = mail.messages.length,
  toolbar,
  emptyText = "No hay correos completos en esta memoria.",
}: {
  id: string;
  mail: MemoryMailBatch;
  source: string;
  total?: number;
  toolbar?: ReactNode;
  emptyText?: string;
}) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} className="mt-7 min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={headingId} className="font-medium text-sm wrap-anywhere">
          Correos de {source || "esta memoria"}
        </h3>
        <p className="text-muted-foreground text-xs tabular-nums">
          {mailCount(total)}
        </p>
      </div>
      {mail.partial && (
        <p className="mt-1 text-muted-foreground text-xs">
          La importación quedó incompleta. Se muestran los correos completos.
        </p>
      )}
      {toolbar}
      {mail.messages.length ? (
        <div className="mt-3 min-w-0 rounded-xl border border-border">
          <table
            aria-labelledby={headingId}
            className="w-full table-fixed border-collapse text-left text-sm"
          >
            <thead className="border-b border-border bg-muted/40 text-muted-foreground text-xs">
              <tr>
                <th scope="col" className={tableHeading}>
                  Asunto
                </th>
                <th
                  scope="col"
                  className={cn(tableHeading, "hidden w-[23%] @2xl:table-cell")}
                >
                  Remitente
                </th>
                <th
                  scope="col"
                  className={cn(tableHeading, "hidden w-32 @2xl:table-cell")}
                >
                  Recibido
                </th>
                <th
                  scope="col"
                  className={cn(tableHeading, "hidden w-20 @2xl:table-cell")}
                >
                  Lectura
                </th>
                <th scope="col" className={cn(tableHeading, "w-12 @2xl:w-16")}>
                  <span className="sr-only @2xl:not-sr-only">Abrir</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {mail.messages.map((message) => {
                const subject = message.subject?.trim() || "Sin asunto";
                const sender = message.from?.emailAddress;
                const senderName = sender?.name?.trim();
                const address = sender?.address?.trim();
                const read =
                  message.isRead == null
                    ? "—"
                    : message.isRead
                      ? "Leído"
                      : "Sin leer";
                const link = memoryWebLink(message.webLink);
                return (
                  <tr key={message.offset}>
                    <th
                      scope="row"
                      className={cn(tableCell, "wrap-anywhere font-normal")}
                    >
                      <p className="font-medium">{subject}</p>
                      {message.bodyPreview && (
                        <p className="mt-1 line-clamp-2 text-muted-foreground text-xs">
                          {message.bodyPreview}
                        </p>
                      )}
                      <div className="mt-2 text-muted-foreground text-xs @2xl:hidden">
                        <p>{senderName || address || "Sin remitente"}</p>
                        {senderName && address && senderName !== address && (
                          <p>{address}</p>
                        )}
                        <p className="mt-0.5 tabular-nums">
                          <MemoryDate value={message.receivedDateTime} />
                          {message.isRead != null && <> · {read}</>}
                        </p>
                      </div>
                    </th>
                    <td
                      className={cn(
                        tableCell,
                        "hidden wrap-anywhere text-xs @2xl:table-cell",
                      )}
                    >
                      {senderName || address || "—"}
                      {senderName && address && senderName !== address && (
                        <p className="mt-0.5 text-muted-foreground">
                          {address}
                        </p>
                      )}
                    </td>
                    <td
                      className={cn(
                        tableCell,
                        "hidden text-muted-foreground text-xs tabular-nums @2xl:table-cell",
                      )}
                    >
                      <MemoryDate value={message.receivedDateTime} />
                    </td>
                    <td
                      className={cn(
                        tableCell,
                        "hidden text-xs @2xl:table-cell",
                        message.isRead === false
                          ? "font-medium"
                          : "text-muted-foreground",
                      )}
                    >
                      {read}
                    </td>
                    <td className={cn(tableCell, "px-1 text-center")}>
                      {link ? (
                        <a
                          aria-label={`Abrir correo: ${clip(subject)}`}
                          className={cn(
                            buttonVariants({
                              size: "icon-sm",
                              variant: "ghost",
                            }),
                            "min-h-10 min-w-10 @2xl:min-h-0 @2xl:min-w-0",
                          )}
                          href={link}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <IconExternalLink />
                        </a>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <PageEmpty>{emptyText}</PageEmpty>
      )}
    </section>
  );
}

/** A memory's words, cut short enough to name the switch beside them. */
function clip(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** The memory's words in a dialog. Saving rewrites them; the server records it as edited. */
function EditMemoryDialog({
  memory,
  saving,
  error,
  onSave,
  onClose,
}: {
  memory: MemoryRecord;
  saving: boolean;
  error: string | null;
  onSave: (content: string) => void;
  onClose: () => void;
}) {
  const [content, setContent] = useState(memory.content);
  const id = useId();
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Editar memoria</DialogTitle>
          <DialogDescription>{memory.provenance}</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Field>
            <FieldLabel className="sr-only" htmlFor={id}>
              Memoria
            </FieldLabel>
            <Textarea
              autoFocus
              id={id}
              maxLength={
                memory.formedBy === "import" && memory.content.length > 6000
                  ? undefined
                  : 6000
              }
              onChange={(event) => setContent(event.target.value)}
              rows={5}
              value={content}
            />
          </Field>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" variant="outline">
            Cancelar
          </Button>
          <Button
            disabled={saving || !content.trim()}
            onClick={() => onSave(content)}
            size="sm"
          >
            Guardar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
