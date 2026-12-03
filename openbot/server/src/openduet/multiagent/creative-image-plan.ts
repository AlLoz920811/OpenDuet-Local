import type { Plan, Task } from "./contracts";
import { avatarPlan, statusTool, videoTool } from "./avatar-plan";
import { portraitPlan, portraitTool } from "./portrait-plan";

const create =
  /^(?:(?:ok|vale|ahora|por favor|please)[,\s]+)*(?:aplica (?:ese|este) cambio y )?(?:genera(?:me)?|crea(?:me)?|dibuja(?:me)?|anima(?:me)?|produce|haz(?:me)?|quiero (?:que (?:crees|generes|animes)|un[ao]?)|generate|create|draw|animate|make)\b/;
const delegate =
  /^(?:(?:ahora|por favor)[,\s]+)*(?:delega(?:le)?|asigna(?:le)?|encomienda(?:le)?)\s+(?:a[l]?\s+)?(?:open\s?duet|(?:el\s+)?(?:agente\s+)?(?:animador|artista)|equipo\s+creativo|(?:equipo\s+)?motion\s+creative)\b/;
const askOnly =
  /\b(?:solo|solamente|unicamente|only) (?:cotiz\w*|estim\w*|explic\w*|describ\w*|el precio|la cotizacion|quote)|\b(?:cuanto (?:cuesta|costaria)|how much|que precio|dime el precio)|\b(?:no|sin|evita|never|without|do not) (?:volver a |que )?(?:gener\w*|crea\w*|anim\w*|us\w* el servicio)|\b(?:antes de (?:generar|crear|animar)|espera mi (?:aprobacion|confirmacion))\b/;
const video =
  /\b(?:video|clip|animacion|animation|animate|anima(?:la|lo)?|animar(?:la|lo)?)\b/;
const image =
  /\b(?:imagen|ilustracion|retrato|foto|dibujo|avatar|image|illustration|picture|portrait)\b/;
const attached =
  /\b(?:(?:mi|este|esta|ese|esa|this|that|the attached) (?:avatar|imagen|foto|png|jpg|image|picture)|(?:imagen|avatar|foto|png|jpg|image|picture) (?:que (?:ya )?(?:te )?(?:envie|comparti)|adjunt\w*|anterior|existente)|(?:archivo|foto|imagen|png|jpg) de referencia|attached (?:image|picture|photo))\b/;
const multiple =
  /\b(?:dos|tres|varias|varios|[2-9]\d*) (?:imagenes|ilustraciones|videos|clips|images|illustrations)\b/;
const unrelated =
  /\b(?:publica(?:r|lo|la)?|envia(?:r|lo|la)?|busca(?:r)?|investiga(?:r)?|reescribe|programa|explica|repositorio|terraform|powerpoint|html)\b/;
const fromText =
  /\b(?:desde cero|desde (?:una |la )?descripcion|from scratch|from (?:a |the )?description)\b/;
const makeReference =
  /\b(?:genera|crea|dibuja|genera(?:r|ndo)|crear|create|generate)\s+(?:(?:primero|first|luego)\s+)?(?:un[ao]?|otra?|a|an|another)\s+(?:nuev[oa]\s+|new\s+)?(?:imagen|ilustracion|retrato|foto|image|portrait|picture)\b/;
const newSubject =
  /\b(?:(?:nuevo|otro|new|another) avatar|avatar (?:nuevo|distinto|diferente))\b/;
const previousFormat =
  /\b(?:mismo formato|formato (?:anterior|que (?:te )?(?:comparti|envie))|same format)\b/;
const normalize = (text: string) =>
  text.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const visualObject =
  /^(?:(?:una?|el|la|mi|esta?|esa?|nuevo|nueva|otra?|otro|sol[ao]|unic[ao]|the|a|an|one|single|new|this|my|attached)\s+)*(?:imagen|ilustracion|retrato|foto|dibujo|avatar|video|clip|animacion|image|illustration|picture|portrait|animation)\b/;

/** Supports both AG-UI attachment parts and already-inlined image content. */
export function creativeMessageHasImage(content: unknown) {
  return (
    Array.isArray(content) &&
    content.some(
      (part) =>
        part &&
        typeof part === "object" &&
        (part.type === "image" ||
          ((part.type === "binary" || part.type === "document") &&
            typeof part.mimeType === "string" &&
            part.mimeType.startsWith("image/"))),
    )
  );
}

const durations: Record<string, number> = {
  three: 3,
  tres: 3,
  cinco: 5,
  five: 5,
  ocho: 8,
  eight: 8,
  diez: 10,
  ten: 10,
  quince: 15,
  fifteen: 15,
  veinte: 20,
  twenty: 20,
};
export function creativeVideoSeconds(request: string): 3 | 10 | undefined {
  const s = normalize(request);
  if (/\b(?:minutos?|minutes?|horas?|hours?)\b|\d\s*(?:min|hr)\b/.test(s))
    return;
  const output = s.replace(
    /\b(?:imagen|png|foto|referencia|image|picture)\s+(?:(?:original|vertical|en|a|de)\s+)*(?:4\s*k|2160\s*[x×]\s*3840)\b/g,
    "",
  );
  if (
    /\b(?:horizontal|landscape|16\s*:\s*9|cuadrad[oa]|square|1\s*:\s*1|con (?:sonido|audio|voz|musica|narracion)|with (?:sound|audio|music)|4\s*k|[28]\s*k)\b/.test(
      output,
    ) ||
    [...output.matchAll(/\b(\d{3,4})\s*p\b/g)].some((m) => m[1] !== "1080") ||
    [...output.matchAll(/\b(\d{3,4})\s*[x×]\s*(\d{3,4})\b/g)].some(
      (m) => m[1] !== "1080" || m[2] !== "1920",
    )
  )
    return;
  const number =
    "(\\d+(?:[.,]\\d+)?|tres|three|cinco|five|ocho|eight|diez|ten|quince|fifteen|veinte|twenty)";
  const unit = "\\s*[- ]?\\s*(?:s\\b|segundos?\\b|seconds?\\b)";
  const explicit = new RegExp(
    "(?:video|clip|animacion|animation|duracion|durante|dure|lasting|duration)\\s+(?:(?:vertical|de|en|exactamente|of|for|is)\\s+)*" +
      number +
      unit +
      "|" +
      number +
      unit +
      "\\s+(?:video|clip|animation)\\b",
  ).exec(s);
  const match =
    explicit?.[1] ??
    explicit?.[2] ??
    new RegExp("\\b" + number + unit).exec(s)?.[1];
  if (!match)
    return /\b(?:segundos?|seconds?|minutos?|minutes?|horas?|hours?)\b/i.test(s)
      ? undefined
      : 10;
  const seconds = durations[match] ?? Number(match.replace(",", "."));
  return seconds === 3 || seconds === 10 ? seconds : undefined;
}

export function directImageRequest(request: string, plan = creativeImagePlan(request)) {
  const s = normalize(request);
  if (/\b(?:sin usar|no uses|without using|cotiza|presupuesto|creditos?|precio|budget|cost|despues|luego|referencia|adjunt\w*)\b/.test(s)) return false;
  return plan?.tasks.length === 1 && isCreativeImageTask(plan.tasks[0]!);
}

export function isCreativeImageTask(task: Task) {
  return (
    task.id === "creative_image" &&
    task.role === "artista" &&
    task.dependsOn.length === 0 &&
    task.requiredTools?.includes(portraitTool) === true
  );
}
export function isCreativeVideoTask(task: Task) {
  return (
    task.id === "creative_video" &&
    task.role === "animador" &&
    task.requiredTools?.includes(videoTool) === true &&
    (task.dependsOn.length === 0 ||
      (task.dependsOn.length === 1 && task.dependsOn[0] === "creative_image"))
  );
}

/** Only a person's explicit creation request selects a paid workflow. Preserve their words as the workflow objective. */
export function creativeImagePlan(
  request: string,
  options: { hasImage?: boolean } = {},
): Plan | undefined {
  const s = normalize(request);
  if (
    !s ||
    request.length > 4000 ||
    askOnly.test(s) ||
    unrelated.test(s) ||
    multiple.test(s) ||
    /[?¿]|https?:\/\//.test(s) ||
    /\b(?:prompt|instrucciones|explicacion|descripcion de como|tutorial|guion|script|plan para|pagina\s+web|aplicacion|landing|codigo|app)\b/.test(
      s,
    )
  )
    return;
  const command = create.exec(s);
  if (
    !command &&
    !delegate.test(s) &&
    !/^(?:que (?:genere|cree|anime))\b/.test(s)
  )
    return;
  const videoObject =
    /^(?:(?:un[ao]?|el|la|nuevo|nueva|sol[ao]|unic[ao]|a|an|the|new|one|single)\s+)*(?:video|clip|animacion|animation)\b/;
  const nextVideo =
    /(?:\b(?:y|and)\s+|[.;]\s*)(?:(?:luego|despues|posteriormente|then)\s+)?(?:anima(?:la|lo)?\b|animate\b|(?:(?:haz|genera|crea|produce|make|create|generate)\s+)?(?:un[ao]?|el|la|a|an|the|one)\s+(?:(?:sol[ao]|unic[ao]|single)\s+)?(?:video|clip|animacion|animation)\b)/;
  const makeVideo = command
    ? /(?:anima(?:me)?|animate)$/.test(command[0]) ||
      videoObject.test(s.slice(command[0].length).trimStart()) ||
      nextVideo.test(s)
    : video.test(s) &&
      /\b(?:genera(?:r)?|crea(?:r)?|cree|genere|creacion|generacion)\s+(?:de\s+)?(?:un[ao]?|el|la)\s+(?:video|clip|animacion)\b/.test(
        s,
      );
  const makeNew =
    fromText.test(s) ||
    (makeVideo && (makeReference.test(s) || newSubject.test(s)));
  const usesReference = !!options.hasImage || (attached.test(s) && !makeNew);
  // Older explicit delegation requests for the private avatar may begin with “delega” or “que genere”.
  if (usesReference) {
    const portrait = portraitPlan(request);
    if (portrait) return portrait;
  }
  const profiled = makeVideo ? avatarPlan(request) : undefined;
  if (
    profiled &&
    /\b(?:video|clip|animacion|duracion|dure)\s+(?:(?:vertical|de|en|exactamente)\s+)*(?:(?!3\b|10\b)\d+|cinco|ocho|quince|veinte)\s*(?:s\b|segundos?\b)|\b(?:minutos?|minutes?|horas?|hours?)\b/.test(
      s,
    )
  )
    return;
  if (
    !profiled &&
    (!command ||
      !(
        visualObject.test(s.slice(command[0].length).trimStart()) ||
        /(?:anima(?:me)?|animate)$/.test(command[0]) ||
        /\b(?:y|and)\s+(?:(?:luego|despues|then)\s+)?(?:anima(?:la|lo)?|animate|(?:crea|haz|make|create|genera)\s+(?:un|una|a|an)\s+(?:video|clip|animacion|animation))\b/.test(
          s,
        )
      ))
  )
    return;
  if (!video.test(s) && !image.test(s)) return;
  if (makeVideo && !profiled && !creativeVideoSeconds(request)) return;
  const sameFormat =
    /\bavatar\b/.test(s) &&
    previousFormat.test(s) &&
    !/\b(?:horizontal|landscape|con (?:sonido|audio|musica)|with (?:sound|audio|music))\b/.test(
      s,
    ) &&
    [
      ...s.matchAll(
        /\b(\d+|tres|diez|cinco|ocho|veinte)\s*(?:s\b|segundos?|seconds?)/g,
      ),
    ].every((m) => m[1] === "10" || m[1] === "diez");
  // The verifier checks a specific sequence, so arbitrary motion keeps its own brief.
  const motion = makeVideo
    ? (profiled ??
      (sameFormat && request.length < 3600
        ? avatarPlan(
            request +
              ". Genera un video vertical de 10 segundos a 1080p del avatar de cuerpo completo. Saluda con la mano y vuelve a la postura inicial al segundo tres; permanece quieto y parpadea del cuatro al seis. Desde el segundo seis gira a un lado y al otro y regresa de frente al final.",
          )
        : undefined))
    : undefined;
  if (!makeVideo && usesReference) return; // Non-portrait edits require the reference-aware tools in the general workflow.
  const tasks: Task[] = [];
  if (!usesReference) {
    const asAvatar = !!motion;
    const acceptance = asAvatar
      ? "Entregar una única referencia PNG vertical 2160 × 3840 de cuerpo completo, con las manos y los pies visibles, conforme a la descripción de la persona."
      : "Entregar una sola imagen fiel a la descripción y al formato solicitados, con un archivo accesible.";
    tasks.push({
      id: "creative_image",
      role: "artista",
      objective: request,
      acceptance: [acceptance],
      dependsOn: [],
      requiredTools: [portraitTool, statusTool],
    });
  }
  if (makeVideo) {
    const animation: Task = motion?.tasks[0] ?? {
      id: "creative_video",
      role: "animador",
      objective: request,
      acceptance: [
        "Entregar un video reproducible con la referencia, el movimiento y el formato solicitados.",
      ],
      dependsOn: [],
      requiredTools: [
        videoTool,
        statusTool,
        "mcp__higgsfield__media_upload",
        "mcp__higgsfield__media_confirm",
      ],
    };
    tasks.push({
      ...animation,
      dependsOn: usesReference ? [] : ["creative_image"],
    });
  }
  return { objective: request, tasks };
}
