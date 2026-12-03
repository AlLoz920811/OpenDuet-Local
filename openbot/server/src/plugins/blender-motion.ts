import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Only public, numbered artwork from the configured catalogues. The caller supplies no host path.
export function artworkSources(raw: string): string[] {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash)
    throw new Error("Se requiere una referencia pública HTTPS del catálogo.");
  const primary = url.hostname === "www.pokemon.com" || url.hostname === "assets.pokemon.com";
  const mirror = url.hostname === "raw.githubusercontent.com";
  const match = primary ? /^\/assets\/cms2\/img\/pokedex\/full\/(\d{3,4})\.png$/.exec(url.pathname)
    : mirror ? /^\/PokeAPI\/sprites\/master\/sprites\/pokemon\/other\/official-artwork\/(\d{1,4})\.png$/.exec(url.pathname) : null;
  if (!match || Number(match[1]) < 1) throw new Error("La referencia no pertenece al catálogo de imágenes admitido.");
  const n = Number(match[1]);
  return [...new Set([url.href, "https://www.pokemon.com/assets/cms2/img/pokedex/full/" + String(n).padStart(3,"0") + ".png",
    "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/" + n + ".png"])];
}

export async function downloadArtwork(raw: string, dir: string) {
  const limit = 4 * 1024 * 1024;
  for (const source of artworkSources(raw)) {
    try {
      const response = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(10000) });
      if (!response.ok || !response.body) continue;
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) {
            await reader.cancel();
            throw new Error("Imagen demasiado grande.");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length < 33 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a ||
          bytes.toString("ascii", 12,16) !== "IHDR") continue;
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
      if (Math.min(width,height) < 16 || Math.max(width,height) > 2048) continue;
      const path = join(dir, "reference.png");
      await writeFile(path, bytes, {flag:"wx"});
      return { source, path, width, height, sha256: createHash("sha256").update(bytes).digest("hex") };
    } catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e; }
  }
  throw new Error("No se pudo descargar y validar el PNG público de referencia.");
}

// Map the nontransparent artwork bounds onto the visible front of a solid, rotating sphere.
export const surfaceProgram = `
    surface=item.get('surface','solid')
    if surface == 'artwork':
        if not image: raise ValueError('Referencia de imagen ausente')
        nodes,links=mat.node_tree.nodes,mat.node_tree.links
        tex=nodes.new('ShaderNodeTexImage'); tex.image=image; tex.extension='CLIP'
        coord=nodes.new('ShaderNodeTexCoord'); sep=nodes.new('ShaderNodeSeparateXYZ')
        links.new(coord.outputs['Generated'],sep.inputs[0])
        combine=nodes.new('ShaderNodeCombineXYZ')
        for axis,ch,lo,hi in [('X','X',bounds[0],bounds[2]),('Y','Z',bounds[1],bounds[3])]:
            m=nodes.new('ShaderNodeMath'); m.operation='MULTIPLY_ADD'
            links.new(sep.outputs[ch],m.inputs[0]); m.inputs[1].default_value=hi-lo; m.inputs[2].default_value=lo
            links.new(m.outputs[0],combine.inputs[axis])
        links.new(combine.outputs[0],tex.inputs['Vector'])
        mix=nodes.new('ShaderNodeMixRGB')
        # Continue the top and bottom pigments around the back without mirroring the face.
        shell=nodes.new('ShaderNodeValToRGB')
        shell.color_ramp.elements[0].position=.49; shell.color_ramp.elements[1].position=.51
        shell.color_ramp.elements[0].color=(*pigments[0],1)
        shell.color_ramp.elements[1].color=(*pigments[1],1)
        links.new(sep.outputs['Z'],shell.inputs[0]); links.new(shell.outputs[0],mix.inputs[1])
        front=nodes.new('ShaderNodeMapRange')
        front.inputs['From Min'].default_value=.35; front.inputs['From Max'].default_value=.53
        front.inputs['To Min'].default_value=1; front.inputs['To Max'].default_value=0
        links.new(sep.outputs['Y'],front.inputs[0])
        mask=nodes.new('ShaderNodeMath'); mask.operation='MULTIPLY'
        links.new(tex.outputs['Alpha'],mask.inputs[0]); links.new(front.outputs[0],mask.inputs[1])
        links.new(mask.outputs[0],mix.inputs[0]); links.new(tex.outputs['Color'],mix.inputs[2])
        links.new(mix.outputs[0],shader.inputs['Base Color'])
        shader.inputs['Roughness'].default_value=0.78
        ob['source_artwork']=p['artwork']['source']
    elif surface in ('grass','forest'):
        nodes,links=mat.node_tree.nodes,mat.node_tree.links
        coord=nodes.new('ShaderNodeTexCoord')
        noise=nodes.new('ShaderNodeTexNoise'); noise.inputs['Scale'].default_value=9.0; noise.inputs['Detail'].default_value=3.5
        links.new(coord.outputs['Object'],noise.inputs['Vector'])
        # Use world-scale procedural detail on large planes.
        bpy.context.view_layer.objects.active=ob
        bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
        ramp=nodes.new('ShaderNodeValToRGB')
        ramp.color_ramp.elements[0].position=0.20; ramp.color_ramp.elements[0].color=(0.012,0.055,0.008,1)
        ramp.color_ramp.elements[1].position=0.82; ramp.color_ramp.elements[1].color=(0.24,0.49,0.047,1)
        links.new(noise.outputs['Fac'],ramp.inputs[0]); links.new(ramp.outputs[0],shader.inputs['Base Color'])
        bump=nodes.new('ShaderNodeBump'); bump.inputs['Strength'].default_value=0.26; bump.inputs['Distance'].default_value=.045
        links.new(noise.outputs['Fac'],bump.inputs['Height']); links.new(bump.outputs[0],shader.inputs['Normal'])
        ob['ground_surface']='grass'
`;
export const prepareImage = `
image=None
if p.get('artwork'):
    import numpy as np
    image=bpy.data.images.load(p['artwork']['path'])
    w,h=image.size[:]
    rgba=np.empty(w*h*4,dtype=np.float32); image.pixels.foreach_get(rgba)
    ys,xs=np.where(rgba.reshape(h,w,4)[:,:,3]>.50)
    if len(xs)==0: raise ValueError('Imagen transparente vacía')
    bounds=(float(xs.min())/w,float(ys.min())/h,float(xs.max()+1)/w,float(ys.max()+1)/h)
    pixels=rgba.reshape(h,w,4)
    def band(t):
        ys0=int(ys.min()+(ys.max()-ys.min())*t)
        strip=pixels[ys0:min(h,ys0+max(1,int((ys.max()-ys.min())*.09)))]
        sample=strip[strip[:,:,3]>.50][:,:3]
        return np.median(sample if len(sample) else pixels[ys,xs,:3],axis=0).tolist()
    pigments=(band(.18),band(.73))
    image.pack()
`;

export function rollProgram(input: { objectName: string; turns: number; seconds: number; introOrbitSeconds?: number; fps: number; followCamera: boolean }, output: string) {
  return "import bpy,json,math\np=json.loads(" + JSON.stringify(JSON.stringify({...input,output})) + ")\n" + `
s=bpy.context.scene
ob=s.objects.get(p['objectName'])
if not ob or ob.type!='MESH': raise ValueError('Indica el nombre exacto del objeto de la escena')
if ob.animation_data or ob.parent: raise ValueError('El objeto ya tiene animación o un padre')
origin=ob.location.copy()
radius=ob.dimensions.z/2
if radius<=0 or abs(ob.dimensions.x-ob.dimensions.z)>radius*.12: raise ValueError('La rodadura requiere un objeto redondo')
distance=2*math.pi*radius*p['turns']
from mathutils import Vector, Quaternion
intro=p.get('introOrbitSeconds',0)
start_roll=1+intro*p['fps']
s.frame_start=1; s.frame_end=(intro+p['seconds'])*p['fps']; s.render.fps=p['fps']; s.render.fps_base=1
cam=s.camera
if not cam: raise ValueError('Se necesita una cámara')
if (intro or p['followCamera']) and cam.animation_data: raise ValueError('La cámara ya tiene una trayectoria')
cam_start=cam.location.copy()
# A tracking shot must contain the entire rolling subject, even on a wide frame.
if (intro or p['followCamera']) and cam.data.type=='PERSP':
    from bpy_extras.object_utils import world_to_camera_view
    def projected_extent():
        points=[world_to_camera_view(s,cam,ob.matrix_world @ vertex.co) for vertex in ob.data.vertices]
        if not points or min(v.z for v in points)<=0: raise ValueError('El sujeto queda detrás de la cámara')
        return max(max(abs(v.x-.5),abs(v.y-.5)) for v in points)
    extent=projected_extent()
    if extent>.46:
        cam.data.lens*=.43/extent
        bpy.context.view_layer.update()
        if projected_extent()>.46: raise ValueError('El sujeto no cabe entero en el encuadre')
# Continue an authored forest on the animation copy if the requested travel exceeds the clearing.
for floor in list(s.objects):
    collection=bpy.data.collections.get(floor.get('forest_collection',''))
    if not collection: continue
    width=floor.dimensions.x
    if width<=0: raise ValueError('El claro carece de ancho')
    margin=max(4,(cam_start-origin).length)
    required=max(0,math.ceil((origin.x+distance+margin-floor.location.x-width/2)/width))
    if required>12: raise ValueError('El claro es demasiado corto para el recorrido solicitado')
    for tile in range(1,required+1):
        ground=floor.copy(); ground.location.x+=tile*width; s.collection.objects.link(ground)
        instance=bpy.data.objects.new('Continuación del bosque',None)
        instance.instance_type='COLLECTION'; instance.instance_collection=collection
        instance.location.x=tile*width; s.collection.objects.link(instance)
if intro:
    orientation=cam.matrix_world.to_quaternion()
    previous=orientation.copy()
    cam.rotation_mode='QUATERNION'
ob.rotation_mode='XYZ'; angle=ob.rotation_euler.y
# Keys at every output frame ensure a constant physical speed even with nonlinear default interpolation.
for frame in range(1,s.frame_end+1):
    t=max(0,(frame-start_roll)/(s.frame_end-start_roll))
    ob.location.x=origin.x+distance*t
    ob.rotation_euler.y=angle+2*math.pi*p['turns']*t
    ob.keyframe_insert(data_path='rotation_euler',frame=frame)
    ob.keyframe_insert(data_path='location',frame=frame)
    if intro and frame<=start_roll:
        phase=(frame-1)/(start_roll-1)
        sweep=Quaternion(Vector((0,0,1)),2*math.pi*phase) if frame<start_roll else Quaternion()
        cam.location=origin+sweep @ (cam_start-origin)
        pose=sweep @ orientation
        pose.make_compatible(previous)
        cam.rotation_quaternion=pose
        previous=pose.copy()
        cam.keyframe_insert(data_path='rotation_quaternion',frame=frame)
        cam.keyframe_insert(data_path='location',frame=frame)
    elif p['followCamera']:
        cam.location.x=cam_start.x+distance*t
        cam.keyframe_insert(data_path='location',frame=frame)
s['rolling_subject']=ob.name; s['rolling_radius']=radius
s.frame_set(1)
angle0=ob.rotation_euler.y; x0=ob.location.x
s.frame_set(s.frame_end)
actual=(ob.rotation_euler.y-angle0)/(2*math.pi); travel=ob.location.x-x0
if abs(actual-p['turns'])>.0001 or abs(travel-radius*2*math.pi*actual)>.001: raise ValueError('No coincide la rodadura')
if intro:
    for frame in range(1,start_roll+1):
        s.frame_set(frame)
        if (ob.location-origin).length>.0001 or abs(ob.rotation_euler.y-angle0)>.0001:
            raise ValueError('El sujeto se movió durante la introducción')
    if (cam.location-cam_start).length>.001 or abs(abs(cam.matrix_world.to_quaternion().dot(orientation))-1)>.0001:
        raise ValueError('La cámara no volvió al encuadre inicial')
s.frame_set(1)
bpy.ops.wm.save_as_mainfile(filepath=p['output'])
result={'subject':ob.name,'turns':round(actual,5),'travel':round(travel,5),'radius':round(radius,5),'frames':s.frame_end,'fps':s.render.fps,'seconds':s.frame_end/s.render.fps,'width':s.render.resolution_x,'height':s.render.resolution_y,'followCamera':p['followCamera']}
if intro: result.update(introOrbitSeconds=intro,rollSeconds=p['seconds'],orbitDegrees=360,stationaryIntro=True,returnedToInitialCamera=True,firstRollingFrame=start_roll)
`;
}

