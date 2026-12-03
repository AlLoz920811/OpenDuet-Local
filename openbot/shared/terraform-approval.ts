export const terraformApplyRef = "infrastructure/terraform_apply";

export function terraformQuestion(scope: string) {
  return `¿Autorizas una sola ejecución del plan guardado de ${scope}?`;
}
