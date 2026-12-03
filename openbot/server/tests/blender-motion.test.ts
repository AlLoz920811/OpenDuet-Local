import {expect, test} from "bun:test";
import {mkdtemp, rm, readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {createBlenderAdapter,createLocalBlenderBackend,localBlenderConfig} from "../src/plugins/blender-local";
import {artworkSources} from "../src/plugins/blender-motion";
import {roleAllowsTool} from "../src/openduet/multiagent/runners";
import {toolNameFor} from "../src/plugins/plugin-store/model";

test("only numbered public artwork is downloadable", () => {
  expect(artworkSources("https://www.pokemon.com/assets/cms2/img/pokedex/full/025.png").at(-1)).toEndWith("/official-artwork/25.png");
  for (const url of ["https://localhost/photo.png","https://raw.githubusercontent.com/other/secret/main/file.png","http://www.pokemon.com/assets/cms2/img/pokedex/full/025.png"])
    expect(() => artworkSources(url)).toThrow();
});
test("the render specialist exports and verifies while the animator versions movement", () => {
  for(const [operation,allowed] of [["render_animation",true],["verify_animation",true],["animate_roll",false],["create_scene",false]] as const) {
    const ref="blender-local/"+operation;
    expect(roleAllowsTool("tecnico_render",toolNameFor(ref),true,ref)).toBe(allowed);
  }
});
test.skipIf(!process.env.OPENDUET_BLENDER_PATH)("Blender measures rolling in a new scene and preserves the source",async()=>{
  const workspace=await mkdtemp(join(tmpdir(),"motion-roll-test-"));
  const config={...localBlenderConfig(),ownerId:"fixture",workspace};
  const backend=createLocalBlenderBackend(config);
  const adapter=createBlenderAdapter(config,backend);
  const owner={actorId:"fixture",botId:"openduet"};
  try{
    const base=await adapter.call(owner,"create_scene",{title:"Fixture",width:320,height:128,frames:24,fps:12,objects:[
      {name:"Marble",shape:"sphere",scale:[1,1,1],location:[0,0,1],color:[0,0.3,0.8,1]},
      {name:"Ground",shape:"plane",surface:"forest",scale:[20,12,1],location:[5,0,0],color:[0,.4,0,1]}],camera:{location:[0,-6,2],target:[0,0,1]}});
    expect(base.isError).toBe(false);
    const input=JSON.parse(base.text);
    const original=await readFile(input.blendPath);
    const moved=await adapter.call(owner,"animate_roll",{sceneId:input.sceneId,objectName:"Marble",turns:2,seconds:2,fps:12});
    expect(moved.isError).toBe(false);
    const out=JSON.parse(moved.text);
    expect(out.sourceSceneId).toBe(input.sceneId);expect(out.sceneId).not.toBe(input.sceneId);
    expect(out.motion).toMatchObject({frames:24,turns:2,seconds:2});
    expect(await readFile(input.blendPath)).toEqual(original);
    const inspection=await backend.execute(out.blendPath,"import bpy\ns=bpy.context.scene\ns.frame_set(13)\nresult={'x':s.objects['Marble'].location.x,'angle':s.objects['Marble'].rotation_euler.y,'cameraX':s.camera.location.x}") as {x:number;angle:number;cameraX:number};
    expect(inspection.angle).toBeCloseTo(4*Math.PI*12/23,4);
    expect(inspection.x).toBeCloseTo(inspection.angle,4);
    expect(inspection.cameraX).toBeCloseTo(inspection.x,4);
    const orbit=await adapter.call(owner,"animate_roll",{sceneId:input.sceneId,objectName:"Marble",turns:2,seconds:2,introOrbitSeconds:1,fps:12});
    expect(orbit.isError).toBe(false);
    const twoShots=JSON.parse(orbit.text);
    expect(twoShots.motion).toMatchObject({frames:36,seconds:3,orbitDegrees:360,stationaryIntro:true,returnedToInitialCamera:true,turns:2});
    const poses=await backend.execute(twoShots.blendPath,"import bpy\ns=bpy.context.scene\nresult=[]\nfor n in [1,4,7,13,36]:\n s.frame_set(n)\n result.append([s.camera.location.x,s.camera.location.y,s.objects['Marble'].location.x,s.objects['Marble'].rotation_euler.y])") as number[][];
    expect(poses[0]).toEqual(poses[3]);
    expect(poses[1]![0]).toBeCloseTo(6,4);
    expect(poses[2]![1]).toBeCloseTo(6,4);
    expect(poses[2]![2]).toBe(0);
    expect(poses[4]![3]).toBeCloseTo(4*Math.PI,4);
    const framing = await backend.execute(twoShots.blendPath, "import bpy\nfrom bpy_extras.object_utils import world_to_camera_view\ns=bpy.context.scene\no=s.objects['Marble']\nresult=[]\nfor n in [1,7,13,36]:\n s.frame_set(n)\n coords=[world_to_camera_view(s,s.camera,o.matrix_world@v.co) for v in o.data.vertices]\n result.append(max(max(abs(p.x-.5),abs(p.y-.5)) for p in coords))") as number[];
    expect(Math.max(...framing)).toBeLessThan(.46);
  }finally{if(dirname(workspace)===tmpdir())await rm(workspace,{recursive:true,force:true});}
},90000);

