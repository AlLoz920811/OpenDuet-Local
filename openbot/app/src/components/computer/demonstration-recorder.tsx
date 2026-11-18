import { UI_LOCALE } from "@/lib/locale";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { SkillFields } from "@/components/skills/skill-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { channelListQueryOptions } from "@/lib/channels/queries";
import {
  type Demonstration,
  type DemonstrationDraft,
  type DemonstrationRoutine,
  deleteDemonstration,
  demonstrationKeys,
  demonstrationsQueryOptions,
  draftDemonstration,
  publishDemonstration,
  scheduleDemonstration,
  startDemonstration,
  stopDemonstration,
} from "@/lib/demonstrations";
import {
  grantPlugin,
  invalidatePlugins,
  saveSkillMutationOptions,
} from "@/lib/plugins/mutations";
import { routineKeys } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";

/** Seconds left before the server stops a recording, ticking once a second. */
function useSecondsLeft(expiresAt: string | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  if (!expiresAt) return null;
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
}

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const SCHEDULES = [
  { label: "Todos los días de semana a las 09:00", cron: "0 9 * * 1-5" },
  { label: "Todos los días a las 09:00", cron: "0 9 * * *" },
  { label: "Todos los lunes a las 09:00", cron: "0 9 * * 1" },
  { label: "Cada hora", cron: "0 * * * *" },
] as const;

/** Save the demonstrated path as a routine that reruns the published skill. */
function ScheduleSkill({
  recording,
  onDone,
}: {
  recording: Demonstration;
  onDone: () => void;
}) {
  const id = useId();
  const [cron, setCron] = useState<string>(SCHEDULES[0].cron);
  const [custom, setCustom] = useState("");
  const [channelId, setChannelId] = useState("");
  const [inputs, setInputs] = useState("");
  const [scheduled, setScheduled] = useState<DemonstrationRoutine | null>(null);
  const channels = useInfiniteQuery(channelListQueryOptions());
  const botChannels = (channels.data ?? []).filter(
    (channel) => channel.active && channel.agentIds.includes(recording.botId),
  );
  const timezone = Intl.DateTimeFormat(UI_LOCALE).resolvedOptions().timeZone;
  const schedule = useMutation({
    mutationFn: () =>
      scheduleDemonstration(recording.id, {
        cron: cron === "custom" ? custom : cron,
        timezone,
        ...(channelId ? { channelId } : {}),
        ...(inputs.trim() ? { inputs } : {}),
      }),
    onSuccess: async (routine) => {
      setScheduled(routine);
      await queryClient.invalidateQueries({ queryKey: routineKeys.all });
    },
  });
  if (scheduled)
    return (
      <p className="w-full text-xs">
        Programado. /{recording.skillSlug} próximas carreras{" "}
        {new Date(scheduled.nextRunAt).toLocaleString(UI_LOCALE)}.{" "}
        <Link to="/routines" className="underline">
          Ver rutinas
        </Link>{" "}
        <button type="button" className="underline" onClick={onDone}>
          Cerrar
        </button>
      </p>
    );
  return (
    <form
      className="grid w-full gap-2 rounded-md border p-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        schedule.mutate();
      }}
    >
      <label htmlFor={`${id}-when`} className="grid gap-1">
        Cuando se ejecuta ({timezone})
        <select
          id={`${id}-when`}
          className="h-8 rounded-md border bg-background px-2"
          value={cron}
          onChange={(event) => setCron(event.target.value)}
        >
          {SCHEDULES.map((option) => (
            <option key={option.cron} value={option.cron}>
              {option.label}
            </option>
          ))}
          <option value="custom">Expresión cron personalizada</option>
        </select>
      </label>
      {cron === "custom" && (
        <label htmlFor={`${id}-cron`} className="grid gap-1">
          Cron (minuto día de la hora del mes de semana)
          <Input
            id={`${id}-cron`}
            required
            maxLength={120}
            value={custom}
            onChange={(event) => setCustom(event.target.value)}
            placeholder="30 8 * * 1-5"
          />
        </label>
      )}
      <label htmlFor={`${id}-channel`} className="grid gap-1">
        Informe en inglés
        <select
          id={`${id}-channel`}
          className="h-8 rounded-md border bg-background px-2"
          value={channelId}
          onChange={(event) => setChannelId(event.target.value)}
        >
          <option value="">Esta asistente es la única conversación.</option>
          {botChannels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {channel.name}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={`${id}-inputs`} className="grid gap-1">
        Entradas para cada carrera (opcional)
        <Input
          id={`${id}-inputs`}
          maxLength={1000}
          value={inputs}
          onChange={(event) => setInputs(event.target.value)}
          placeholder="input_1: facturas del mes pasado"
        />
      </label>
      {schedule.error && (
        <p role="alert" className="text-destructive">
          {schedule.error.message}
        </p>
      )}
      <div className="flex gap-2">
        {/* Base UI's Button defaults to type="button", which never submits the form. */}
        <Button
          size="sm"
          type="submit"
          disabled={schedule.isPending || (cron === "custom" && !custom.trim())}
        >
          Cuadro
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onDone}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
export function DemonstrationRecorder({
  botId,
  driving,
  onRecordingChange,
}: {
  botId: string;
  driving: boolean;
  onRecordingChange: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState("");
  const [draft, setDraft] = useState<DemonstrationDraft | null>(null);
  const [savedSlug, setSavedSlug] = useState("");
  const [saveError, setSaveError] = useState<Error | null>(null);
  const recordings = useQuery(demonstrationsQueryOptions(botId));
  const active = recordings.data?.find(
    (recording) => recording.status === "recording",
  );
  const [scheduling, setScheduling] = useState("");
  const secondsLeft = useSecondsLeft(active?.expiresAt);
  const refresh = async () => {
    await queryClient.invalidateQueries({
      queryKey: demonstrationKeys.bot(botId),
    });
  };
  /*
   * The server stops a recording at ten minutes. When the countdown runs out, or a poll shows the
   * active recording gone, re-read and reconnect the stream so it stops carrying the recording id.
   */
  const wasActive = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (wasActive.current && !active) onRecordingChange();
    wasActive.current = active?.id;
  }, [active, onRecordingChange]);
  useEffect(() => {
    if (secondsLeft === 0)
      void queryClient.invalidateQueries({
        queryKey: demonstrationKeys.bot(botId),
      });
  }, [secondsLeft, botId]);
  const start = useMutation({
    mutationFn: () => startDemonstration(botId, title),
    onSuccess: async () => {
      await refresh();
      onRecordingChange();
    },
  });
  const stop = useMutation({
    mutationFn: (recordingId: string) => stopDemonstration(recordingId),
    onSuccess: async () => {
      await refresh();
      onRecordingChange();
    },
  });
  const generate = useMutation({
    mutationFn: draftDemonstration,
    onSuccess: async (value) => {
      setDraft(value);
      setSavedSlug("");
      setSaveError(null);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: deleteDemonstration,
    onSuccess: async () => {
      await refresh();
      onRecordingChange();
    },
  });
  const save = useMutation(saveSkillMutationOptions(queryClient));
  return (
    <section className="mt-4 grid gap-3 rounded-lg border p-4 text-left">
      <div>
        <h3 className="font-semibold">
          Enseñe un flujo de trabajo del navegador
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Tome el control, registre los pasos, luego revise la habilidad que
          redactó. Los valores y las imágenes clasificadas no se registran. La
          grabación se detiene después de diez minutos.
        </p>
      </div>
      {active ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm">
            Grabación {active.title} · {active.actions.length} medidas adoptadas
          </span>
          {secondsLeft !== null && (
            <span
              aria-live={secondsLeft <= 60 ? "polite" : "off"}
              className={
                secondsLeft <= 60
                  ? "text-sm font-medium text-destructive tabular-nums"
                  : "text-sm text-muted-foreground tabular-nums"
              }
            >
              {secondsLeft > 0
                ? `${clock(secondsLeft)} izquierda`
                : "El límite de tiempo alcanzado."}
            </span>
          )}
          <Button
            size="sm"
            disabled={stop.isPending}
            onClick={() => stop.mutate(active.id)}
          >
            Deja de grabar
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            start.mutate();
          }}
        >
          <label htmlFor={id} className="grid grow gap-1 text-xs">
            Nombre del flujo de trabajo
            <Input
              id={id}
              required
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Encontrar una factura"
            />
          </label>
          {/* Base UI's Button defaults to type="button", which never submits the form. */}
          <Button
            size="sm"
            type="submit"
            disabled={!driving || start.isPending || !title.trim()}
          >
            Registre sus pasos
          </Button>
          {!driving && (
            <p className="w-full text-xs text-muted-foreground">
              Tome el control del navegador para iniciar la grabación.
            </p>
          )}
        </form>
      )}
      {(start.error ||
        stop.error ||
        generate.error ||
        remove.error ||
        recordings.error) && (
        <p role="alert" className="text-sm text-destructive">
          {start.error?.message ||
            stop.error?.message ||
            generate.error?.message ||
            remove.error?.message ||
            recordings.error?.message}
        </p>
      )}
      {recordings.data
        ?.filter((recording) => recording.status !== "recording")
        .slice(0, 5)
        .map((recording) => (
          <div
            key={recording.id}
            className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-sm"
          >
            <span>
              {recording.title} · {recording.actions.length} medidas adoptadas
              {recording.reachedTimeLimit && (
                <span className="text-xs text-muted-foreground">
                  {" "}
                  · detenido en el límite de diez minutos
                </span>
              )}
            </span>
            <div className="flex gap-2">
              {recording.status === "published" && recording.skillSlug ? (
                <>
                  <Link
                    to="/capabilities/skills"
                    search={{ edit: recording.skillSlug }}
                    className="text-xs underline"
                  >
                    Editar /{recording.skillSlug}
                  </Link>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setScheduling((current) =>
                        current === recording.id ? "" : recording.id,
                      )
                    }
                  >
                    Corre en un horario
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!recording.actions.length || generate.isPending}
                  onClick={() => generate.mutate(recording.id)}
                >
                  Proyecto de propuesta de expertos
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={remove.isPending}
                onClick={() => remove.mutate(recording.id)}
              >
                Eliminar
              </Button>
            </div>
            {scheduling === recording.id && (
              <ScheduleSkill
                recording={recording}
                onDone={() => setScheduling("")}
              />
            )}
          </div>
        ))}
      {draft && (
        <div className="grid gap-3 border-t pt-4">
          <h3 className="font-semibold">Revisar y editar la habilidad</h3>
          <p className="text-xs text-muted-foreground">
            Renombrar las entradas y decir cuál debe ser el resultado.
          </p>
          <SkillFields
            key={draft.sourceRecordingId}
            defaultValues={draft}
            submitLabel="Guardar y utilizar con este asistente"
            error={saveError || save.error}
            onCancel={() => setDraft(null)}
            onSubmit={async (values) => {
              setSaveError(null);
              try {
                await save.mutateAsync(values);
                await grantPlugin({
                  kind: "skill",
                  ref: values.slug,
                  agentId: botId,
                });
                await publishDemonstration(
                  draft.sourceRecordingId,
                  values.slug,
                );
                await invalidatePlugins(queryClient);
                await refresh();
                setSavedSlug(values.slug);
                setDraft(null);
              } catch (error) {
                setSaveError(
                  error instanceof Error
                    ? error
                    : new Error("No pude salvar la habilidad."),
                );
                await refresh();
              }
            }}
          />
        </div>
      )}
      {savedSlug && (
        <p className="text-sm">
          /{savedSlug} está listo en este asistente. Escribelo en la
          conversación con tus entradas, o elige Ejecutar en un horario para que
          sea una rutina.
        </p>
      )}
    </section>
  );
}
