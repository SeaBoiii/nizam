"""
Render the campaign map: displaced terrain + instanced trees, lit by a low
north-west sun, seen straight down by an orthographic camera.

blender -b --factory-startup -P art/blender/render_world.py -- [width]
"""
import bpy, sys, os, math
import numpy as np
from mathutils import Euler

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
WD = os.path.join(ROOT, "art", "world")
PROPS = os.path.join(HERE, "quaternius_props.blend")
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
RES_W = int(argv[0]) if argv else 4096
OUT = os.path.abspath(argv[1]) if len(argv) > 1 else os.path.join(WD, "map_render.png")

WW, WH = 2400, 1800
BU = 10.0                       # world units per blender unit
SX, SY = WW / BU, WH / BU       # 240 x 180
ZS = 15.0                       # height scale (blender units for h=1)
GW, GH = 1200, 900              # terrain grid resolution


def load_gray(path, w=None, h=None):
    img = bpy.data.images.load(path)
    W, H = img.size
    px = np.empty(W * H * 4, np.float32)
    img.pixels.foreach_get(px)
    a = px.reshape(H, W, 4)[::-1, :, 0]   # flip so row 0 = top
    return a, img


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene

    # ---------------- terrain mesh
    hgt, himg = load_gray(os.path.join(WD, "height.png"))
    H0, W0 = hgt.shape
    # resample to grid
    yi = (np.linspace(0, H0 - 1, GH)).astype(int)
    xi = (np.linspace(0, W0 - 1, GW)).astype(int)
    hg = hgt[yi][:, xi]
    hval = hg * 1.25 - 0.05           # back to h units
    z = np.maximum(hval, 0.0) * ZS
    xs = np.linspace(-SX / 2, SX / 2, GW)
    ys = np.linspace(SY / 2, -SY / 2, GH)
    XX, YY = np.meshgrid(xs, ys)
    verts = np.stack([XX, YY, z], -1).reshape(-1, 3)
    # faces
    idx = np.arange(GW * GH).reshape(GH, GW)
    a = idx[:-1, :-1].ravel()
    b = idx[:-1, 1:].ravel()
    c = idx[1:, 1:].ravel()
    d = idx[1:, :-1].ravel()
    faces = np.stack([a, d, c, b], -1)
    me = bpy.data.meshes.new("terrain")
    me.vertices.add(len(verts))
    me.vertices.foreach_set("co", verts.astype(np.float32).ravel())
    me.loops.add(faces.size)
    me.loops.foreach_set("vertex_index", faces.astype(np.int32).ravel())
    me.polygons.add(len(faces))
    me.polygons.foreach_set("loop_start", (np.arange(len(faces)) * 4).astype(np.int32))
    me.polygons.foreach_set("loop_total", np.full(len(faces), 4, np.int32))
    uvl = me.uv_layers.new(name="UV")
    u = (XX + SX / 2) / SX
    v = (YY + SY / 2) / SY
    uv = np.stack([u, v], -1).reshape(-1, 2)
    uvl.data.foreach_set("uv", uv[faces.ravel()].astype(np.float32).ravel())
    me.update(calc_edges=True)
    me.polygons.foreach_set("use_smooth", np.ones(len(faces), bool))
    terr = bpy.data.objects.new("terrain", me)
    sc.collection.objects.link(terr)

    mat = bpy.data.materials.new("terrain")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(os.path.join(WD, "color.png"))
    tex.interpolation = "Cubic"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    rtex = nt.nodes.new("ShaderNodeTexImage")
    rtex.image = bpy.data.images.load(os.path.join(WD, "rough.png"))
    rtex.image.colorspace_settings.name = "Non-Color"
    nt.links.new(rtex.outputs["Color"], bsdf.inputs["Roughness"])
    # subtle bump from noise for land texture
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 180.0
    noise.inputs["Detail"].default_value = 8.0
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.25
    bump.inputs["Distance"].default_value = 0.02
    nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    terr.data.materials.append(mat)

    # ---------------- trees
    with bpy.data.libraries.load(PROPS, link=False) as (src, dst):
        dst.objects = list(src.objects)
    lib = {o.name: o for o in dst.objects if o is not None}
    hold = bpy.data.collections.new("hold")
    sc.collection.children.link(hold)
    for o in lib.values():
        hold.objects.link(o)
    bpy.context.view_layer.update()
    mw = {n: o.matrix_world.copy() for n, o in lib.items()}
    hold.hide_render = True
    hold.hide_viewport = True

    def proto(name, height):
        srco = lib[name]
        o = srco.copy()
        o.data = srco.data.copy()
        o.parent = None
        o.data.transform(mw[name])
        from mathutils import Matrix as _M
        o.matrix_world = _M.Identity(4)
        # base to origin, scale to height
        co = np.array([vv.co[:] for vv in o.data.vertices])
        mn, mx = co.min(0), co.max(0)
        from mathutils import Matrix, Vector
        o.data.transform(Matrix.Translation(Vector((-(mn[0] + mx[0]) / 2, -(mn[1] + mx[1]) / 2, -mn[2]))))
        s = height / (mx[2] - mn[2])
        o.data.transform(Matrix.Scale(s, 4))
        c = bpy.data.collections.new("p_" + name)
        sc.collection.children.link(c)
        c.objects.link(o)
        c.hide_render = True
        c.hide_viewport = True
        return o

    pine = proto("Pine_2", 0.75)
    oak = proto("CommonTree_1", 0.62)
    oak2 = proto("CommonTree_2", 0.6)
    palm = proto("PalmTree_1", 0.55)

    rng = np.random.default_rng(3)
    hfun = lambda gx, gy: z[np.clip(gy, 0, GH - 1), np.clip(gx, 0, GW - 1)]

    def scatter(mask_file, objs, per_bu2):
        m, _ = load_gray(os.path.join(WD, mask_file))
        MH, MW = m.shape
        n = int(SX * SY * per_bu2)
        px = rng.random(n) * SX - SX / 2
        py = rng.random(n) * SY - SY / 2
        mx_ = ((px + SX / 2) / SX * (MW - 1)).astype(int)
        my_ = ((SY / 2 - py) / SY * (MH - 1)).astype(int)
        keep = rng.random(n) < m[my_, mx_]
        px, py = px[keep], py[keep]
        gx = ((px + SX / 2) / SX * (GW - 1)).astype(int)
        gy = ((SY / 2 - py) / SY * (GH - 1)).astype(int)
        pz = hfun(gx, gy)
        print(mask_file, "trees:", len(px))
        for k, ob in enumerate(objs):
            sel = (np.arange(len(px)) % len(objs)) == k
            pts = np.stack([px[sel], py[sel], pz[sel]], -1)
            pm = bpy.data.meshes.new("pts")
            pm.vertices.add(len(pts))
            pm.vertices.foreach_set("co", pts.astype(np.float32).ravel())
            po = bpy.data.objects.new("pts_" + ob.name, pm)
            sc.collection.objects.link(po)
            ps = po.modifiers.new("ps", "PARTICLE_SYSTEM").particle_system
            st = ps.settings
            st.type = "HAIR"
            st.use_advanced_hair = True
            st.emit_from = "VERT"
            st.use_emit_random = False
            st.count = len(pts)
            st.hair_length = 1.0
            st.render_type = "OBJECT"
            st.instance_object = ob
            st.particle_size = 1.0
            st.size_random = 0.35
            st.use_rotations = True
            st.rotation_mode = "GLOB_Z"
            st.phase_factor_random = 2.0
            st.use_rotation_instance = True
            po.show_instancer_for_render = False

    scatter("trees_pine.png", [pine], 9.0)
    scatter("trees_oak.png", [oak, oak2], 8.0)
    scatter("trees_palm.png", [palm], 6.0)

    # ---------------- lighting / camera
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy = 3.6
    sun.angle = math.radians(2.5)
    sun.color = (1.0, 0.96, 0.88)
    so = bpy.data.objects.new("sun", sun)
    sc.collection.objects.link(so)
    so.rotation_euler = Euler((math.radians(58), 0, math.radians(-135)), "XYZ")  # from NW, 32 deg elevation
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs[0].default_value = (0.55, 0.65, 0.8, 1)
    bg.inputs[1].default_value = 0.75
    sc.world = world

    cd = bpy.data.cameras.new("cam")
    cd.type = "ORTHO"
    cd.ortho_scale = SX
    cam = bpy.data.objects.new("cam", cd)
    sc.collection.objects.link(cam)
    cam.location = (0, 0, 60)
    cam.rotation_euler = (0, 0, 0)
    cd.clip_end = 200
    sc.camera = cam
    sc.render.resolution_x = RES_W
    sc.render.resolution_y = int(RES_W * SY / SX)
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            sc.render.engine = eng
            break
        except TypeError:
            pass
    try:
        sc.eevee.taa_render_samples = 24
        sc.eevee.use_shadows = True
        sc.eevee.shadow_resolution_scale = 1.0
    except Exception as e:
        print("eevee settings", e)
    sc.view_settings.view_transform = "AgX"
    try:
        sc.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass
    sc.render.image_settings.file_format = "PNG"
    sc.render.filepath = OUT
    bpy.ops.render.render(write_still=True)
    print("DONE world", OUT)


main()
