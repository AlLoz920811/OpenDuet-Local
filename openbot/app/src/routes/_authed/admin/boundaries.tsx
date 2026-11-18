import { UI_LOCALE } from "@/lib/locale";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PageSection, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isComposing } from "@/lib/composing";
import { saveActionPolicyMutationOptions } from "@/lib/computers/mutations";
import {
  type ActionPolicy,
  actionPolicyQueryOptions,
  type DryRunReport,
  dryRunActionPolicy,
  type PolicyMode,
} from "@/lib/computers/queries";
import { queryClient } from "@/query-client";

/**
 * CEL computer-action boundary editor. Rules are shown as the gateway evaluates them, and denied
 * actions are recorded in Audit with the matching rule.
 */

/**
 * Presets are concrete CEL rules, not a separate policy language.
 */
const PRESETS: { label: string; rule: string; cost?: string }[] = [
  {
    label: "Nunca envíes un formulario",
    // `key` is guarded by tool name so the clause short-circuits before it on actions that have no
    // keypress in them. Both tools that can press Enter are named: `computer_type` takes a `submit`
    // flag that presses it once the text is in, and a rule naming only `computer_key` left that door
    // open.
    rule: '(intent == "activate" && contains(element.name, "submit")) || ((tool.name == "computer_key" || tool.name == "computer_type") && key == "Enter")',
    cost: "También impide que el asistente pulse Enter en cualquier otro lugar. Un formulario puede enviarse al pulsar Enter en cualquiera de sus campos.",
  },
  {
    label: "Nunca escriba en un campo de contraseña",
    rule: 'intent == "type" && contains(element.name, "password")',
    cost: "No cubre campos de contraseña con otra etiqueta. La regla se aplica por coincidencia de etiqueta.",
  },
  {
    label: "Mantente alejado de las redes sociales",
    rule: 'intent == "navigate" && (contains(page.host, "facebook.com") || contains(page.host, "x.com"))',
    cost: "Solo estos dos servidores. Se permite un enlace que redirija a ellos desde otro sitio.",
  },
];

export const Route = createFileRoute("/_authed/admin/boundaries")({
  component: BoundariesPage,
});

function BoundariesPage() {
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState("");

  const [tested, setTested] = useState<{
    rule: string;
    report: DryRunReport;
  } | null>(null);
  const [testing, setTesting] = useState(false);

  const stored = useQuery(actionPolicyQueryOptions());
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));

  /*
   * The saved policy wins while a save is in flight and after it lands: the server normalises what
   * it stores, so what came back is the policy, not what was sent.
   */
  const policy = savePolicy.data ?? stored.data ?? null;
  const saving = savePolicy.isPending;

  const save = (next: ActionPolicy) => {
    setSaved(false);
    setProblem(null);
    savePolicy.mutate(next, {
      onError: (thrown: Error) => setProblem(thrown.message),
      onSuccess: () => setSaved(true),
    });
  };

  /*
   * A read that failed says so. This screen used to set "The boundary could not be read." itself;
   * since the read became a query, that sentence (or the server's own) is the query's error, and
   * without this the page sat on its title with nothing under it for as long as it was open.
   */
  const unreadable = problem ?? stored.error?.message ?? null;
  if (unreadable && !policy) {
    return (
      <PageShell title="Límites">
        <p className="mt-4 text-destructive text-sm" role="alert">
          {unreadable}
        </p>
      </PageShell>
    );
  }

  /* Nothing until the policy is known: a rule list that guesses is worse than a blank. */
  if (!policy) {
    return <PageShell title="Límites">{null}</PageShell>;
  }

  const addRule = (rule: string) => {
    const trimmed = rule.trim();
    if (!trimmed || policy.deny.includes(trimmed)) return;
    void save({ ...policy, deny: [...policy.deny, trimmed] });
    setDraft("");
    setTested(null);
  };

  /*
   * The rule as it would be in force — the current policy plus this draft — replayed over recent
   * recorded actions. Nothing is saved and nothing is decided; the reply names the actions the
   * addition would have decided differently, so the rule's real reach is known before it starts
   * refusing anybody.
   */
  const testRule = async (rule: string) => {
    const trimmed = rule.trim();
    if (!trimmed) return;
    setProblem(null);
    setTesting(true);
    try {
      const report = await dryRunActionPolicy({
        ...policy,
        deny: [...policy.deny, trimmed],
      });
      setTested({ rule: trimmed, report });
    } catch (thrown) {
      setProblem((thrown as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <PageShell
      description={
        <>
          Lo que un asistente puede y no puede hacer con su computadora. Cada
          acción se verifica antes de que ocurra.{" "}
          <Link className="underline" to="/admin/audit">
            Auditoría
          </Link>{" "}
          con la regla que los rechazó.
        </>
      }
      title="Límites"
    >
      <PageSection
        description="Parar la acción, o grabarla y dejarla pasar. Grabar le permite probar una regla sobre la actividad real antes de que se niegue a nada."
        title="Cuando una regla coincide"
      >
        <div className="mt-2 flex gap-2">
          {(["enforce", "dry-run"] as PolicyMode[]).map((mode) => (
            <Button
              key={mode}
              aria-pressed={policy.mode === mode}
              className={policy.mode === mode ? "bg-foreground/5" : undefined}
              disabled={saving}
              onClick={() => void save({ ...policy, mode })}
              size="sm"
              variant="outline"
            >
              {mode === "enforce" ? "Parar la acción" : "Grabarlo y permitirlo"}
            </Button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {policy.mode === "enforce"
            ? "El asistente se detiene y se le dice qué regla lo rechazó."
            : "No se detiene nada. Cada partido se registra como si se hubiera negado."}
        </p>
      </PageSection>

      <PageSection
        description={
          <>
            Un partido detiene la acción, y el asistente se le dice qué regla lo
            rechazó. Las reglas son CEL. <code>tool.name</code>,{" "}
            <code>intención</code>, <code>bot.id</code>, <code>actor.id</code>,{" "}
            <code>page.url</code>, <code>page.host</code>, el elemento, el{" "}
            <code>clave</code> presionado, el archivo, el <code>comando</code>{" "}
            corre, y <code>mcp.server</code>, <code>mcp.tool</code> y{" "}
            <code>mcp.effect</code> para herramientas externas.{" "}
            <code>initiator.kind</code> dice lo que comenzó la carrera:{" "}
            <code>persona</code>, <code>rutina de rutina</code> o{" "}
            <code>transferencia</code>. Una tarea programada actúa como su
            propietario, por lo que <code>actor.id</code> una regla que no puede
            ser evaluada cuenta como un partido, un tipo nunca deja una acción.
          </>
        }
        title="asistentes puede nunca"
      >
        {policy.deny.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            No hay reglas, todas las acciones están permitidas y grabadas.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-border rounded-md border border-border">
            {policy.deny.map((rule) => (
              <li
                className="flex items-center justify-between gap-4 px-3 py-2"
                key={rule}
              >
                <code className="min-w-0 break-all font-mono text-xs">
                  {rule}
                </code>
                <Button
                  disabled={saving}
                  onClick={() =>
                    void save({
                      ...policy,
                      deny: policy.deny.filter((one) => one !== rule),
                    })
                  }
                  size="sm"
                  variant="ghost"
                >
                  Quitar
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 flex gap-2">
          <Input
            aria-label="Una regla, escrita en CEL"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="min-w-0 flex-1 font-mono text-xs"
            onChange={(event) => {
              setDraft(event.target.value);
              setSaved(false);
              setTested(null);
            }}
            onKeyDown={(event) => {
              // Not the Enter that confirms a composed character, which would put a half-typed
              // rule into the policy in force.
              if (event.key === "Enter" && !isComposing(event)) addRule(draft);
            }}
            placeholder='tool.name == "computer_click" && contains(element.name, "submit")'
            value={draft}
          />
          <Button
            disabled={testing || draft.trim().length === 0}
            onClick={() => void testRule(draft)}
            size="sm"
            variant="outline"
          >
            {testing ? "Probando…" : "Prueba primero"}
          </Button>
          <Button
            disabled={saving || draft.trim().length === 0}
            onClick={() => addRule(draft)}
            size="sm"
          >
            Añádase la regla
          </Button>
        </div>

        {tested ? <DryRunResult report={tested.report} /> : null}

        <ul className="mt-3 space-y-2">
          {PRESETS.map((preset) => (
            <li className="flex items-start gap-3" key={preset.rule}>
              <Button
                className="shrink-0"
                disabled={saving || policy.deny.includes(preset.rule)}
                onClick={() => addRule(preset.rule)}
                size="sm"
                variant="outline"
              >
                {preset.label}
              </Button>
              {preset.cost ? (
                <span className="pt-1 text-xs text-muted-foreground">
                  {preset.cost}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </PageSection>

      <PageSection
        description="Se aplica a cualquier cosa que la lista anterior no haya atrapado. Una lista vacía aquí no permite nada, y cada acción es rechazada."
        title="De lo contrario, pueden"
      >
        <ul className="mt-2 space-y-1">
          {policy.allow.map((rule) => (
            <li className="font-mono text-xs text-muted-foreground" key={rule}>
              {rule === "true"
                ? "verdadero, cualquier cosa no rechazada arriba"
                : rule}
            </li>
          ))}
        </ul>
      </PageSection>

      <p className="mt-8 text-muted-foreground text-xs">
        {problem ? (
          <span className="text-destructive" role="alert">
            {problem}
          </span>
        ) : saved ? (
          "Se aplica a la siguiente acción cualquier asistente toma."
        ) : (
          "Los cambios se aplican a la siguiente acción cualquier asistente toma. Se quedan después de un reinicio."
        )}
      </p>
    </PageShell>
  );
}

/**
 * What the tested rule would have done to actions already on the trail.
 *
 * Says the number over everything scanned first, because the list below it is capped and a reader
 * who stops at the rows should not believe the rows are the whole answer.
 */
function DryRunResult({ report }: { report: DryRunReport }) {
  if (report.scanned === 0) {
    return (
      <p className="mt-2 text-xs text-muted-foreground" role="status">
        La regla es válida. Aún no hay acciones registradas para probarla.
        Podrás ver con qué acciones coincide cuando los asistentes trabajen.
      </p>
    );
  }

  return (
    <div className="mt-2" role="status">
      <p className="text-xs text-muted-foreground">
        {report.wouldRefuse === 0
          ? `Pruebas sobre el último ${report.scanned} de las acciones registradas. Esta regla no habría rechazado ninguna. Puede que aún coincida con las futuras.`
          : `Probada en el último ${report.scanned} de las acciones registradas. Esta regla habría rechazado el ${report.wouldRefuse}.`}
      </p>
      {report.changes.length > 0 ? (
        <ul className="mt-2 divide-y divide-border rounded-md border border-border">
          {report.changes.map((change) => (
            <li className="px-3 py-2" key={change.id}>
              <p className="text-xs">
                <span className="font-medium">
                  {change.would === "refused"
                    ? "Se negaría."
                    : "Lo permitiré ahora."}
                </span>{" "}
                <code className="font-mono">{change.action}</code>
                {change.element?.name ? <> en “{change.element.name}”</> : null}
                {change.command ? (
                  <>
                    {" "}
                    corriendo.{" "}
                    <code className="font-mono">{change.command}</code>
                  </>
                ) : null}
                {change.file ? <> tocando {change.file}</> : null}
              </p>
              <p className="mt-0.5 text-muted-foreground text-xs">
                {change.bot}
                {change.page ? <> · {change.page}</> : null} ·{" "}
                {new Date(change.createdAt).toLocaleString(UI_LOCALE)}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {report.wouldRefuse > report.changes.length ? (
        <p className="mt-1 text-muted-foreground text-xs">
          Mostrando el primero {report.changes.length}. El total anterior
          incluye todas las comprobaciones.
        </p>
      ) : null}
    </div>
  );
}
