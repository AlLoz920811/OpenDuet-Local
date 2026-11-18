import {
  OUTLOOK_ACCOUNT_KEYS,
  OUTLOOK_ACCOUNTS,
  type OutlookAccount,
  type OutlookMessageBody,
  type OutlookTablePage,
} from "@openbot/shared/outlook-table";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { client } from "@/lib/client";
import { UI_LOCALE } from "@/lib/locale";
import { memoryKeys } from "@/lib/memory";
import { memoryWebLink } from "@/lib/memory-mail";

const date = z.iso.date();
export const outlookTableParameters = z.object({
  account: z.enum(OUTLOOK_ACCOUNT_KEYS).optional(),
  from: date.optional(),
  through: date.optional(),
});

const dateTime = new Intl.DateTimeFormat(UI_LOCALE, {
  dateStyle: "medium",
  timeStyle: "short",
});
const number = new Intl.NumberFormat(UI_LOCALE);

function dayBoundary(value: string, days = 0) {
  const day = new Date(`${value}T00:00:00`);
  day.setDate(day.getDate() + days);
  day.setHours(0, 0, 0, 0);
  return day.toISOString();
}

const noFilters = { account: "", from: "", through: "", page: 1 } as const;
type Filters = {
  account: OutlookAccount | "";
  from: string;
  through: string;
  page: number;
};
type OutlookMail = OutlookTablePage["messages"][number];

export function OutlookTable({
  initial,
}: {
  initial: z.infer<typeof outlookTableParameters>;
}) {
  const heading = useId();
  const [filters, setFilters] = useState<Filters>({ ...noFilters, ...initial });
  const [selected, setSelected] = useState<OutlookMail | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const { account, from, through, page } = filters;
  const invalidRange = Boolean(from && through && from > through);
  const invalidDate =
    (from !== "" && !date.safeParse(from).success) ||
    (through !== "" && !date.safeParse(through).success);
  const valid = !invalidRange && !invalidDate;
  const query = useQuery<OutlookTablePage>({
    queryKey: [
      ...memoryKeys.all,
      "outlook-table",
      account,
      from,
      through,
      page,
    ],
    enabled: valid,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === account &&
      previousQuery.queryKey[3] === from &&
      previousQuery.queryKey[4] === through
        ? previous
        : undefined,
    queryFn: ({ signal }) => {
      const search = new URLSearchParams({ page: String(page) });
      if (account) search.set("account", account);
      if (from) search.set("from", dayBoundary(from));
      if (through) search.set("before", dayBoundary(through, 1));
      return client<OutlookTablePage>(
        `/api/memory/outlook-table?${search}`,
        "outlook",
        { signal, fallback: "No se pudieron cargar los correos de Outlook." },
      );
    },
    staleTime: 30_000,
    refetchInterval: (current) =>
      current.state.data?.archives.some(({ state }) => state === "importing")
        ? 3000
        : false,
  });
  const data = query.data;
  const archiveStates = data?.archives.filter(
    (archive) => !account || archive.account === account,
  );
  const importing = archiveStates?.some(({ state }) => state === "importing");
  const interrupted = archiveStates?.some(({ state }) => state === "error");
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  function change(next: Partial<Filters>) {
    setFilters((current) => ({ ...current, page: 1, ...next }));
  }

  return (
    <section
      aria-label="Correos de Outlook"
      className="@container my-2 w-full min-w-0"
      data-slot="outlook-table"
    >
      {selected && (
        <OutlookMessage
          mail={selected}
          onBack={() => {
            setSelected(null);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
      <div className="space-y-3" hidden={selected !== null}>
        <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="font-semibold text-foreground text-sm" id={heading}>
            Correos de Outlook
          </h3>
          {data && (
            <p
              className="text-muted-foreground text-xs tabular-nums"
              role="status"
            >
              {number.format(data.total)}{" "}
              {data.total === 1 ? "correo" : "correos"}
            </p>
          )}
        </header>
        <div className="grid min-w-0 grid-cols-2 gap-2.5 @lg:grid-cols-[1.25fr_1fr_1fr]">
          <label className="col-span-2 grid min-w-0 gap-1 text-muted-foreground text-xs @lg:col-span-1">
            Cuenta
            <select
              className="h-10 w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-foreground text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              value={account}
              onChange={(event) =>
                change({
                  account: event.currentTarget.value as Filters["account"],
                })
              }
            >
              <option value="">Ambas cuentas</option>
              {OUTLOOK_ACCOUNT_KEYS.map((key) => (
                <option key={key} value={key}>
                  {OUTLOOK_ACCOUNTS[key]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-muted-foreground text-xs">
            Desde
            <Input
              aria-invalid={!valid || undefined}
              className="h-10 text-foreground"
              max={through || undefined}
              onChange={(event) => change({ from: event.currentTarget.value })}
              type="date"
              value={from}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-muted-foreground text-xs">
            Hasta
            <Input
              aria-invalid={!valid || undefined}
              className="h-10 text-foreground"
              min={from || undefined}
              onChange={(event) =>
                change({ through: event.currentTarget.value })
              }
              type="date"
              value={through}
            />
          </label>
        </div>
        {(account || from || through) && (
          <Button
            className="h-8"
            onClick={() => setFilters(noFilters)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Limpiar filtros
          </Button>
        )}
        {!valid ? (
          <p className="text-destructive text-sm" role="alert">
            {invalidDate
              ? "Elige fechas válidas."
              : "La fecha de inicio debe ser igual o anterior a la fecha final."}
          </p>
        ) : query.isPending ? (
          <p className="text-muted-foreground text-sm" role="status">
            Cargando correos…
          </p>
        ) : query.isError ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-destructive text-sm" role="alert">
              No se pudieron cargar los correos de Outlook.
            </p>
            <Button
              onClick={() => void query.refetch()}
              size="sm"
              variant="outline"
            >
              Reintentar
            </Button>
          </div>
        ) : (
          <>
            {!archiveStates?.length && (
              <p className="text-muted-foreground text-sm">
                Todavía no hay correos importados para esta selección.{" "}
                <Link className="underline underline-offset-4" to="/memory">
                  Abrir Memoria
                </Link>
              </p>
            )}
            {importing && (
              <p className="text-muted-foreground text-xs" role="status">
                La importación continúa. Se muestran los correos disponibles.
              </p>
            )}
            {interrupted && (
              <p className="text-muted-foreground text-xs">
                La importación quedó incompleta. Puedes reintentarla en{" "}
                <Link className="underline underline-offset-4" to="/memory">
                  Memoria
                </Link>
                .
              </p>
            )}
            {data?.messages.length ? (
              <div className="overflow-hidden rounded-xl border border-border">
                <table
                  aria-labelledby={heading}
                  className="w-full table-fixed border-collapse text-left text-sm"
                >
                  <thead className="border-border border-b bg-muted/40 text-muted-foreground text-xs">
                    <tr>
                      <th className="px-3 py-2 font-medium" scope="col">
                        Asunto
                      </th>
                      <th
                        className="hidden w-[22%] px-3 py-2 font-medium @lg:table-cell"
                        scope="col"
                      >
                        Remitente
                      </th>
                      <th
                        className="hidden w-[21%] px-3 py-2 font-medium @lg:table-cell"
                        scope="col"
                      >
                        Cuenta
                      </th>
                      <th
                        className="hidden w-[24%] px-3 py-2 font-medium @lg:table-cell"
                        scope="col"
                      >
                        Recibido
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.messages.map((mail) => (
                      <OutlookTableRow
                        key={mail.id}
                        mail={mail}
                        onOpen={(button) => {
                          opener.current = button;
                          setSelected(mail);
                        }}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : archiveStates?.length ? (
              <p className="text-muted-foreground text-sm">
                No hay correos que coincidan con estos filtros.
              </p>
            ) : null}
            {data && pages > 1 && (
              <nav
                aria-label="Páginas de correos de Outlook"
                className="flex flex-wrap items-center justify-end gap-2"
              >
                <Button
                  className="h-9"
                  disabled={data.page <= 1}
                  onClick={() => {
                    if (!query.isPlaceholderData)
                      change({ page: data.page - 1 });
                  }}
                  size="sm"
                  variant="outline"
                >
                  Anterior
                </Button>
                <span
                  className="text-muted-foreground text-xs tabular-nums"
                  role="status"
                >
                  {number.format(data.page)} de {number.format(pages)}
                </span>
                <Button
                  className="h-9"
                  disabled={data.page >= pages}
                  onClick={() => {
                    if (!query.isPlaceholderData)
                      change({ page: data.page + 1 });
                  }}
                  size="sm"
                  variant="outline"
                >
                  Siguiente
                </Button>
              </nav>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function OutlookTableRow({
  mail,
  onOpen,
}: {
  mail: OutlookMail;
  onOpen: (button: HTMLButtonElement) => void;
}) {
  const subject = mail.subject?.trim() || "Sin asunto";
  const sender =
    mail.senderName || mail.senderAddress || "Remitente desconocido";
  const account = OUTLOOK_ACCOUNTS[mail.account];
  const received = mail.receivedAt ? (
    <time dateTime={mail.receivedAt}>
      {dateTime.format(new Date(mail.receivedAt))}
    </time>
  ) : (
    "Sin fecha"
  );
  const metadataCell =
    "hidden px-3 py-2.5 align-top text-muted-foreground text-xs wrap-anywhere @lg:table-cell";
  return (
    <tr>
      <td className="px-3 py-2.5 align-top font-medium wrap-anywhere">
        <button
          className="rounded-sm text-left underline-offset-4 wrap-anywhere hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={(event) => onOpen(event.currentTarget)}
          type="button"
        >
          {subject}
        </button>
        <div className="mt-0.5 grid gap-0.5 font-normal text-muted-foreground text-xs @lg:hidden">
          <span>{sender}</span>
          <span>
            {account} · {received}
          </span>
        </div>
      </td>
      <td className={metadataCell}>{sender}</td>
      <td className={metadataCell}>{account}</td>
      <td className={metadataCell}>{received}</td>
    </tr>
  );
}

function OutlookMessage({
  mail,
  onBack,
}: {
  mail: OutlookMail;
  onBack: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const query = useQuery({
    queryKey: [...memoryKeys.all, "outlook-message", mail.id],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        memoryId: mail.memoryId,
        messageId: mail.messageId,
      });
      return client<OutlookMessageBody>(
        `/api/memory/outlook-message?${params}`,
        "outlook",
        { signal, fallback: "No se pudo abrir este correo." },
      );
    },
    gcTime: 0,
    retry: false,
  });
  const link = memoryWebLink(mail.webLink);
  return (
    <article className="min-w-0 space-y-3" data-slot="outlook-message">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button onClick={onBack} variant="outline">
          Volver a la tabla
        </Button>
        {link && (
          <a
            className="rounded-sm text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
            href={link}
            rel="noreferrer"
            target="_blank"
          >
            Abrir en Outlook
          </a>
        )}
      </div>
      <header className="space-y-1 border-border border-b pb-3">
        <h3
          className="font-semibold text-base text-foreground wrap-anywhere"
          ref={heading}
          tabIndex={-1}
        >
          {mail.subject?.trim() || "Sin asunto"}
        </h3>
        <p className="text-muted-foreground text-sm wrap-anywhere">
          {mail.senderName || mail.senderAddress || "Remitente desconocido"}
          {mail.senderName && mail.senderAddress && ` · ${mail.senderAddress}`}
        </p>
        <p className="text-muted-foreground text-xs">
          {OUTLOOK_ACCOUNTS[mail.account]}
          {mail.receivedAt && (
            <>
              {" · "}
              <time dateTime={mail.receivedAt}>
                {dateTime.format(new Date(mail.receivedAt))}
              </time>
            </>
          )}
        </p>
      </header>
      {query.isPending ? (
        <p className="text-muted-foreground text-sm" role="status">
          Cargando el mensaje…
        </p>
      ) : query.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-destructive text-sm" role="alert">
            {query.error.message}
          </p>
          <Button
            onClick={() => void query.refetch()}
            size="sm"
            variant="outline"
          >
            Reintentar
          </Button>
        </div>
      ) : (
        <>
          {query.data.bodyTruncated && (
            <p className="text-muted-foreground text-sm">
              Vista parcial. Abre el correo en Outlook para leerlo completo.
            </p>
          )}
          <p className="max-w-prose whitespace-pre-wrap type-message wrap-anywhere">
            {query.data.body.trim() ||
              "Este correo no tiene texto para mostrar."}
          </p>
        </>
      )}
    </article>
  );
}
