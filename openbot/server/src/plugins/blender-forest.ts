// Model a bounded stand of trees on the planes selected by the scene author.
// Linked meshes keep the geometry cost independent of the number of instances.
export const forestProgram = `
forest_planes=[item for item in p['objects'] if item.get('surface')=='forest']
if forest_planes:
    import math, random
    def forest_mesh(kind, name, color):
        if kind=='trunk':
            bpy.ops.mesh.primitive_cone_add(vertices=9,radius1=1,radius2=.72,depth=2)
        else:
            bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2,radius=1)
        template=bpy.context.object
        mesh=template.data
        mat=bpy.data.materials.new(name)
        mat.diffuse_color=(*color,1)
        mesh.materials.append(mat)
        bpy.data.objects.remove(template,do_unlink=True)
        return mesh
    bark=forest_mesh('trunk','Corteza',(.105,.052,.024))
    leaves=[forest_mesh('crown','Follaje '+str(i),rgb) for i,rgb in enumerate(
        [(.048,.215,.081),(.092,.29,.105),(.22,.38,.092),(.038,.15,.082)])]
    def grow(group, mesh, name, pos, scale, rot=(0,0,0)):
        obj=bpy.data.objects.new(name,mesh)
        group.objects.link(obj)
        obj.location=pos; obj.scale=scale; obj.rotation_euler=rot
    for ground in forest_planes:
        if ground['shape']!='plane': raise ValueError('El bosque requiere un plano')
        group=bpy.data.collections.new('Bosque - '+ground['name'])
        scene.collection.children.link(group)
        scene.objects[ground['name']]['forest_collection']=group.name
        x,y,z=ground['location']; half_x,half_y=ground['scale'][:2]
        rng=random.Random(p['title']+'|'+ground['name'])
        for side in [-1,1]:
            for row in range(3):
                span=min(half_y*.88,(9.0+row*6))
                count=min(28,max(3,round(2*half_x/(4.2+row))))
                for i in range(count):
                    tx=x+half_x*((2*(i+rng.uniform(.15,.85))/count)-1)
                    ty=y+side*span*rng.uniform(.90,1.10)
                    h=rng.uniform(4.8,8.6); width=rng.uniform(1.3,2.25)
                    grow(group,bark,'Tronco',(tx,ty,z+h*.43),(.17+width*.06,.17+width*.06,h*.43))
                    heading=rng.uniform(-math.pi,math.pi)
                    for j in range(3):
                        a=heading+j*2*math.pi/3
                        dx,dy=math.cos(a),math.sin(a)
                        grow(group,bark,'Rama',(tx+dx*.43,ty+dy*.43,z+h*.59),(.10,.10,h*.18),(0,.49,a))
                        grow(group,rng.choice(leaves),'Copa',(tx+dx*width*.54,ty+dy*width*.54,z+h*(.78+.05*j)),(width,width*.90,h*.22),(0,.14,a))
                    if row==0 and i%2==0:
                        grow(group,rng.choice(leaves),'Sotobosque',(tx,ty-side*1.4,z+.29),(.94,.70,.54))
    bpy.ops.object.light_add(type='SUN')
    sun=bpy.context.object; sun.name='Luz solar del bosque'
    sun.rotation_euler=(.50,-.55,-.38); sun.data.energy=2.1; sun.data.angle=math.radians(18)
    scene.world.use_nodes=True
    sky=scene.world.node_tree.nodes.get('Background')
    sky.inputs['Color'].default_value=(.51,.71,.83,1)
    sky.inputs['Strength'].default_value=.45
`;
