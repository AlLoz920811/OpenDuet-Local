const names: Record<string, string> = {
  orchestrator: "Orquestador",
  architect: "Arquitectura",
  developer: "Desarrollo",
  testing: "Testing",
  software_qa: "QA de Software",
  researcher: "Investigador",
  geospatial: "Geoespacial",
  azure: "Infraestructura en la nube",
  operator: "Operaciones",
  visual: "Agente Visual",
  memory: "Memoria",
  productivity: "Productividad",
  evaluator: "Evaluador",
  scout_prospector: "Prospector B2B",
  scout_verifier: "Verificador de Compras",
  scout_analyst: "Analista Comercial",
  director: "Director",
  guionista: "Guionista",
  artista: "Artista",
  tecnico_render: "Técnico de Render",
  modelador: "Modelador",
  animador: "Animador",
  optimizador: "Optimizador",
  programador: "Programador",
  disenador: "Diseñador",
  auditor: "Auditor",
  publicador: "Publicador",
  auxiliar: "Auxiliar",
};
export const roleName = (role: string) =>
  Object.hasOwn(names, role) ? names[role]! : "Especialista";

export const isOrchestrator = (actor: string) => actor === "orchestrator" || actor === "openduet";

/** Diseño UI/UX also collaborates from Motion Creative. */
export const softwareDevelopmentTeam = {
  name: "Desarrollo de software",
  roles: new Set(["architect", "developer", "operator", "disenador", "testing", "software_qa"]),
};

export const scoutTeam = {
  name: "Scout",
  roles: new Set(["scout_prospector", "scout_verifier", "scout_analyst"]),
};
