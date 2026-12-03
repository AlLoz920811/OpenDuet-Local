import type { ObservedRole } from "@openbot/shared/multiagent-observability";
import type { CSSProperties, ReactNode } from "react";

// Light and dark variants use the same hue to identify the role across surfaces.
const roleColors = {
  orchestrator: ["#2843c7", "#879bff"],
  architect: ["#6d28b5", "#b89af7"],
  developer: ["#14748c", "#55c7e7"],
  testing: ["#25604b", "#7ad2aa"],
  software_qa: ["#8a3258", "#f3a2c2"],
  researcher: ["#087552", "#4bd9a4"],
  geospatial: ["#4f7217", "#abd954"],
  azure: ["#0064b5", "#6cb7ff"],
  operator: ["#8a562a", "#ddb183"],
  visual: ["#a42b8a", "#ee80cb"],
  memory: ["#16736e", "#55d0c5"],
  productivity: ["#b44229", "#ff9a73"],
  evaluator: ["#a61d45", "#ff81aa"],
  scout_prospector: ["#155b85", "#79c2ea"],
  scout_verifier: ["#17624b", "#7ed5b4"],
  scout_analyst: ["#69418e", "#c8a8eb"],
  director: ["#946110", "#ffcc61"],
  guionista: ["#49478c", "#aaa3e5"],
  artista: ["#b21b62", "#f98cc0"],
  tecnico_render: ["#83601f", "#eac581"],
  modelador: ["#4c617a", "#a6bbd6"],
  animador: ["#a7440b", "#ffa957"],
  optimizador: ["#237334", "#7ad78b"],
  programador: ["#243a65", "#90a9ea"],
  disenador: ["#7c3f73", "#d398cf"],
  auditor: ["#762d37", "#d88f9e"],
  publicador: ["#795f10", "#dcce66"],
  auxiliar: ["#59616d", "#b1bac9"],
} satisfies Record<ObservedRole, readonly [string, string]>;

export function agentColorStyle(role: string): CSSProperties {
  const [light, dark] = Object.hasOwn(roleColors, role)
    ? roleColors[role as ObservedRole]
    : roleColors.auxiliar;
  return { "--agent-color": light, "--agent-color-dark": dark } as CSSProperties;
}

export function AgentRoleLabel({
  role,
  children,
}: {
  role: string;
  children: ReactNode;
}) {
  if (!Object.hasOwn(roleColors, role)) return children;
  return (
    <span className="inline-flex max-w-full items-baseline gap-2">
      <span
        aria-hidden
        className="size-2.5 shrink-0 self-center rounded-full bg-[var(--agent-color)] dark:bg-[var(--agent-color-dark)]"
        data-agent-color={role}
        style={agentColorStyle(role)}
      />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}
