"""Build an editable armature and render from the actual exported ModelPart data.
Blender 4.5 LTS. No external packages, image editing or reference art in scene.
"""
import bpy
import json
import math
import sys
from mathutils import Euler, Matrix, Vector
from pathlib import Path

root = Path(__file__).resolve().parent
flags = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
model = json.loads((root / "bloom.json").read_text())
full = "final" in flags
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.name = "Bloom · White Lily"
scene.render.engine = 'CYCLES'
scene.cycles.samples = 20 if full else 3
scene.cycles.use_denoising = True
scene.render.threads_mode = 'FIXED'
scene.render.threads = 6
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.view_settings.view_transform = 'Standard'
scene.view_settings.look = 'None'
scene.view_settings.exposure = -.71
scene.world = bpy.data.worlds.new("Daylight")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.74, .81, .92, 1.0)
scene.world.node_tree.nodes["Background"].inputs[1].default_value = .52
art = bpy.data.collections.new("WhiteLily • editable")
scene.collection.children.link(art)
atlas = bpy.data.images.load(str(root / "bloom.png"))
atlas.pack()
atlas.filepath = "//bloom.png"
material = bpy.data.materials.new("Hand-painted atlas • nearest")
material.use_nodes = True
nodes = material.node_tree.nodes
links = material.node_tree.links
bsdf = nodes.get("Principled BSDF")
tex = nodes.new("ShaderNodeTexImage")
tex.image = atlas
tex.interpolation = 'Closest'
tex.location = (-380, 260)
links.new(tex.outputs['Color'],bsdf.inputs['Base Color'])
links.new(tex.outputs['Color'],bsdf.inputs['Emission Color'])
bsdf.inputs['Emission Strength'].default_value = .13
bsdf.inputs['Roughness'].default_value = .8
bsdf.inputs['Specular IOR Level'].default_value = .08
roots = dict(head=(0,0,0),body=(0,0,0),left_arm=(5,2.5,0),right_arm=(-5,2.5,0),left_leg=(1.9,12,0),right_leg=(-1.9,12,0))
convert = Matrix(((1,0,0),(0,0,1),(0,-1,0)))
def world(point):
    return convert @ Vector(point) / 16 + Vector((0,0,1.5))
def rot(angles):
    return Euler(angles,'XYZ').to_matrix()

def mesh_for(part):
    verts, faces, texcoords = [], [], []
    joint = part['bone']
    center = Vector(roots[joint]) + Vector(part['pivot'])
    orientation = rot(part['rotation'])
    for box in part['boxes']:
        n = len(verts)
        w,h,d = box['size']
        for point in [(0,0,0),(w,0,0),(w,h,0),(0,h,0),(0,0,d),(w,0,d),(w,h,d),(0,h,d)]:
            v = center + orientation @ (Vector(box['origin']) + Vector(point))
            verts.append(world(v))
        u,v = box['uv']
        a,b,c = (w*8,h*8,d*8)
        def face(indices,x,y,dx,dy):
            faces.append(tuple(n+i for i in indices))
            texcoords.extend([((u+xx)/model['width'],1-(v+yy)/model['height']) for xx, yy in [(x+dx,y),(x,y),(x,y+dy),(x+dx,y+dy)]])
        face([5,4,0,1],c,0,a,c)
        face([2,3,7,6],c+a,c,a,-c)
        face([0,4,7,3],0,c,c,b)
        face([1,0,3,2],c,c,a,b)
        face([5,1,2,6],c+a,c,c,b)
        face([4,5,6,7],2*c+a,c,a,b)
    mesh=bpy.data.meshes.new(part['name'])
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(material)
    uv=mesh.uv_layers.new()
    for index, coord in enumerate(texcoords):
        uv.data[index].uv = coord
    mesh.update()
    return mesh
armdata = bpy.data.armatures.new("Lily rig")
rig = bpy.data.objects.new("WhiteLily", armdata)
art.objects.link(rig)
bpy.context.view_layer.objects.active = rig
rig.select_set(True)
armdata.display_type = 'STICK'
bpy.ops.object.mode_set(mode='EDIT')
for joint, center in roots.items():
    bone = armdata.edit_bones.new(joint)
    bone.head = world(center)
    bone.tail = bone.head + Vector((0,0,.44 if joint=='head' else -.6))
for part in model['parts']:
    bone = armdata.edit_bones.new(part['name'])
    bone.parent = armdata.edit_bones[part['bone']]
    bone.head = world(Vector(roots[part['bone']])+Vector(part['pivot']))
    bone.tail = bone.head + convert @ rot(part['rotation']) @ Vector((0,.095,0))
bpy.ops.object.mode_set(mode='OBJECT')
for part in model['parts']:
    mesh = mesh_for(part)
    obj=bpy.data.objects.new(part['name'],mesh)
    art.objects.link(obj)
    group=obj.vertex_groups.new(name=part['name'])
    group.add(range(len(mesh.vertices)),1.0,'REPLACE')
    modifier=obj.modifiers.new("Rigid weight","ARMATURE")
    modifier.object=rig
    obj.parent=rig
    obj["bone"]=part["bone"]
    obj["pivot"]=part["pivot"]
    obj["rotation_zyx"]=part["rotation"]
rig.select_set(False)
def light(name,position,target,color,watts,size):
    data=bpy.data.lights.new(name,'AREA')
    data.energy=watts; data.color=color; data.shape='DISK'; data.size=size
    obj=bpy.data.objects.new(name,data)
    scene.collection.objects.link(obj); obj.location=position
    obj.rotation_euler=(Vector(target)-obj.location).to_track_quat('-Z','Y').to_euler()
light('Morning',(-3,-4,6),(0,0,1),(1,.84,.72),398,4.8)
light('Window',(3,-3,2),(0,0,1),(.91,.92,1),142,3.5)
light('Edge',(-1,2,3.2),(0,0,1),(1,.85,.63),348,2.8)
cam=bpy.data.objects.new('Portrait camera',bpy.data.cameras.new('Orthographic'))
scene.collection.objects.link(cam)
scene.camera=cam
cam.data.type='ORTHO'
def focus(height,width,pitch=4):
    angle=math.radians(pitch)
    cam.location=(0,-7, height+7*math.tan(angle))
    cam.rotation_euler=(math.pi/2-angle,0,0)
    cam.data.ortho_scale=width
def solid(name,color):
    mat=bpy.data.materials.new(name)
    mat.use_nodes=True
    shader=mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs[0].default_value = (*color,1.0)
    shader.inputs['Roughness'].default_value=1.0
    return mat
def backdrop():
    # A smooth physical infinity cove joins the floor and the matte background.
    curve=[(-6,-.008)]+[(1+math.sin(i*math.pi/32),1-math.cos(i*math.pi/32)-.008) for i in range(17)]+[(2,8)]
    mesh=bpy.data.meshes.new('Paper')
    mesh.from_pydata([(x,y,z) for y,z in curve for x in [-15,15]], [],[(i,i+1,i+3,i+2) for i in range(0,len(curve)*2-2,2)])
    mesh.materials.append(solid("Eucalyptus",(.18,.245,.205)))
    obj=bpy.data.objects.new('Backdrop',mesh);scene.collection.objects.link(obj)
backdrop()
def render(name,x,y):
    scene.render.resolution_x=x;scene.render.resolution_y=y
    scene.render.filepath=str(root/name)
    bpy.ops.render.render(write_still=True)
def pose(bone, angles):
    pb=rig.pose.bones[bone]
    orientation=pb.bone.matrix_local.to_3x3().normalized()
    delta=convert @ rot([math.radians(v) for v in angles]) @ convert.transposed()
    pb.rotation_quaternion=(orientation.transposed()@delta@orientation).to_quaternion()
def hero():
    rig.location=(0,0,0)
    rig.rotation_euler.z=math.radians(-25)
    pose('head',[-2,-4,-2])
    pose('right_arm',[6,0,4])
    pose('left_arm',[-4,0,-6])
    pose('left_leg',[8,0,-1])
    pose('right_leg',[-6,0,2])
    focus(1.02,2.28,3)
    if "detail" in flags:
        focus(1.55,1.18,2)
    if full:
        bpy.context.preferences.filepaths.save_version=0
        scene.render.resolution_x, scene.render.resolution_y = 1200, 1740
        scene.render.filepath = "//portrait-render.png"
        for screen in bpy.data.screens:
            for area in screen.areas:
                if area.type == 'VIEW_3D':
                    space = area.spaces.active
                    space.overlay.show_overlays = False
                    space.shading.color_type = 'TEXTURE'
                    space.shading.light = 'STUDIO'
                    space.region_3d.view_perspective = 'CAMERA'
        bpy.ops.wm.save_as_mainfile(filepath=str(root/'Bloom.blend'))
    render("portrait-render.png",1200 if full else 580,1740 if full else 842)
def sheet():
    # Real orthographic views of the same rest geometry. Reuse the exported UVs.
    for i,angle in enumerate((0,-35,-90,180)):
        offset=(i-1.5)*1.28
        if i==0:
            rig.location.x=offset
        else:
            for obj in list(art.objects):
                if obj==rig:continue
                duplicate=bpy.data.objects.new("Turntable",obj.data)
                scene.collection.objects.link(duplicate)
                duplicate.location.x=offset
                duplicate.rotation_euler.z=math.radians(angle)
    focus(1.055,5.16,2)
    render("turntable.png",2880 if full else 1620,1320 if full else 748)
def distance():
    # Perspective reference. Camera eye at player height, 70 degree vertical FOV.
    cam.data.type = 'PERSP'
    cam.data.sensor_fit = 'VERTICAL'
    cam.data.lens = cam.data.sensor_height / (2 * math.tan(math.radians(35)))
    cam.location = (0, -2, 1.62)
    cam.rotation_euler = (math.pi / 2 - math.atan2(.54, 2.5), 0, 0)
    rig.location.x = -.59
    for obj in list(art.objects):
        if obj == rig:
            continue
        duplicate = bpy.data.objects.new("Distance sample", obj.data)
        scene.collection.objects.link(duplicate)
        duplicate.location = (.88, 1, 0)
        duplicate.rotation_euler.z = math.radians(-27)
    render("distance.png", 1400 if full else 935, 1080 if full else 720)

if 'distance' in flags:distance()
elif 'sheet' in flags:sheet()
else:hero()
