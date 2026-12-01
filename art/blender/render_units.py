"""
Nizam sprite renderer (headless Blender).

Builds a troop model from the CC0 Quaternius assets in quaternius_assets.blend,
recolours its team cloth to a magenta key colour (recoloured per faction at
runtime), and renders 8-direction animation frames with a fixed orthographic
3/4 camera.

Usage:
  blender -b --factory-startup -P art/blender/render_units.py -- <unit> <out_dir> [--test|--debug]
"""
import bpy, sys, os, math, json
from mathutils import Matrix, Vector, Euler

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(HERE, "quaternius_assets.blend")

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
UNIT = argv[0] if argv else "inf_light"
OUT = os.path.abspath(argv[1] if len(argv) > 1 else os.path.join(HERE, "..", "render", UNIT))
TEST = "--test" in argv

KEY = (1.0, 0.0, 1.0)          # team key colour (magenta)
PX_PER_M = 44                   # texture density (final pixels per metre)
SS = 2                          # supersampling factor
PITCH = 45.0                    # camera elevation (degrees above horizon)

UNITS = {
    "inf_light":    dict(body="adventurer", weapons=["sword", "shield_round"], anims="melee"),
    "inf_heavy":    dict(body="king", weapons=["sword", "shield_heater"], anims="melee"),
    "spear":        dict(body="hooded", weapons=["spear", "shield_round"], anims="spear"),
    "archer":       dict(body="hooded", weapons=["bow", "quiver"], anims="archer"),
    "cav_light":    dict(body="hooded", horse=True, weapons=["sword", "shield_round"], anims="cav"),
    "cav_heavy":    dict(body="king", horse=True, weapons=["lance", "shield_heater"], anims="cav_lance"),
    "horse_archer": dict(body="adventurer", horse=True, weapons=["bow", "quiver"], anims="cav_archer"),
    "lord":         dict(body="king", horse=True, weapons=["sword", "shield_heater", "banner"], anims="cav", crown=True),
}

# anim -> (source, frames, loop). "H:x|R:y" = horse action x, rider action y.
ANIMSETS = {
    "melee":  {"idle": ("Idle_Sword", 4, True), "walk": ("Walk", 8, True), "run": ("Run", 6, True),
               "attack": ("Sword_Slash", 8, False), "die": ("Death", 8, False)},
    "spear":  {"idle": ("Idle_Sword", 4, True), "walk": ("Walk", 8, True), "run": ("Run", 6, True),
               "attack": ("Punch_Right", 8, False), "die": ("Death", 8, False)},
    "archer": {"idle": ("Idle_Neutral", 4, True), "walk": ("Walk", 8, True), "run": ("Run", 6, True),
               "attack": ("BOW", 8, False), "die": ("Death", 8, False)},
    "cav":        {"idle": ("H:Idle|R:Idle_Sword", 4, True), "walk": ("H:Walk|R:Idle_Sword", 8, True),
                   "run": ("H:Gallop|R:Idle_Sword", 8, True), "attack": ("H:Gallop|R:Sword_Slash", 8, False),
                   "die": ("H:Death|R:Idle_Sword", 8, False)},
    "cav_lance":  {"idle": ("H:Idle|R:Idle_Sword", 4, True), "walk": ("H:Walk|R:Idle_Sword", 8, True),
                   "run": ("H:Gallop|R:LANCE", 8, True), "attack": ("H:Gallop|R:LANCE", 8, False),
                   "die": ("H:Death|R:Idle_Sword", 8, False)},
    "cav_archer": {"idle": ("H:Idle|R:Idle_Neutral", 4, True), "walk": ("H:Walk|R:Idle_Neutral", 8, True),
                   "run": ("H:Gallop|R:Idle_Neutral", 8, True), "attack": ("H:Idle|R:BOW", 8, False),
                   "die": ("H:Death|R:Idle_Neutral", 8, False)},
}
CUSTOM = ("BOW", "LANCE")

BODY_ROOTS = {"adventurer": "RootNode.006", "king": "RootNode.009", "hooded": "RootNode.010"}
HORSE_ROOT = "RootNode.007"
WEAPON_OBJ = {"sword": "Sword", "shield_round": "Shield_Round_2", "shield_heater": "Shield_Heater_2",
              "spear": "Spear", "bow": "Bow_Wooden"}
# (mesh base name, material base name) pairs that become team colour
TEAM_MATS = {"adventurer": {("Adventurer_Body", "Green"), ("Adventurer_Body", "LightGreen")},
             "king": {("King_Body", "Blue")},
             "hooded": {("Medieval_Body", "LightBrown")}}


def base(name):
    return name.split(".")[0]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def append_all():
    with bpy.data.libraries.load(LIB, link=False) as (src, dst):
        dst.objects = list(src.objects)
        dst.actions = list(src.actions)
    return {o.name: o for o in dst.objects if o is not None}


def link_tree(root, coll):
    stack = [root]
    while stack:
        o = stack.pop()
        if o.name not in coll.objects:
            coll.objects.link(o)
        stack.extend(o.children)


def find_child(root, pred):
    stack = [root]
    while stack:
        o = stack.pop()
        if pred(o):
            return o
        stack.extend(o.children)
    return None


def flat_mat(name, rgb, rough=0.8, metal=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*rgb, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    return m


def key_material():
    m = bpy.data.materials.get("TEAM_KEY")
    if m:
        return m
    m = flat_mat("TEAM_KEY", KEY, rough=1.0)
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    for k in ("Specular IOR Level", "Specular"):
        if k in b.inputs:
            b.inputs[k].default_value = 0.0
    return m


def get_action(name):
    for n in (name, "CharacterArmature|" + name, "AnimalArmature|" + name):
        a = bpy.data.actions.get(n)
        if a:
            return a
    raise RuntimeError("missing action " + name)


def set_action(arm, action_name):
    act = get_action(action_name)
    ad = arm.animation_data or arm.animation_data_create()
    for t in list(ad.nla_tracks):
        ad.nla_tracks.remove(t)
    ad.action = act
    try:
        if getattr(ad, "action_slot", None) is None and len(act.slots):
            ad.action_slot = act.slots[0]
    except Exception:
        pass
    return act


_INITIAL_POSE = {}


def save_pose(arm):
    _INITIAL_POSE[arm.name] = {pb.name: (pb.location.copy(), pb.rotation_quaternion.copy(),
                                         pb.rotation_euler.copy(), pb.scale.copy(), pb.rotation_mode)
                               for pb in arm.pose.bones}


def clear_anim(arm):
    ad = arm.animation_data or arm.animation_data_create()
    for t in list(ad.nla_tracks):
        ad.nla_tracks.remove(t)
    ad.action = None
    for pb in arm.pose.bones:
        loc, q, e, sc, mode = _INITIAL_POSE[arm.name][pb.name]
        pb.rotation_mode = mode
        pb.location, pb.rotation_quaternion, pb.rotation_euler, pb.scale = loc, q, e, sc


# ---------------------------------------------------------------- weapon placement
def normalize_weapon(o, target_len, grip_frac, wide_end_is="hilt"):
    """Long axis -> +Z, length target_len, grip point at origin.
    grip_frac measured from the base end (hilt for swords, butt for spears)."""
    import numpy as np
    me = o.data
    co = np.array([v.co[:] for v in me.vertices])
    mn, mx = co.min(0), co.max(0)
    ax = int(np.argmax(mx - mn))
    L = float((mx - mn)[ax])
    t = (co[:, ax] - mn[ax]) / L
    others = [i for i in range(3) if i != ax]

    def width(mask):
        sub = co[mask][:, others]
        return float((sub.max(0) - sub.min(0)).sum()) if len(sub) else 0.0
    lo_is_wide = width(t < 0.3) > width(t > 0.7)
    if wide_end_is == "hilt":
        base_lo = lo_is_wide
    elif wide_end_is == "tip":
        base_lo = not lo_is_wide
    else:
        base_lo = True
    axis = Vector((0.0, 0.0, 0.0))
    axis[ax] = 1.0 if base_lo else -1.0
    centre = Vector(((mn + mx) / 2).tolist())
    base_pt = centre.copy()
    base_pt[ax] = float(mn[ax] if base_lo else mx[ax])
    grip = base_pt + axis * (L * grip_frac)
    rot = axis.rotation_difference(Vector((0, 0, 1))).to_matrix().to_4x4()
    me.transform(Matrix.Translation(-grip))
    me.transform(rot)
    me.transform(Matrix.Scale(target_len / L, 4))
    me.update()


def hand_frame(arm, side):
    """(origin, F finger dir, U thumb-side dir perpendicular to F, N=F x U) in world space."""
    mw = arm.matrix_world
    p_mid = mw @ arm.pose.bones["Middle1." + side].head
    p_wr = mw @ arm.pose.bones["Wrist." + side].head
    p_ix = mw @ arm.pose.bones["Index1." + side].head
    p_pk = mw @ arm.pose.bones["Pinky1." + side].head
    F = (p_mid - p_wr).normalized()
    T = p_ix - p_pk
    U = (T - F * T.dot(F)).normalized()
    N = F.cross(U).normalized()
    return p_wr.lerp(p_mid, 0.75), F, U, N


def forearm_frame(arm, side):
    mw = arm.matrix_world
    p_el = mw @ arm.pose.bones["LowerArm." + side].head
    p_wr = mw @ arm.pose.bones["Wrist." + side].head
    A = (p_wr - p_el).normalized()
    return p_el.lerp(p_wr, 0.55), A


def frame_matrix(origin, X, Y, Z):
    m = Matrix((X, Y, Z)).transposed().to_4x4()
    m.translation = origin
    return m


def parent_keep(o, arm, bone, world):
    o.parent = arm
    o.parent_type = "BONE"
    o.parent_bone = bone
    o.matrix_parent_inverse = Matrix.Identity(4)
    bpy.context.view_layer.update()
    # compute basis so that world matches: world = arm_w @ bone_pose @ T(tail) @ basis
    pb = arm.pose.bones[bone]
    bone_w = arm.matrix_world @ pb.matrix @ Matrix.Translation((0, pb.bone.length, 0))
    o.matrix_basis = bone_w.inverted() @ world
    bpy.context.view_layer.update()


def weapon_mesh(objs, key, coll):
    src = objs[WEAPON_OBJ[key]]
    o = src.copy()
    o.data = src.data.copy()
    o.parent = None
    coll.objects.link(o)
    o.data.transform(src.matrix_world)
    o.data.transform(Matrix.Translation(-src.matrix_world.to_translation()))
    o.matrix_world = Matrix.Identity(4)
    return o


def ref_pose(arm):
    set_action(arm, "Idle_Sword")
    bpy.context.scene.frame_set(0)
    bpy.context.view_layer.update()


def attach_weapons(arm, keys, objs, coll):
    import numpy as np
    out = []
    km = key_material()
    ref_pose(arm)
    for k in keys:
        if k == "sword":
            o = weapon_mesh(objs, "sword", coll)
            normalize_weapon(o, 0.95, 0.1, "hilt")
            org, F, U, N = hand_frame(arm, "R")
            parent_keep(o, arm, "Middle1.R", frame_matrix(org, N, F, U))
        elif k in ("spear", "lance"):
            o = weapon_mesh(objs, "spear", coll)
            normalize_weapon(o, 2.7 if k == "lance" else 2.3, 0.4 if k == "spear" else 0.3, "tip")
            org, F, U, N = hand_frame(arm, "R")
            if k == "spear":
                # upright, tilted slightly forward (-Y) at the idle pose
                Z = Vector((0, -0.35, 1)).normalized()
            else:
                # lance couched forward and slightly down
                Z = Vector((0.05, -1, 0.12)).normalized()
            X = Vector((1, 0, 0))
            Y = Z.cross(X).normalized()
            X = Y.cross(Z).normalized()
            parent_keep(o, arm, "Middle1.R", frame_matrix(org, X, Y, Z))
        elif k in ("shield_round", "shield_heater"):
            o = weapon_mesh(objs, k, coll)
            for s in o.material_slots:
                if s.material and base(s.material.name) in ("White", "LightWood"):
                    s.material = km
            co = np.array([v.co[:] for v in o.data.vertices])
            mn, mx = co.min(0), co.max(0)
            o.data.transform(Matrix.Translation(Vector((-(mn + mx) / 2).tolist())))
            dims = mx - mn
            o.data.transform(Matrix.Scale((0.66 if k == "shield_round" else 0.78) / float(max(dims)), 4))
            thin = int(np.argmin(dims))
            # make local +Z the face normal (front), +Y up
            if thin == 1:   # model faces -Y or +Y with Z up
                o.data.transform(Matrix.Rotation(math.radians(-90), 4, "X"))   # (x,y,z)->(x,z,-y)
            org, A = forearm_frame(arm, "L")
            chest = arm.matrix_world @ arm.pose.bones["Chest"].head
            side = org - chest
            side.z = 0
            out_n = side.normalized()
            up = Vector((0, 0, 1))
            X = up.cross(out_n).normalized()
            parent_keep(o, arm, "LowerArm.L", frame_matrix(org + out_n * 0.06, X, up, out_n))
        elif k == "bow":
            o = weapon_mesh(objs, "bow", coll)
            normalize_weapon(o, 1.3, 0.5, "centre")
            set_action(arm, "Idle_Gun_Pointing")
            bpy.context.scene.frame_set(0)
            bpy.context.view_layer.update()
            org, F, U, N = hand_frame(arm, "L")
            X, Y, Z = Vector((0, -1, 0)), Vector((1, 0, 0)), Vector((0, 0, 1))
            parent_keep(o, arm, "Middle1.L", frame_matrix(org, X, Y, Z))
            ref_pose(arm)
        elif k == "quiver":
            bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.06, depth=0.6)
            o = bpy.context.active_object
            o.data.materials.append(flat_mat("Quiver", (0.16, 0.08, 0.03)))
            p = arm.matrix_world @ arm.pose.bones["Chest"].head
            w = Matrix.Translation(p + Vector((0.08, 0.16, -0.05))) @ Matrix.Rotation(math.radians(-25), 4, "Y")
            parent_keep(o, arm, "Chest", w)
            bpy.ops.mesh.primitive_cone_add(vertices=6, radius1=0.07, depth=0.12)
            f = bpy.context.active_object
            f.data.materials.append(flat_mat("Fletch", (0.85, 0.82, 0.75)))
            parent_keep(f, arm, "Chest", w @ Matrix.Translation((0, 0, 0.34)))
            out.append(f)
        elif k == "banner":
            bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=0.025, depth=3.2)
            pole = bpy.context.active_object
            pole.data.materials.append(flat_mat("Pole", (0.15, 0.09, 0.04)))
            bpy.ops.mesh.primitive_plane_add(size=1.0)
            cloth = bpy.context.active_object
            cloth.data.transform(Matrix.Rotation(math.radians(90), 4, "X"))
            cloth.data.transform(Matrix.Diagonal((0.9, 1, 1.2, 1)))
            cloth.data.transform(Matrix.Translation((0.47, 0, 0.9)))
            cloth.data.materials.append(km)
            p = arm.matrix_world @ arm.pose.bones["Chest"].head
            w = Matrix.Translation(p + Vector((-0.12, 0.2, 0.9)))
            parent_keep(pole, arm, "Chest", w)
            parent_keep(cloth, arm, "Chest", w)
            out.append(cloth)
            o = pole
        else:
            continue
        out.append(o)
    clear_anim(arm)
    return out


# ---------------------------------------------------------------- build
def build():
    spec = UNITS[UNIT]
    objs = append_all()
    coll = bpy.context.scene.collection
    body_root = objs[BODY_ROOTS[spec["body"]]]
    link_tree(body_root, coll)
    arm = find_child(body_root, lambda o: o.type == "ARMATURE")
    save_pose(arm)
    for o in list(body_root.children_recursive):
        if o.type == "MESH" and base(o.name) in ("Backpack", "Sword"):
            o.hide_render = True
    team = TEAM_MATS[spec["body"]]
    km = key_material()
    for o in body_root.children_recursive:
        if o.type != "MESH":
            continue
        for s in o.material_slots:
            if s.material and (base(o.name), base(s.material.name)) in team:
                s.material = km
            elif s.material and base(s.material.name) == "Gold" and spec["body"] == "king" and not spec.get("crown"):
                s.material = flat_mat("Steel_band", (0.32, 0.33, 0.36), rough=0.45, metal=0.8)
    horse_root = harm = None
    if spec.get("horse"):
        horse_root = objs[HORSE_ROOT]
        link_tree(horse_root, coll)
        harm = find_child(horse_root, lambda o: o.type == "ARMATURE")
        save_pose(harm)
    weapons = attach_weapons(arm, spec["weapons"], objs, coll)
    for o in weapons:
        for sl in o.material_slots:
            if sl.material and base(sl.material.name) in ("DarkWood", "LightWood") and o.name.startswith("Bow"):
                b = next(n for n in sl.material.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
                c = b.inputs["Base Color"].default_value
                b.inputs["Base Color"].default_value = (min(1, c[0] * 3.2), min(1, c[1] * 3.2), min(1, c[2] * 2.2), 1)
    if harm:
        seat_rider(body_root, arm, harm)
    return spec, body_root, arm, horse_root, harm, weapons


def seat_rider(body_root, arm, harm):
    set_action(harm, "Idle")
    set_action(arm, "Idle_Sword")
    bpy.context.scene.frame_set(0)
    bpy.context.view_layer.update()
    torso = harm.matrix_world @ harm.pose.bones["Torso"].head
    back = harm.matrix_world @ harm.pose.bones["Back"].head
    hips = arm.matrix_world @ arm.pose.bones["Hips"].head
    seat = torso.lerp(back, 0.35)
    print("SEAT torso", torso, "back", back, "hips", hips)
    off = seat + Vector((0, 0, 0.16)) - hips
    body_root.location = body_root.location + off
    bpy.context.view_layer.update()
    world = body_root.matrix_world.copy()
    body_root.parent = harm
    body_root.parent_type = "BONE"
    body_root.parent_bone = "Torso"
    body_root.matrix_parent_inverse = Matrix.Identity(4)
    bpy.context.view_layer.update()
    pb = harm.pose.bones["Torso"]
    bone_w = harm.matrix_world @ pb.matrix @ Matrix.Translation((0, pb.bone.length, 0))
    body_root.matrix_basis = bone_w.inverted() @ world
    clear_anim(arm)
    clear_anim(harm)
    bpy.context.view_layer.update()


# ---------------------------------------------------------------- custom poses
def pose_rot(arm, bone, euler_deg):
    pb = arm.pose.bones[bone]
    pb.rotation_mode = "XYZ"
    pb.rotation_euler = Euler([math.radians(a) for a in euler_deg], "XYZ")


def apply_custom(arm, name, t):
    if name == "LANCE":
        set_action(arm, "Idle_Sword")
    elif name == "BOW":
        set_action(arm, "Gun_Shoot")


def apply_riding(arm):
    """Overlay seated legs onto whatever action is playing (pose bones after eval)."""
    for side, sgn in (("L", 1), ("R", -1)):
        pb = arm.pose.bones["UpperLeg." + side]
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = Euler((math.radians(-75), 0, math.radians(30 * sgn)), "XYZ")
        pb = arm.pose.bones["LowerLeg." + side]
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = Euler((math.radians(80), 0, 0), "XYZ")


def sample_frames(act, n, loop):
    a, b = act.frame_range
    if loop:
        return [a + (b - a) * i / n for i in range(n)]
    return [a + (b - a) * i / (n - 1) for i in range(n)]


# ---------------------------------------------------------------- scene
def setup_render(cav):
    sc = bpy.context.scene
    for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            sc.render.engine = eng
            break
        except TypeError:
            pass
    sc.render.film_transparent = True
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    sc.view_settings.view_transform = "Standard"
    sc.view_settings.look = "None"
    cell_m = 4.0 if cav else 2.8
    px = int(cell_m * PX_PER_M) * SS
    sc.render.resolution_x = px
    sc.render.resolution_y = px
    sc.render.resolution_percentage = 100
    try:
        sc.eevee.taa_render_samples = 16
    except Exception:
        pass
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = cell_m
    cam = bpy.data.objects.new("cam", cam_data)
    sc.collection.objects.link(cam)
    p = math.radians(PITCH)
    d = 20
    target = Vector((0, 0, 0.95 if not cav else 1.3))
    cam.location = target + Vector((0, -d * math.cos(p), d * math.sin(p)))
    cam.rotation_euler = Euler((math.radians(90 - PITCH), 0, 0), "XYZ")
    sc.camera = cam
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy = 4.0
    sun.angle = math.radians(8)
    so = bpy.data.objects.new("sun", sun)
    sc.collection.objects.link(so)
    so.rotation_euler = Euler((math.radians(40), math.radians(-30), math.radians(-35)), "XYZ")
    fill = bpy.data.lights.new("fill", "SUN")
    fill.energy = 1.3
    fo = bpy.data.objects.new("fill", fill)
    sc.collection.objects.link(fo)
    fo.rotation_euler = Euler((math.radians(-60), math.radians(20), math.radians(150)), "XYZ")
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs[0].default_value = (0.55, 0.6, 0.7, 1)
    bg.inputs[1].default_value = 0.9
    sc.world = world
    return sc


def debug():
    reset()
    spec, body_root, arm, horse_root, harm, weapons = build()
    set_action(arm, "Idle_Sword")
    bpy.context.scene.frame_set(0)
    dg = bpy.context.evaluated_depsgraph_get()

    def bb(o):
        oe = o.evaluated_get(dg)
        pts = [oe.matrix_world @ Vector(c) for c in oe.bound_box]
        mn = [min(p[i] for p in pts) for i in range(3)]
        mx = [max(p[i] for p in pts) for i in range(3)]
        return [round(mx[i] - mn[i], 3) for i in range(3)], [round((mx[i] + mn[i]) / 2, 3) for i in range(3)]
    for o in weapons:
        print("W", o.name, bb(o))
    print("root rot", [tuple(round(v, 3) for v in r.rotation_euler) for r in [body_root] + ([horse_root] if horse_root else [])])
    for o in body_root.children_recursive:
        if o.type == "MESH" and "Head" in o.name:
            oe = o.evaluated_get(dg)
            me = oe.to_mesh()
            eye_idx = [i for i, s in enumerate(o.material_slots) if s.material and "Eye" in s.material.name]
            pts = [oe.matrix_world @ me.vertices[v].co for p in me.polygons if p.material_index in eye_idx for v in p.vertices]
            allp = [oe.matrix_world @ v.co for v in me.vertices]
            c = sum(allp, Vector()) / len(allp)
            e = sum(pts, Vector()) / max(1, len(pts))
            print("FACING", o.name, [round(v, 3) for v in (e - c)])
    if harm:
        for b in ("Head", "Tail1"):
            print("HORSE", b, [round(v, 3) for v in (harm.matrix_world @ harm.pose.bones[b].head)])
    for b in ("LowerArm.L", "Middle1.R", "Middle1.L", "Chest"):
        pb = arm.pose.bones[b]
        print("bone", b, [round(v, 3) for v in (arm.matrix_world @ pb.matrix).to_translation()])


def main():
    if "--debug" in argv:
        return debug()
    reset()
    spec, body_root, arm, horse_root, harm, weapons = build()
    cav = bool(spec.get("horse"))
    sc = setup_render(cav)
    seat = Vector((0, 0.12, 1.0))
    os.makedirs(OUT, exist_ok=True)

    # game direction index d: 0=E,1=SE,2=S,3=SW,4=W,5=NW,6=N,7=NE (screen, y-down)
    def face(d):
        a = math.radians(d * 45)
        want = math.atan2(-math.sin(a), math.cos(a))
        rot = want - math.atan2(-1, 0)
        r = horse_root if horse_root else body_root
        r.rotation_mode = "XYZ"
        r.rotation_euler = (0, 0, rot)

    animset = ANIMSETS[UNITS[UNIT]["anims"]]
    dirs = [0, 1, 2, 3, 6] if TEST else range(8)
    manifest = {}
    for name, (src, n, loop) in animset.items():
        parts = dict(p.split(":") for p in src.split("|")) if ":" in src else {"R": src}
        h_act, r_act = parts.get("H"), parts.get("R")
        drive = None
        if h_act:
            drive = set_action(harm, h_act)
        if r_act in CUSTOM:
            apply_custom(arm, r_act, 0)
            ract = arm.animation_data.action
        else:
            ract = set_action(arm, r_act)
        if drive is None:
            drive = ract
        frames = sample_frames(drive, n, loop)
        # rider action time-mapped onto the driving action
        if TEST:
            frames = frames[:: max(1, len(frames) // 3)][:3]
        manifest[name] = dict(frames=len(frames), loop=loop)
        for d in dirs:
            face(d)
            for i, f in enumerate(frames):
                sc.frame_set(int(f), subframe=f - int(f))
                if cav:
                    apply_riding(arm)
                    bpy.context.view_layer.update()
                sc.render.filepath = os.path.join(OUT, f"{name}_{d}_{i}.png")
                bpy.ops.render.render(write_still=True)
    with open(os.path.join(OUT, "manifest.json"), "w") as fh:
        json.dump(dict(unit=UNIT, cav=cav, px_per_m=PX_PER_M, ss=SS, pitch=PITCH, anims=manifest), fh)
    print("DONE", UNIT)


main()
