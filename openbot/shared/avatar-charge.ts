export function avatarChargeQuestion(action: {toolRef:string; target?:unknown}) {
  const creativeQuestion = (action.target as {creativeQuestion?:unknown} | null)?.creativeQuestion;
  if (action.toolRef.startsWith("higgsfield/") && typeof creativeQuestion === "string" && creativeQuestion)
    return creativeQuestion;
  const charge = (action.target as {avatarCharge?:{credits?:number;seconds?:number;kind?:string}} | null)?.avatarCharge;
  if (!charge || typeof charge.credits !== "number" || !Number.isFinite(charge.credits) || charge.credits <= 0) return;
  if (action.toolRef === "higgsfield/generate_image" && charge.kind === "portrait")
    return "¿Autorizas generar una sola imagen de cuerpo completo con tu adjunto, a 2160 × 3840, por " + charge.credits + " créditos?";
  if (action.toolRef === "higgsfield/generate_image" && charge.kind === "creative-image")
    return "¿Autorizas generar una imagen por "+charge.credits+" créditos?";
  if (action.toolRef === "higgsfield/generate_video" && charge.seconds === 3)
    return "¿Autorizas generar un video de tres segundos por " + charge.credits + " créditos, una sola vez?";
  if (action.toolRef === "higgsfield/generate_video" && charge.seconds === 10)
    return "¿Autorizas generar un solo video vertical de diez segundos en 1080p con tu avatar por " + charge.credits + " créditos?";
}
