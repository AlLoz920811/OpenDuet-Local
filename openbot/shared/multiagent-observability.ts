/** Read-only contracts shared by the harness API and its observability surface. */
export type SpecialistRole =
  | "architect"
  | "developer"
  | "testing"
  | "software_qa"
  | "researcher"
  | "geospatial"
  | "azure"
  | "operator"
  | "visual"
  | "memory"
  | "productivity"
  | "scout_prospector"
  | "scout_verifier"
  | "scout_analyst"
  | "director"
  | "guionista"
  | "artista"
  | "modelador"
  | "animador"
  | "tecnico_render"
  | "optimizador"
  | "programador"
  | "disenador"
  | "auditor"
  | "publicador"
  | "auxiliar";
export type ObservedRole = SpecialistRole | "orchestrator" | "evaluator";
export type WorkflowActivity = {
  id: string;
  status: Exclude<WorkStatus, "reviewing">;
  canResume?: boolean;
  scout?: import("./workflow-widgets").ScoutOpportunity[];
  scheduleFields?: import("./workflow-widgets").ScheduleField[];
  tasks: {
    id: string;
    role: SpecialistRole;
    model: string;
    objective: string;
    requiredTools: string[];
    dependsOn: string[];
    status: WorkStatus;
    started: boolean;
    resultSummary?: string;
    evaluation?: "accepted" | "rejected";
    evidenceCount?: number;
    tests?: { id: string; exitCode?: number; timedOut?: boolean }[];
    calls: {
      id: string;
      name: string;
      media?: import("./creative-media").CreativeMedia;
      quote?: boolean;
      widget?: import("./workflow-widgets").WorkflowWidget;
      state:
        | "pending"
        | "executing"
        | "completed"
        | "waiting"
        | "uncertain"
        | "failed"
        | "reused";
    }[];
  }[];
};
export type WorkStatus =
  | "pending"
  | "running"
  | "reviewing"
  | "completed"
  | "waiting"
  | "failed"
  | "cancelled";
export type TaskSummary = {
  id: string;
  role: SpecialistRole;
  objective: string;
  status: WorkStatus;
  dependsOn: string[];
  attempt: number;
  model?: string;
  pendingAction?: { callId: string; tool: string }[];
  uncertainActions?: string[];
};
export type WorkflowSummary = {
  id: string;
  botId: string;
  objective: string;
  status: Exclude<WorkStatus, "reviewing">;
  createdAt: string;
  updatedAt: string;
  tasks: TaskSummary[];
};
export type WorkflowDetail = Omit<WorkflowSummary, "tasks"> & {
  tasks: (TaskSummary & {
    acceptance: string[];
    reason?: string;
    verdict?: { accepted: boolean; feedback: string };
    outcome?: {
      text: string;
      evidence: string[];
      artifacts: string[];
      sources?: { title: string; url: string }[];
    };
  })[];
  events: { at: string; taskId?: string; type: string; model?: string }[];
};
export type AgentModelsReport = {
  skillAssignments?: Partial<
    Record<SpecialistRole, { slug: string; title: string }[]>
  >;
  agents: Record<ObservedRole, { model: string; effort: string }>;
  profiles?: {
    role: SpecialistRole;
    displayName: string;
    model: string;
    effort: string;
    purpose: string;
    skills: { slug: string; title: string }[];
    missingSkills: string[];
    tools: { name: string; ref?: string }[];
    toolStatus: "grant_snapshot_execution_still_gated" | "not_checked";
    limitations: string[];
    requiredCapabilities: {
      capability: string;
      nativeConnector: string;
      alternative: string;
    }[];
  }[];
  models: {
    model: string;
    status: "ready" | "unavailable" | "not_checked";
    checkedAt?: string;
    reason?: string;
  }[];
  checking: boolean;
};
