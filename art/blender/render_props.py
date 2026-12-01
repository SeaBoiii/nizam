"""
Render static props (trees, rocks, buildings, settlement icons) with the same
3/4 orthographic camera as the troop sprites. Shadows are baked in via a
Cycles shadow catcher so props sit on the ground nicely.

blender -b --factory-startup -P art/blender/render_props.py -- <out_dir>
"""
import bpy, sys, os, math, json
from mathutils import Vector, Euler, Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(HERE, "quaternius_props.blend")
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else os.path.join(HERE, "..", "render", "props"))
ONLY = argv[1].split(",") if len(argv) > 1 else None
PITCH = 45.0

# name -> (objects, px_per_m, rotations, extra placement)
# objects: list of (object name, (x, y), rotZ deg, scale)
PROPS = {
    # battlefield props (same density as troops: 44 px/m) -- sizes in metres
    "pine":      ([("Pine_2", (0, 0), 0, 1.0)], 22, [0, 120, 240]),
    "oak":       ([("CommonTree_1", (0, 0), 0, 1.0)], 22, [0, 140]),
    "oak2":      ([("CommonTree_2", (0, 0), 0, 1.0)], 22, [0, 160]),
    "deadtree":  ([("DeadTree_2", (0, 0), 0, 1.0)], 22, [0]),
    "palm":      ([("PalmTree_1", (0, 0), 0, 1.0)], 22, [0, 90]),
    "palm2":     ([("PalmTree_3", (0, 0), 0, 1.0)], 22, [0]),
    "bush":      ([("Bush_Common", (0, 0), 0, 1.0)], 44, [0, 120]),
    "rock":      ([("Rock_Large_1", (0, 0), 0, 1.0)], 44, [0, 90]),
    "rock2":     ([("Rock_2", (0, 0), 0, 1.0)], 44, [0]),
    "rock3":     ([("Rock_4", (0, 0), 0, 1.0)], 44, [0]),
    "tent":      ([("Tent", (0, 0), 0, 1.0)], 44, [0, 90]),
    "house":     ([("Houses_FirstAge_1_Level3", (0, 0), 0, 1.0)], 22, [0, 90]),
    "hut":       ([("Houses_FirstAge_2_Level3", (0, 0), 0, 1.0)], 22, [0]),
    # campaign map settlement icons (small density)
    "map_town":  ([("Wonder_SecondAge_Level3", (0, 0), 0, 1.0),
                   ("Houses_SecondAge_1_Level1", (-24, -16), 15, 1.0),
                   ("Houses_FirstAge_1_Level3", (22, -18), -20, 1.0),
                   ("Houses_FirstAge_1_Level3", (27, 4), 70, 1.0),
                   ("Houses_SecondAge_1_Level1", (-27, 8), 100, 1.0),
                   ("Bell_Tower", (14, -22), 0, 0.8)], 2.2, [0]),
    "map_castle": ([("WonderWalls_SecondAge", (0, 0), 0, 1.0)], 2.6, [0]),
    "map_fort":  ([("Wonder_FirstAge_Level2", (0, 0), 0, 1.0)], 2.6, [0]),
    "map_village": ([("Farm_SecondAge_Level2", (0, 0), 0, 1.0),
                     ("Houses_FirstAge_1_Level3", (-10, -8), 30, 1.0),
                     ("Houses_FirstAge_2_Level3", (9, -9), -25, 1.0),
                     ("Houses_FirstAge_1_Level3", (-12, 7), 95, 1.0),
                     ("CommonTree_1", (13, 8), 0, 0.8),
                     ("CommonTree_2", (-4, 13), 0, 0.7)], 4.0, [0]),
    "map_desert_town": ([("Temple_SecondAge_Level3", (0, 0), 0, 1.4),
                         ("Wonder_SecondAge_Level3", (8, 6), 0, 0.75),
                         ("PalmTree_1", (-16, -14), 0, 1.6),
                         ("PalmTree_3", (18, -16), 0, 1.6),
                         ("Houses_FirstAge_2_Level3", (-18, 4), 30, 1.2)], 2.2, [0]),
    "map_camp":  ([("Tent", (0, 0), 20, 2.2), ("Tent", (-6, -4), -40, 2.0), ("Tent", (6, -5), 70, 2.0)], 5.0, [0]),
}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup():
    sc = bpy.context.scene
    try:
        sc.render.engine = "CYCLES"
    except TypeError:
        pass
    sc.cycles.samples = 48
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    sc.view_settings.view_transform = "Standard"
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy = 4.0
    sun.angle = math.radians(6)
    so = bpy.data.objects.new("sun", sun)
    sc.collection.objects.link(so)
    so.rotation_euler = Euler((math.radians(28), math.radians(-20), math.radians(-35)), "XYZ")
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs[0].default_value = (0.55, 0.6, 0.7, 1)
    bg.inputs[1].default_value = 0.9
    sc.world = world
    # shadow catcher ground
    bpy.ops.mesh.primitive_plane_add(size=400)
    g = bpy.context.active_object
    g.is_shadow_catcher = True
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam = bpy.data.objects.new("cam", cam_data)
    sc.collection.objects.link(cam)
    sc.camera = cam
    return sc, cam


def main():
    reset()
    with bpy.data.libraries.load(LIB, link=False) as (src, dst):
        dst.objects = list(src.objects)
    lib = {o.name: o for o in dst.objects if o is not None}
    sc, cam = setup()
    hold = bpy.data.collections.new("libhold")
    sc.collection.children.link(hold)
    for o in lib.values():
        hold.objects.link(o)
        o.hide_render = True
    bpy.context.view_layer.update()
    WM = {n: o.matrix_world.copy() for n, o in lib.items()}
    os.makedirs(OUT, exist_ok=True)
    manifest = {}
    for name, (parts, ppm, rots) in PROPS.items():
        if ONLY and name not in ONLY:
            continue
        group = []
        for (oname, (x, y), rz, s) in parts:
            srcobj = lib[oname]
            o = srcobj.copy()
            o.data = srcobj.data.copy()
            o.parent = None
            o.hide_render = False
            sc.collection.objects.link(o)
            if oname.startswith("Bush"):
                leaf = bpy.data.materials.get("Leaf")
                if leaf is None:
                    leaf = bpy.data.materials.new("Leaf")
                    leaf.use_nodes = True
                    b = next(n for n in leaf.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
                    b.inputs["Base Color"].default_value = (0.09, 0.22, 0.05, 1)
                    b.inputs["Roughness"].default_value = 0.85
                for sl in o.material_slots:
                    sl.material = leaf
            if oname.startswith("CommonTree"):
                for sl in o.material_slots:
                    m = sl.material
                    if not m or not m.use_nodes:
                        continue
                    b = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                    if b and not b.inputs["Base Color"].is_linked:
                        c = b.inputs["Base Color"].default_value
                        if c[1] > c[0]:
                            b.inputs["Base Color"].default_value = (min(1, c[0] * 1.7), min(1, c[1] * 1.7), min(1, c[2] * 1.5), 1)
            if oname.startswith("Rock"):
                stone = bpy.data.materials.get("Stone")
                if stone is None:
                    stone = bpy.data.materials.new("Stone")
                    stone.use_nodes = True
                    b = next(n for n in stone.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
                    b.inputs["Base Color"].default_value = (0.30, 0.29, 0.27, 1)
                    b.inputs["Roughness"].default_value = 0.9
                for sl in o.material_slots:
                    sl.material = stone
            mw = WM[oname]
            o.matrix_world = Matrix.Translation((x, y, 0)) @ Matrix.Rotation(math.radians(rz), 4, "Z") @ \
                Matrix.Scale(s, 4) @ Matrix.Translation(-mw.to_translation()) @ mw
            group.append(o)
        bpy.context.view_layer.update()
        for ri, rot in enumerate(rots):
            pivot = bpy.data.objects.new("pivot", None)
            sc.collection.objects.link(pivot)
            for o in group:
                o.parent = pivot
                o.matrix_parent_inverse = pivot.matrix_world.inverted()
            pivot.rotation_euler = (0, 0, math.radians(rot))
            bpy.context.view_layer.update()
            # bounds
            pts = []
            for o in group:
                pts += [o.matrix_world @ Vector(c) for c in o.bound_box]
            mn = Vector([min(p[i] for p in pts) for i in range(3)])
            mx = Vector([max(p[i] for p in pts) for i in range(3)])
            # project bounds onto camera plane
            p = math.radians(PITCH)
            up = Vector((0, math.sin(p), math.cos(p)))
            fw = Vector((0, math.cos(p), -math.sin(p)))
            corners = [Vector((a, b, c)) for a in (mn.x, mx.x) for b in (mn.y, mx.y) for c in (0, mx.z)]
            xs = [c.x for c in corners]
            ys = [c.dot(up) for c in corners]
            # shadow extends to the lower right
            w = (max(xs) - min(xs)) * 1.5 + 2
            h = (max(ys) - min(ys)) * 1.15 + 2
            cx = (max(xs) + min(xs)) / 2 + w * 0.12
            cy = (max(ys) + min(ys)) / 2 - h * 0.02
            size = max(w, h)
            cam.data.ortho_scale = size
            centre = Vector((cx, 0, 0)) + up * cy
            cam.location = centre - fw * 100
            cam.rotation_euler = Euler((math.radians(90 - PITCH), 0, 0), "XYZ")
            res = int(size * ppm)
            sc.render.resolution_x = res
            sc.render.resolution_y = res
            fn = f"{name}_{ri}.png"
            sc.render.filepath = os.path.join(OUT, fn)
            bpy.ops.render.render(write_still=True)
            # anchor: projection of world origin in pixels from top-left
            ax = (0 - (cx - size / 2)) / size * res
            ay = ((cy + size / 2) - 0) / size * res
            manifest[f"{name}_{ri}"] = dict(file=fn, anchor=[ax, ay], ppm=ppm, size=res)
            for o in group:
                mw = o.matrix_world.copy()
                o.parent = None
                o.matrix_world = mw
            bpy.data.objects.remove(pivot)
        for o in group:
            bpy.data.objects.remove(o)
    with open(os.path.join(OUT, "manifest.json"), "w") as fh:
        json.dump(manifest, fh, indent=1)
    print("DONE props", len(manifest))


main()
