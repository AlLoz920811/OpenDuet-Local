import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { conversationTitle } from "@/lib/channels/conversation-title";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { client } from "@/lib/client";
import { saveRoutineMutationOptions } from "@/lib/routines/mutations";
import type { RoutineRecord } from "@/lib/routines/queries";
import { queryClient } from "@/query-client";

type Draft =
  | { instruction: string; cron: string; timezone: string; nextRunAt: string }
  | { clarification: string };
type Frequency =
  | "daily"
  | "weekdays"
  | "weekly"
  | "monthly"
  | "interval"
  | "advanced";
const selectClass =
  "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
const days = [
  "Domingo",
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
];

function unpack(cron: string) {
  const [minute, hour, day, month, weekday] = cron.split(" ");
  const fixed = /^\d+$/.test(minute ?? "") && /^\d+$/.test(hour ?? "");
  let frequency: Frequency = "advanced";
  if (month === "*" && fixed) {
    if (day === "*" && weekday === "*") frequency = "daily";
    else if (day === "*" && weekday === "1-5") frequency = "weekdays";
    else if (day === "*" && /^[0-6]$/.test(weekday ?? "")) frequency = "weekly";
    else if (/^\d+$/.test(day ?? "") && weekday === "*") frequency = "monthly";
  } else if (
    /^\*\/(15|20|30)$/.test(minute ?? "") &&
    [hour, day, month, weekday].every((p) => p === "*")
  )
    frequency = "interval";
  return {
    frequency,
    time: fixed
      ? `${hour?.padStart(2, "0")}:${minute?.padStart(2, "0")}`
      : "09:00",
    weekday: frequency === "weekly" ? weekday : "1",
    day: frequency === "monthly" ? day : "1",
    interval: frequency === "interval" ? minute?.slice(2) : "30",
  };
}

export function RoutineEditor({
  routine,
  agentId,
  onClose,
}: {
  routine?: RoutineRecord;
  agentId?: string;
  onClose: () => void;
}) {
  const prefix = useId();
  const [request, setRequest] = useState("");
  const [instruction, setInstruction] = useState(routine?.instruction ?? "");
  const [cron, setCron] = useState(routine?.cron ?? "0 9 * * *");
  const [frequency, setFrequency] = useState<Frequency>(
    unpack(routine?.cron ?? "0 9 * * *").frequency,
  );
  const [timezone, setTimezone] = useState(
    routine?.timezone ?? "America/Mexico_City",
  );
  const [bot, setBot] = useState(routine?.agentId ?? agentId ?? "openduet");
  const [channel, setChannel] = useState(routine?.channel.id ?? "");
  const [enabled, setEnabled] = useState(routine?.enabled ?? true);
  const [notice, setNotice] = useState("");
  const [interpreted, setInterpreted] = useState(false);
  const agents = useQuery(agentListQueryOptions());
  const channels = useInfiniteQuery(channelListQueryOptions());
  const choices = (channels.data ?? []).filter(
    (c) => c.active && c.agentIds.includes(bot) && !c.taskId,
  );
  const save = useMutation(saveRoutineMutationOptions(queryClient));
  const preview = useMutation({
    mutationFn: () =>
      client("/api/routines/preview", "draft", {
        method: "POST",
        body: { request, timezone },
        fallback: "No se pudo interpretar el horario.",
      }) as Promise<Draft>,
    onSuccess: (draft) => {
      if ("clarification" in draft) {
        setNotice(draft.clarification);
        return;
      }
      setInstruction(draft.instruction);
      setCron(draft.cron);
      setFrequency(unpack(draft.cron).frequency);
      setTimezone(draft.timezone);
      setInterpreted(true);
      setNotice(
        `Horario interpretado. Próxima ejecución: ${new Date(draft.nextRunAt).toLocaleString("es-MX", { timeZone: draft.timezone })}. Revisa los campos antes de guardar.`,
      );
    },
  });
  const schedule = { ...unpack(cron), frequency };
  function changeSchedule(patch: Partial<ReturnType<typeof unpack>>) {
    const next = { ...schedule, ...patch };
    setFrequency(next.frequency);
    const [hour, minute] = next.time.split(":").map(Number);
    if (next.frequency === "advanced") return;
    if (next.frequency === "interval") setCron(`*/${next.interval} * * * *`);
    else
      setCron(
        `${minute} ${hour} ${next.frequency === "monthly" ? next.day : "*"} * ${next.frequency === "weekly" ? next.weekday : next.frequency === "weekdays" ? "1-5" : "*"}`,
      );
  }
  const busy = save.isPending || preview.isPending;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {routine ? "Editar tarea programada" : "Nueva tarea programada"}
          </DialogTitle>
          <DialogDescription>
            Describe una tarea recurrente o configura sus campos. Solo se
            programa cuando guardas.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(
              {
                id: routine?.id,
                agentId: bot,
                instruction,
                cron,
                timezone,
                channelId: channel,
                enabled,
              },
              { onSuccess: onClose },
            );
          }}
        >
          <DialogBody className="space-y-4 py-4">
            <div className="space-y-2">
              <label
                htmlFor={`${prefix}-request`}
                className="text-sm font-medium"
              >
                Describe la tarea y cuándo se repite
              </label>
              <Textarea
                id={`${prefix}-request`}
                value={request}
                disabled={busy}
                maxLength={3000}
                onChange={(e) => {
                  setRequest(e.target.value);
                  setInterpreted(false);
                  setNotice("");
                }}
                placeholder="Cada lunes a las 9:00, revisa mi calendario y prepara un resumen aquí."
              />
              <Button
                type="button"
                variant="outline"
                disabled={busy || request.trim().length < 5}
                onClick={() => {
                  setNotice("");
                  preview.mutate();
                }}
              >
                {preview.isPending
                  ? "Interpretando…"
                  : "Interpretar descripción"}
              </Button>
            </div>
            {notice ? (
              <p role="status" className="text-sm text-muted-foreground">
                {notice}
              </p>
            ) : null}
            <div className="space-y-2">
              <label
                htmlFor={`${prefix}-instruction`}
                className="text-sm font-medium"
              >
                Instrucciones
              </label>
              <Textarea
                id={`${prefix}-instruction`}
                required
                maxLength={2000}
                disabled={busy}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="Qué debe hacer el asistente en cada ejecución"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label
                  htmlFor={`${prefix}-frequency`}
                  className="text-sm font-medium"
                >
                  Frecuencia
                </label>
                <select
                  id={`${prefix}-frequency`}
                  className={selectClass}
                  value={schedule.frequency}
                  disabled={busy}
                  onChange={(e) =>
                    changeSchedule({ frequency: e.target.value as Frequency })
                  }
                >
                  <option value="daily">Todos los días</option>
                  <option value="weekdays">Lunes a viernes</option>
                  <option value="weekly">Cada semana</option>
                  <option value="monthly">Cada mes</option>
                  <option value="interval">Por intervalo</option>
                  <option value="advanced">Horario avanzado</option>
                </select>
              </div>
              {schedule.frequency !== "interval" &&
              schedule.frequency !== "advanced" ? (
                <div className="space-y-2">
                  <label
                    htmlFor={`${prefix}-time`}
                    className="text-sm font-medium"
                  >
                    Hora
                  </label>
                  <Input
                    id={`${prefix}-time`}
                    type="time"
                    required
                    disabled={busy}
                    value={schedule.time}
                    onChange={(e) => changeSchedule({ time: e.target.value })}
                  />
                </div>
              ) : null}
              {schedule.frequency === "weekly" ? (
                <div className="space-y-2">
                  <label
                    htmlFor={`${prefix}-weekday`}
                    className="text-sm font-medium"
                  >
                    Día de la semana
                  </label>
                  <select
                    id={`${prefix}-weekday`}
                    className={selectClass}
                    disabled={busy}
                    value={schedule.weekday}
                    onChange={(e) =>
                      changeSchedule({ weekday: e.target.value })
                    }
                  >
                    {days.map((day, i) => (
                      <option key={day} value={i}>
                        {day}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              {schedule.frequency === "monthly" ? (
                <div className="space-y-2">
                  <label
                    htmlFor={`${prefix}-day`}
                    className="text-sm font-medium"
                  >
                    Día del mes
                  </label>
                  <Input
                    id={`${prefix}-day`}
                    type="number"
                    min={1}
                    max={31}
                    required
                    disabled={busy}
                    value={schedule.day}
                    onChange={(e) => changeSchedule({ day: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">
                    Los días 29–31 se omiten en meses que no los tengan.
                  </p>
                </div>
              ) : null}
              {schedule.frequency === "interval" ? (
                <div className="space-y-2">
                  <label
                    htmlFor={`${prefix}-interval`}
                    className="text-sm font-medium"
                  >
                    Minutos entre ejecuciones
                  </label>
                  <select
                    id={`${prefix}-interval`}
                    className={selectClass}
                    disabled={busy}
                    value={schedule.interval}
                    onChange={(e) =>
                      changeSchedule({ interval: e.target.value })
                    }
                  >
                    {[15, 20, 30].map((n) => (
                      <option key={n} value={n}>
                        {n} minutos
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
            {schedule.frequency === "advanced" ? (
              <div className="space-y-2">
                <label
                  htmlFor={`${prefix}-cron`}
                  className="text-sm font-medium"
                >
                  Expresión cron
                </label>
                <Input
                  id={`${prefix}-cron`}
                  value={cron}
                  required
                  disabled={busy}
                  onChange={(e) => setCron(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Minuto, hora, día del mes, mes y día de la semana. Intervalo
                  mínimo: 15 minutos.
                </p>
              </div>
            ) : null}
            <div className="space-y-2">
              <label htmlFor={`${prefix}-zone`} className="text-sm font-medium">
                Zona horaria
              </label>
              <Input
                id={`${prefix}-zone`}
                value={timezone}
                required
                disabled={busy}
                onChange={(e) => setTimezone(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label htmlFor={`${prefix}-bot`} className="text-sm font-medium">
                Asistente
              </label>
              <select
                id={`${prefix}-bot`}
                className={selectClass}
                value={bot}
                disabled={busy || !!routine || !!agentId}
                onChange={(e) => {
                  setBot(e.target.value);
                  setChannel("");
                }}
              >
                {(agents.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <label
                htmlFor={`${prefix}-channel`}
                className="text-sm font-medium"
              >
                Chat de destino
              </label>
              <select
                id={`${prefix}-channel`}
                className={selectClass}
                value={channel}
                required
                disabled={busy}
                onChange={(e) => setChannel(e.target.value)}
              >
                <option value="">Selecciona dónde recibir el resultado</option>
                {routine &&
                !choices.some((c) => c.id === routine.channel.id) ? (
                  <option value={routine.channel.id}>
                    {routine.channel.name ?? "Chat actual"}
                  </option>
                ) : null}
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {conversationTitle(c).slice(0, 100)}
                  </option>
                ))}
              </select>
              {channels.hasNextPage ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={channels.isFetchingNextPage}
                  onClick={() => void channels.fetchNextPage()}
                >
                  Cargar más chats
                </Button>
              ) : null}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={enabled}
                disabled={busy}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Activar al guardar
            </label>
            {save.error || preview.error || channels.error || agents.error ? (
              <p role="alert" className="text-sm text-destructive">
                {save.error?.message ??
                  preview.error?.message ??
                  channels.error?.message ??
                  agents.error?.message}
              </p>
            ) : null}
            {request.trim() && !interpreted ? (
              <p className="text-xs text-muted-foreground">
                Interpreta la descripción para aplicarla, o borra ese texto y
                configura los campos manualmente.
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={
                busy ||
                !channel ||
                !instruction.trim() ||
                (!!request.trim() && !interpreted)
              }
            >
              {save.isPending ? "Guardando…" : "Guardar tarea"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
