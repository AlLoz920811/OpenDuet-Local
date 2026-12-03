import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { media } from "../../plugins/blender-export";
import { type ModelCall, responseText } from "./models";

const interval = (start:number, end:number, step:number) =>
  Array.from({length:Math.floor((end-start)/step)+1}, (_,i)=>start+i*step);
// Bump only when visual criteria, sampling or the image encoding used in review changes.
export const avatarReviewRevision = 4;
const frameGroups = [
  {name:"saludo y regreso", frames:interval(0,90,6), face:false},
  {name:"postura del cuerpo entre 4 y 6 segundos", frames:interval(96,144,3), face:false},
  {name:"ojos desde seis cuadros antes de la pausa, primera parte", frames:interval(90,116,1), face:true},
  {name:"ojos hasta el final de la pausa, segunda parte", frames:interval(117,143,1), face:true},
  {name:"giro de la cabeza y pose final", frames:[...interval(144,234,6),239], face:false}
];
const sampled = new Set(frameGroups.flatMap(group=>group.frames));
const frame = z.number().int().min(0).max(239).refine(value=>sampled.has(value));
const report = z.object({
  sameAvatar:z.boolean(), fullBody:z.boolean(), bodyStillDuringPause:z.boolean(),
  neutralByThree:z.boolean(), sidesOpposite:z.boolean(), finalMatchesStart:z.boolean(),
  waveFrames:z.array(frame).max(3), blinkFrames:z.array(frame).max(3),
  turnStart:frame.nullable(), firstSide:frame.nullable(), oppositeSide:frame.nullable(),
  observations:z.array(z.string().trim().min(8).max(320)).min(1).max(6)
});
const json = (raw:string) => JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi,""));
type Blink = [number,number,number];
type ClosedHold = [number,number];
const maxFinalBlinkSpan = 16;
function orderedFrames(frames:number[]) {
  return frames.every((v,i)=>i===0 || v>frames[i-1]!);
}
function observedBlink(frames:number[],firstOpen:number,maxSpan:number): frames is Blink {
  return frames.length===3 && orderedFrames(frames) && frames[0]!>=firstOpen &&
    frames[1]!>=96 && frames[2]!<144 && frames[2]!-frames[0]!<=maxSpan;
}
export function timelineVerdict(raw:string) {
  return evaluate(report.parse(json(raw)));
}
// For a long held closure, remove only interior frames confirmed fully closed.
// Keep the closing motion, a real closed sample and the whole reopening motion.
function closedFramesToOmit(frames:number[],hold?:ClosedHold|null) {
  if (!hold || !observedBlink(frames,96,40)) return;
  const [open,closed,reopened]=frames, [first,last]=hold;
  if (!(open<first && first<=closed && closed<=last && last<reopened)) return;
  const interior=interval(first+1,last-1,1).filter(n=>n!==closed);
  if (reopened-open-interior.length>maxFinalBlinkSpan) return;
  return interior.slice(0,Math.max(0,reopened-open-12));
}
function evaluate(data:z.infer<typeof report>,blinkToRepair?:Blink,closedHold?:ClosedHold) {
  const missing=[];
  if (!data.sameAvatar || !data.fullBody) missing.push("identidad y encuadre");
  if (!data.neutralByThree || data.waveFrames.length!==3 || !orderedFrames(data.waveFrames) || data.waveFrames.some(v=>v>=72)) missing.push("saludo y vuelta antes de 3 s");
  if (!data.bodyStillDuringPause) missing.push("cuerpo quieto durante la pausa");
  if (!blinkToRepair && !observedBlink(data.blinkFrames,96,maxFinalBlinkSpan)) missing.push("parpadeo continuo entre 4 y 6 s");
  if (!data.finalMatchesStart) missing.push("pose inicial al final");
  if (new Set(data.observations.map(s=>s.toLowerCase())).size<4) missing.push("observaciones distintas por tramo");
  if (!data.sidesOpposite || data.turnStart===null || data.firstSide===null || data.oppositeSide===null ||
      !orderedFrames([data.turnStart,data.firstSide,data.oppositeSide,239])) missing.push("giro hacia ambos lados");
  if (missing.length) throw Error("No pude confirmar "+missing.join(", ")+". "+data.observations.join(" "));
  const turnStart=data.turnStart!;
  // Correct only an observed timing mismatch while retaining the actual blink and both turns.
  const early = turnStart < 144;
  if (early && (turnStart<120 || turnStart<=data.blinkFrames[2]!)) {
    throw Error("No pude separar el parpadeo del giro adelantado sin perder un gesto.");
  }
  const frames="A 24 fps observé el saludo en "+data.waveFrames.join(", ")+", el parpadeo en "+data.blinkFrames.join(", ")+
    ", el giro visible en "+turnStart+", las dos orientaciones en "+data.firstSide+" y "+data.oppositeSide+" y el regreso en 239.";
  return {earlyTurnFrame:early ? turnStart : undefined, blinkToRepair, closedHold, blinkFrames:data.blinkFrames as Blink,
    firstSide:data.firstSide!, observations:[frames,...data.observations]};
}
type InspectionOptions = {allowRepair?:boolean; confirmEyes?:boolean};
export async function reviewBlinkInterval(raw:string, inspectEyes:()=>Promise<string>, options:InspectionOptions={}) {
  const data=report.parse(json(raw));
  if (!options.confirmEyes && observedBlink(data.blinkFrames,96,maxFinalBlinkSpan)) return evaluate(data);
  // A broad overview can miss the opening phase when the eyes start closing on the boundary.
  // The contiguous eye strip supplies independent evidence, including the preceding six frames.
  const reread=z.object({
    sameBlink:z.boolean(),
    frames:z.array(z.number().int().min(90).max(143)).max(3),
    closedHold:z.tuple([z.number().int().min(96).max(143),z.number().int().min(96).max(143)]).nullish(),
    observation:z.string().trim().min(8).max(300)
  }).parse(json(await inspectEyes()));
  const standard=observedBlink(reread.frames,90,24);
  const held=options.allowRepair && !standard ? closedFramesToOmit(reread.frames,reread.closedHold) : undefined;
  if (!reread.sameBlink || !observedBlink(reread.frames,90,40) || (!standard && !held?.length))
    throw Error("La inspección de los ojos no confirmó fases cercanas del mismo parpadeo. "+reread.observation);
  const needsRepair=!observedBlink(reread.frames,96,maxFinalBlinkSpan);
  return evaluate({...data,blinkFrames:reread.frames,
    observations:[...data.observations.slice(0,5),reread.observation]},
    options.allowRepair && needsRepair ? reread.frames : undefined,held ? reread.closedHold! : undefined);
}
async function frameCaption(ffmpeg:string) {
  const fonts=[
    process.env.SystemRoot && join(process.env.SystemRoot,"Fonts","arial.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf"
  ];
  const font=fonts.find((path):path is string=>Boolean(path && existsSync(path)));
  const fontOption=font ? "fontfile='"+font.replaceAll("\\","/").replace(":","\\:")+"':" : "";
  const caption="drawtext="+fontOption+"text='%{eif\\:round(t*24)\\:d}':fontcolor=white:fontsize=19:x=6:y=h-24";
  try {
    // Some packaged builds lack drawtext or a usable font. The numbered headings still identify every cell.
    await media(ffmpeg,["-f","lavfi","-i","color=size=96x40:rate=24","-vf",caption,"-frames:v","1","-f","null","-"],5000);
    return ",pad=iw:ih+28:0:0,"+caption;
  } catch { return ""; }
}
export async function inspectTimeline(ffmpeg:string, file:string, reference:string, input:{call:ModelCall;model:string;effort:string;signal:AbortSignal}, options:InspectionOptions={}) {
  const jpeg=async(file:string, filter:string)=>{
    // Vertex accepts up to 200,000 base64 characters per JPEG. Keep every cell
    // and caption at full size first. Only scale the complete sheet if necessary.
    const profiles=[[4,1],[7,1],[11,1],[16,1],[9,0.875],[15,0.875],[12,0.75],[20,0.75],[28,0.75]] as const;
    for (const [quality,scale] of profiles) {
      input.signal.throwIfAborted();
      const resize=scale===1 ? "" : ",scale=trunc(iw*"+scale+"/2)*2:-2";
      const {out}=await media(ffmpeg,["-i",file,"-vf",filter+resize,"-frames:v","1","-c:v","mjpeg","-q:v",String(quality),"-f","image2pipe","pipe:1"],45000);
      if (!out.length) throw Error("La secuencia visual no contiene fotogramas.");
      if (4*Math.ceil(out.length/3)<=200_000) return {type:"input_image",image_url:"data:image/jpeg;base64,"+out.toString("base64")};
    }
    throw Error("La plancha completa supera el tamaño admitido incluso después de comprimirla.");
  };
  const sheets=[];
  const eyeSheets:Record<string,string>[]=[];
  const caption=await frameCaption(ffmpeg);
  for (const group of frameGroups) {
    input.signal.throwIfAborted();
    const selection=group.frames.map(n=>"eq(n\\,"+n+")").join("+");
    const rows=Math.ceil(group.frames.length/6);
    const crop=group.face?"crop=iw*0.68:ih*0.46:(iw-ow)/2:0,":"";
    const heading={type:"input_text",text:group.name+". Fotogramas a 24 fps en orden de izquierda a derecha por filas: "+group.frames.join(", ")+". La última fila puede tener celdas vacías."};
    const sheet=await jpeg(file,"select="+selection+","+crop+"scale=184:248:force_original_aspect_ratio=decrease,pad=184:248:(ow-iw)/2:(oh-ih)/2"+caption+",tile=6x"+rows);
    sheets.push(heading,sheet);
    if (group.face) eyeSheets.push(heading,sheet);
  }
  const ref=await jpeg(reference,"scale=240:320:force_original_aspect_ratio=decrease");
  const result=await input.call(input.model,"low",{instructions:
    "Actúa como revisor visual estricto. Compara el avatar de referencia y las planchas temporales. Cada plancha da los números reales de fotograma en orden por filas. No inventes gestos. Confirma la misma identidad y el encuadre de cuerpo completo, saludo mano a un lado/al otro/de vuelta antes del fotograma 72, vuelta a postura inicial al 72, cuerpo y manos quietos del 96 al 143 inclusive con parpadeo visible (abierto,cerrado,abierto), giro a un lado y al opuesto a partir del 144 y pose inicial al 239. Evalúa quietud del cuerpo sin contar el movimiento de los ojos o la cabeza, que calificas por separado. turnStart es la PRIMERA muestra donde la cabeza empieza a girar, incluso si ya ocurrió en la plancha anterior al 144. Reporta por separado lo observado, aunque sea temprano. Da números de fotogramas tomados de las planchas. Si no puedes observar tres fases de un movimiento deja su lista vacía. Devuelve solo JSON con los booleanos sameAvatar,fullBody,bodyStillDuringPause,neutralByThree,sidesOpposite,finalMatchesStart, tres números en waveFrames y tres en blinkFrames, los números turnStart,firstSide,oppositeSide y una lista observations de al menos cuatro frases en español con evidencia concreta.",
    input:[{role:"user",content:[{type:"input_text",text:"Referencia del avatar, seguida de las planchas. Usa solo el JSON. Da cuatro observaciones distintas de una frase corta cada una, una por tramo con los fotogramas observados. Usa null cuando un giro no sea comprobable."},ref,...sheets]}],max_output_tokens:6144},input.signal);
  return reviewBlinkInterval(responseText(result),async()=>{
    input.signal.throwIfAborted();
    const eyes=await input.call(input.model,"low",{instructions:"Inspecciona solo los ojos en las dos planchas contiguas de 27 fotogramas cada una. Cada celda es un fotograma real, numerado por filas según el encabezado. La primera plancha comienza seis fotogramas antes de la pausa para que observes ambos lados de la frontera temporal. Busca un único ciclo de cierre y reapertura, aunque los ojos permanezcan cerrados un tiempo. Anota el ÚLTIMO fotograma de ojos claramente abiertos antes del cierre, un fotograma de ojos claramente cerrados y el PRIMERO claramente abierto inmediatamente después. Acepta que una fase comience antes de 96 si lo ves. Distingue párpados a medio cerrar de abiertos. En closedHold indica el primer y el último fotograma consecutivos dentro de la pausa donde AMBOS ojos permanecen completamente cerrados, sin abrirse en ningún momento entre ellos. Usa null si no distingues ese intervalo. Si no observas las tres fases de un solo cierre coloca sameBlink=false y frames=[]. Devuelve solo JSON {sameBlink:boolean,frames:[tres números],closedHold:[primer cerrado,último cerrado] o null,observation:una frase concreta en español}.",
      input:[{role:"user",content:eyeSheets}],max_output_tokens:4096},input.signal);
    return responseText(eyes);
  },options);
}

function blinkFilter(frames:Blink,closedHold?:ClosedHold) {
  const heldOmissions=closedHold ? closedFramesToOmit(frames,closedHold) : undefined;
  if (!heldOmissions?.length && !observedBlink(frames,90,24)) throw Error("Falta un parpadeo localizado para ajustar.");
  const [open,closed,reopened]=frames;
  // Keep both open images, the observed closed image and the reopening time.
  // Replace dropped intermediate images with a hold on the first open frame.
  // Frames outside this blink keep their original indices.
  const span=Math.min(12,reopened-96,reopened-open);
  if (span<3 || span===reopened-open) throw Error("No pude ubicar el parpadeo completo dentro de la pausa.");
  const firstHalf=Math.min(closed-open,span-1,Math.max(1,span-(reopened-closed),Math.round(span*(closed-open)/(reopened-open))));
  const keep=new Set<number>();
  for(let n=0;n<=span;n++) {
    const position=n<=firstHalf ? open+n*(closed-open)/firstHalf :
      closed+(n-firstHalf)*(reopened-closed)/(span-firstHalf);
    keep.add(Math.round(position));
  }
  const omit=heldOmissions ?? interval(open+1,reopened-1,1).filter(n=>!keep.has(n));
  const filter=omit.map(n=>"eq(n\\,"+n+")").join("+");
  return "[0:v]split[prefix][suffix];[prefix]trim=end_frame="+(open+1)+",tpad=stop_mode=clone:stop="+omit.length+",settb=1/24,setpts=N[hold];"+
    "[suffix]select=gt(n\\,"+open+")*not("+filter+"),settb=1/24,setpts=N[compressed];"+
    "[hold][compressed]concat=n=2:v=1:a=0,settb=1/24,setpts=N[blink]";
}
export async function repairTimeline(ffmpeg:string,src:string,dst:string,at?:number,blink?:Blink,closedHold?:ClosedHold) {
  const filters:string[]=[];
  if (blink) filters.push(blinkFilter(blink,closedHold));
  let output = blink ? "[blink]" : "[0:v]";
  if (at!==undefined) {
    if (!Number.isInteger(at) || at<120 || at>=144 || (blink && blink[2]>=at)) throw Error("La corrección temporal queda fuera de la pausa del avatar.");
    filters.push(output+"split=3[a][b][c];[a]trim=end_frame="+at+",tpad=stop_mode=clone:stop="+(144-at)+",settb=1/24,setpts=N[pause];"+
      "[b]trim=start_frame="+at+",setpts=(PTS-STARTPTS)*96/"+(240-at)+",fps=24,tpad=stop_mode=clone:stop=2,trim=end_frame=95,settb=1/24,setpts=N[turn];"+
      "[c]trim=start_frame=239:end_frame=240,settb=1/24,setpts=N[last];[pause][turn][last]concat=n=3:v=1:a=0,settb=1/24,setpts=N[retimed]");
    output="[retimed]";
  }
  if (!filters.length) throw Error("No se indicó ningún desfase observado.");
  await media(ffmpeg,["-y","-i",src,"-filter_complex",filters.join(";"),"-map",output,"-an","-frames:v","240","-r","24","-fps_mode","cfr","-bf","0","-c:v","libx264","-preset","veryfast","-crf","17","-pix_fmt","yuv420p","-movflags","+faststart",dst],90000);
}
export async function repairEarlyTurn(ffmpeg:string,src:string,dst:string,at:number) {
  return repairTimeline(ffmpeg,src,dst,at);
}
const faceWidth=144,faceHeight=200,firstReference=84;
type FacePatch={x:number;y:number;noise:number;score:number;sideDistance:number};
const median=(values:number[])=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)]!;
// Identify textured patches in the central upper body that visibly change with the
// independently confirmed first side pose, while remaining stable during the blink.
// No facial landmark or turn time is hardcoded for a particular avatar.
export function measureHeadTurn(frames:Buffer,blink:Blink,side:number) {
  const pixels=faceWidth*faceHeight;
  if(!Number.isInteger(side) || side<=blink[2]+3 || side>=239 || frames.length!==(side-firstReference+1)*pixels)
    throw Error("Faltan fotogramas para medir el giro del rostro.");
  const at=(n:number)=>frames.subarray((n-firstReference)*pixels,(n-firstReference+1)*pixels);
  const ref=at(firstReference),sidePose=at(side),blinkPose=at(blink[1]);
  const stable=[86,88,90].map(at);
  function distance(other:Buffer,x:number,y:number) {
    let sum=0;
    for(let dy=-4;dy<=4;dy+=2) for(let dx=-4;dx<=4;dx+=2) {
      const pos=(y+dy)*faceWidth+x+dx;
      sum+=Math.abs(ref[pos]!-other[pos]!);
    }
    return sum/25;
  }
  const candidates:FacePatch[]=[];
  for(let y=12;y<faceHeight-8;y+=6) for(let x=12;x<faceWidth-8;x+=6) {
    let contrast=0;
    for(let dy=-4;dy<=4;dy+=2) for(let dx=-4;dx<=4;dx+=2) {
      const pos=(y+dy)*faceWidth+x+dx;
      contrast+=Math.abs(ref[pos-1]!-ref[pos+1]!);
    }
    contrast/=25;
    const sideDistance=distance(sidePose,x,y),noise=Math.max(...stable.map(p=>distance(p,x,y)));
    if(contrast<8 || sideDistance<18 || noise>6 || distance(blinkPose,x,y)>Math.max(7,sideDistance*.12)) continue;
    candidates.push({x,y,noise,sideDistance,score:Math.min(contrast,65)*Math.min(sideDistance,90)});
  }
  const patches:FacePatch[]=[];
  for(const p of candidates.sort((a,b)=>b.score-a.score)) {
    if(patches.every(q=>Math.hypot(p.x-q.x,p.y-q.y)>=13)) patches.push(p);
    if(patches.length===13) break;
  }
  if(patches.length<5) throw Error("No encontré suficientes rasgos estables del rostro para medir el giro.");
  const deviation=(i:number)=>median(patches.map(p=>Math.max(0,distance(at(i),p.x,p.y)-p.noise)/p.sideDistance));
  const scores=interval(96,side,1).map(deviation);
  // Scores are a fraction of this avatar's own change from frontal to side pose.
  // Require 3 settled samples after reopening and 3 sustained samples above
  // 11% to distinguish a turn from noise, then backtrack to its 3.1% onset.
  const reopened=blink[2]-96;
  if(scores.slice(reopened,reopened+3).filter(v=>v<.08).length<3)
    throw Error("No pude distinguir la postura frontal al terminar el parpadeo.");
  let start=scores.findIndex((v,i)=>i>reopened && v>.11 && (scores[i+1]??0)>.11 && (scores[i+2]??0)>.11);
  if(start<0) throw Error("No pude medir un giro sostenido hacia la primera orientación.");
  if(scores.some((v,i)=>i>start+2 && v<.031 && (scores[i+1]??1)<.031 && (scores[i+2]??1)<.031))
    throw Error("El rostro vuelve a su posición frontal antes de llegar a la primera orientación; no pude aislar un solo giro.");
  while(start>reopened && scores[start-1]!>.031) start--;
  const frame=start+96;
  if(frame<=blink[2]) throw Error("El giro medido se superpone con el parpadeo; no hay una pose frontal separable.");
  return {frame,stableThrough:frame-1,patches:patches.length};
}
export async function measuredHeadTurn(ffmpeg:string,file:string,blink:Blink,side:number) {
  const filter="trim=start_frame="+firstReference+":end_frame="+(side+1)+",scale=192:342,crop="+faceWidth+":"+faceHeight+":24:0,format=gray";
  const {out}=await media(ffmpeg,["-i",file,"-vf",filter,"-fps_mode","passthrough","-f","rawvideo","-pix_fmt","gray","pipe:1"],45000);
  return measureHeadTurn(out,blink,side);
}
export async function verifyTimeline(ffmpeg:string,dir:string,video:string,reference:string,input:{call:ModelCall;model:string;effort:string;signal:AbortSignal}) {
  const first=await inspectTimeline(ffmpeg,video,reference,input,{allowRepair:true});
  const motion=await measuredHeadTurn(ffmpeg,video,first.blinkFrames,first.firstSide);
  const cut=Math.min(motion.frame,first.earlyTurnFrame??144);
  const early=cut<144 ? cut : undefined;
  const timing=(movement:typeof motion)=>"Medí la postura frontal hasta el fotograma "+movement.stableThrough+" y el inicio del giro en "+movement.frame+".";
  if (early===undefined && !first.blinkToRepair) return {file:video,observations:[timing(motion),...first.observations]};
  const corrected=join(dir,"retimed.mp4");
  await repairTimeline(ffmpeg,video,corrected,early,first.blinkToRepair,first.closedHold);
  const final=await inspectTimeline(ffmpeg,corrected,reference,input,{confirmEyes:true});
  const remeasured=await measuredHeadTurn(ffmpeg,corrected,final.blinkFrames,final.firstSide);
  if (final.earlyTurnFrame!==undefined || remeasured.frame<144) throw Error("La segunda inspección todavía detectó un giro antes del segundo seis.");
  const edits=[];
  if (first.blinkToRepair) edits.push("Ajusté localmente el parpadeo observado en los fotogramas "+first.blinkToRepair.join(", ")+".");
  if (early!==undefined) edits.push("Corregí localmente el giro adelantado desde el fotograma "+early+".");
  return {file:corrected,observations:[...edits,timing(remeasured),...final.observations]};
}
