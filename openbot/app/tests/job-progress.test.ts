import { taskCaption } from "@openbot/shared/chat-job-title";
import { expect, test } from "bun:test";
import {
  progressAnswer,
  progressQuestion,
  managementIntent, deletionCandidate, deletionCandidates, deletionQuestion,
  type ProgressJob,
} from "@/lib/channels/job-progress";
import type { WorkflowActivity } from "@openbot/shared/multiagent-observability";

const first: ProgressJob = {
  id: "a",
  thread: "one",
  cohort: "live",
  number: 1,
  title: "Calculadora",
  intent: "run",
  phase: "running",
  activity: { kind: "acquired", resource: "model:test" },
};
const second: ProgressJob = {
  ...first,
  id: "b",
  thread: "two",
  number: 2,
  title: "Informe",
  activity: { kind: "waiting", resource: "model:test" },
};
const old: ProgressJob = {
  ...first,
  id: "c",
  cohort: "old",
  phase: "completed",
  title: "Trabajo anterior",
};

test("recognizes explicit status questions without routing mixed or unrelated requests", () => {
  const examples: Array<[string, ReturnType<typeof progressQuestion>]> = [
    ["Orquestador, ¿cómo va la tarea 1?", [1]],
    ["Dime el progreso de #Tarea 1", [1]],
    ["Tarea 2: ¿qué avance lleva?", [2]],
    ["¿Qué progreso tienen las tareas 1 y 2?", [1, 2]],
    ["¿Cuál es el estatus de todas mis tareas?", "all"],
    ["¿Cómo van las dos?", "all"],
    ["¿Cómo van las tres?", "all"],
    ["¿Qué progreso tienen mis 3 tareas?", "all"],
    ["¿Cómo van las tareas 1, 2 y 3?", [1, 2, 3]],
    ["¿Qué están haciendo los agentes?", "all"],
    ["¿Cómo va la tarea de la calculadora?", { title: "calculadora" }],
    ["¿Ya terminó la tarea 2?", [2]],
    ["Estado de la última tarea", "latest"],
    ["¿Qué tareas siguen en curso?", "running"],
    ["¿Qué tareas están en curso y cuáles en cola?", "all"],
    ["¿Qué tareas hay en cola?", "queued"],
    ["Muéstrame la cola", "queued"],
    ["/estado 1", [1]],
    ["¿Me das el avance de mis 2 tareas?", "all"],
    ["Quiero saber el estado de la tarea número 2", [2]],
  ];
  for (const [question, expected] of examples)
    expect(progressQuestion(question)).toEqual(expected);
  for (const question of [
    "Crea una barra de progreso",
    "¿Cómo va el clima?",
    "Consulta el estado del servidor",
    "¿Cómo va la tarea 1? Luego envía el informe",
    "Revisa la tarea 1 y corrige el error",
    "Dime el estado de la tarea de diseño y crea un boceto",
    "Programa un reporte de progreso diario",
  ])
    expect(progressQuestion(question)).toBeNull();
});

test("the two open slots, a selected job, renumbering and unknown numbers use board state", () => {
  const jobs = [old, first, second];
  expect(progressAnswer([1], jobs, null)).toBe(
    "La tarea 1, «Calculadora», está en curso.",
  );
  expect(progressAnswer("all", jobs, "a")).toContain(
    "«Informe», está esperando a que la tarea 1 libere el modelo",
  );
  expect(progressAnswer("current", jobs, "b")).not.toContain("Calculadora");
  expect(progressAnswer([1, 9], jobs, null)).toContain(
    "No encuentro la tarea 9",
  );
  expect(progressAnswer("all", [old], null)).toBe(
    "Ahora no hay trabajos en curso.",
  );
  expect(progressAnswer("latest", [old], null)).toContain("Trabajo anterior");
  expect(
    progressAnswer([1], [{ ...second, number: 1, phase: "input" }], null),
  ).toContain("necesita tu respuesta");
  expect(progressAnswer({ title: "calculadora" }, jobs, null)).toContain(
    "Calculadora",
  );
});

test("the management skill filters the queue and requests confirmation only for an identifiable job", () => {
  const pending = { ...second, phase: "queued", number: 4, queuePosition: 1 };
  const jobs = [old, first, pending];
  expect(progressAnswer("queued", jobs, null)).toContain("es la siguiente en la cola");
  expect(progressAnswer("running", jobs, null)).not.toContain("Informe");
  expect(progressAnswer("all", jobs, null)).toContain("\n\nEn cola\n");
  for (const text of ["Elimina la tarea 4", "Quita la primera de la cola", "Borra la tarea del Informe"]) {
    const cmd = managementIntent(text.replace("del Informe","de Informe"));
    expect(cmd?.action).toBe("delete");
    if (cmd?.action === "delete") expect(deletionCandidate(cmd.target, jobs, null)?.id).toBe(second.id);
  }
  expect(deletionCandidate({title:"informe"}, [pending,{...pending,id:"other"}],null)).toBeUndefined();
  expect(managementIntent("Elimina la tarea 4 y crea otro informe")).toBeNull();
});

test("observed specialist work is scoped to the selected thread", () => {
  const activity: WorkflowActivity = {
    id: "flow",
    status: "running",
    tasks: [
      {
        id: "t",
        role: "developer",
        objective: "Código",
        requiredTools: [],
        dependsOn: [],
        started: true,
        status: "running",
        model: "test",
        calls: [],
      },
    ],
  };
  const lookup = (thread: string) => (thread === "one" ? [activity] : []);
  expect(progressAnswer([1], [first, second], null, lookup)).toContain(
    "Desarrollo está trabajando.",
  );
  expect(progressAnswer([2], [first, second], null, lookup)).not.toContain(
    "Desarrollo",
  );
});

test("interpreta listas, orden descendente, duplicados, todas y números inexistentes",()=>{
  const jobs=Array.from({length:5},(_,i)=>({...first,id:String(i+1),number:i+1}));
  for(const [request,expected] of [
    ["Elimina la tarea 1",[1]],["Elimina la tarea 3 y 5",[3,5]],["Elimina la tarea 4 y 2",[4,2]],
    ["Por favor, elimina las tareas 4, 2, 2 y 1",[4,2,1]],["Elimina todas las tareas",[1,2,3,4,5]],["Elimina la tarea 1 y 9",[]]
  ] as const){
    const intent=managementIntent(request);
    expect(intent?.action).toBe("delete");
    if(intent?.action==="delete") expect(deletionCandidates(intent.target,jobs,null).map(j=>j.number)).toEqual([...expected]);
  }
  const again=managementIntent("Elimínalas");
  expect(again?.action).toBe("delete");
  if(again?.action==="delete") {
    expect(deletionCandidates(again.target,jobs,null,["4","2"]).map(j=>j.id)).toEqual(["4","2"]);
    expect(deletionCandidates(again.target,jobs,null,["4","99"])).toEqual([]);
  }
  expect(deletionQuestion([jobs[3]!,jobs[1]!])).toContain("4 y 2, de mayor a menor");
});
test("el título describe el encargo y conserva las palabras completas",()=>{
  expect(taskCaption("podrias aplicar estos cambios en la app")).toBe("Solicitud de cambios en la app");
  expect(taskCaption("¿Cuántos años tienes?")).toBe("Pregunta sobre mi edad");
  expect(taskCaption("Prepara un informe de los pagos pendientes de este mes por región y equipo")).toBe("Creación de un informe de los pagos pendientes de este mes por región y equipo");
});
