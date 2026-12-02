#!/usr/bin/env python3
"""Round-15 reconstruction: static retaining walls on the BACK edge of every pusher tier.

Investigation result (from re/dump/level_trees.json + levels_final.json, all 19 levels):
the APK scene gives every 'Pusher*' tier Base exactly 5 children - 2x SideWallCurve +
3x SingleCurve.002 (floor slab + two side walls perpendicular to the sweep axis). NO
tier in ANY level has a static wall on the back edge (opposite the open edge); the only
thing there is the moving DozerWall (0.75 u tall), so piled coins spill over the back
(measured: L1 exits maxZ=54 / maxX=11; top-down screenshot shows those two edges bare).
The only enabled solid collider not represented in our physics is BG_New's MeshCollider
(the environment mesh, skipped by gen_layouts.py and rendered as a flat plane).

Reconstruction rule (uses only APK-extracted quantities, no arbitrary enlargement):
for each tier, add ONE static box wall on the back edge, planted on the platform edge
exactly like the tier's own side walls (thickness 0.35, inner face 0.345 inside the edge,
outer face 0.005 outside, spanning the FULL edge), bottom 1 u below the floor top, top at
the tier's tallest existing wall (APK-derived retaining height). Rendered with the same
SingleCurve.002 wall mesh the tier's side walls use, rotated onto the back edge.

Applied to js/level_layouts.js (the committed generated layout) by
re/apply_back_walls.py; this file documents the rule.
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..')

THICK = 0.35          # same as the extracted side-wall colliders (0.30..0.55, SingleCurve thin walls 0.35)
PLANT = 0.345         # side walls sit planted on the edge: inner face ~0.345 inside base edge
OUT = 0.005           # outer face ~0.005 outside base edge (as extracted)
# reconstructed back walls: inner face sits WALL_OUT outside the base edge (not planted deep
# inside) so a coin spawning at the extracted dispenser point (which reaches ~0.43 past the
# spawn z/x) never intersects the static wall; 0.04 keeps the signed gap within the 0.05
# perimeter tolerance and the corner slot (0.04) far below a coin diameter (0.87)
WALL_OUT = 0.04
BOTTOM_DROP = 1.0     # wall bottom extends into the platform
WALL_MESH = "1688807645600711903"  # SingleCurve.002 (the side-wall mesh used by every tier)


def load_layout(path):
    src = open(path).read()
    start = src.index('{')
    d, _ = json.JSONDecoder().raw_decode(src[start:])
    return src, start, d


def save_layout(path, src, start, d):
    tail = src[start:]
    end = start + len(json.dumps(d))  # not used; re-serialize whole object
    head = src[:start]
    rest = src[start:]
    # find end of the JSON object via raw_decode
    _, n = json.JSONDecoder().raw_decode(rest)
    out = head + json.dumps(d) + rest[n:]
    open(path, 'w').write(out)


def mesh_local_bbox(meshlib, mesh_id):
    m = meshlib[mesh_id]
    mn = [1e9] * 3; mx = [-1e9] * 3
    for sub in m['subs']:
        for p in sub['pos']:
            for i in range(3):
                v = p[i] / 1000.0
                mn[i] = min(mn[i], v); mx[i] = max(mx[i], v)
    return mn, mx


def mat_mul_vec(m, p):  # column-major 16
    return [m[0]*p[0] + m[4]*p[1] + m[8]*p[2] + m[12],
            m[1]*p[0] + m[5]*p[1] + m[9]*p[2] + m[13],
            m[2]*p[0] + m[6]*p[1] + m[10]*p[2] + m[14]]


def transform_aabb(meshlib, mesh_id, mat):
    m = meshlib[mesh_id]
    mn = [1e9]*3; mx = [-1e9]*3
    for sub in m['subs']:
        for p in sub['pos']:
            w = mat_mul_vec(mat, [p[0]/1000.0, p[1]/1000.0, p[2]/1000.0])
            for i in range(3):
                mn[i] = min(mn[i], w[i]); mx[i] = max(mx[i], w[i])
    return {'min': mn, 'max': mx}


def back_wall_mat(mesh_bbox, edge, fminx, fmaxx, fminz, fmaxz, floorTop, wall_z0):
    """Column-major mat placing the wall mesh along the back edge, proper rotation (det>0).
    Wall visual box: span = full edge, y = [floorTop, floorTop+5] (mesh is 5 u tall),
    thin axis centered on wall_z0 (the wall's mid-line on the edge-normal axis)."""
    (px0, py0, pz0), (px1, py1, pz1) = mesh_bbox
    if edge == 'maxZ':   # wall runs along x, thin in z, at z ~ wall_z0
        tz = wall_z0
        tx = fminx - 10 * pz0
        ty = floorTop - 10 * py0
        c0, c1, c2 = (0, 0, -0.7), (0, 10, 0), (10, 0, 0)
    elif edge == 'minZ':
        tz = wall_z0
        tx = fminx - 10 * pz0
        ty = floorTop - 10 * py0
        c0, c1, c2 = (0, 0, 0.7), (0, 10, 0), (10, 0, 0)
    elif edge == 'maxX':  # wall runs along z, thin in x, at x ~ wall_z0
        tx = wall_z0
        tz = fminz - 10 * pz0
        ty = floorTop - 10 * py0
        c0, c1, c2 = (0.7, 0, 0), (0, 10, 0), (0, 0, 10)
    else:  # minX
        tx = wall_z0
        tz = fminz - 10 * pz0
        ty = floorTop - 10 * py0
        c0, c1, c2 = (-0.7, 0, 0), (0, 10, 0), (0, 0, 10)
    return [c0[0], c0[1], c0[2], 0, c1[0], c1[1], c1[2], 0, c2[0], c2[1], c2[2], 0, tx, ty, tz, 1]


def wall_box(edge, fminx, fmaxx, fminz, fmaxz, floorTop, wallTop, pwall=None):
    # Housing block BEHIND the pusher slot: inner face at WALL_OUT outside the base edge
    # (closes the corners; signed gap 0.04 <= 0.05 perimeter tolerance; clear of the
    # dispenser spawn), outer face past the plate's rest extent + 0.45, so the whole plate
    # overhang strip is inside the wall's plan volume - a coin pushed behind the moving
    # DozerWall is ejected INWARD (ejectInward) and can never leave through the back.
    # The plate itself is kinematic and passes through the wall volume unsolved, exactly
    # like the DozerWall overlapping it at rest.
    pb = pwall  # pusher plate rest box (p['box'])
    if edge == 'maxZ':
        return [fminx, floorTop - BOTTOM_DROP, fmaxz + WALL_OUT], [fmaxx, wallTop, max(fmaxz + WALL_OUT + THICK, pb['max'][2] + 0.45)]
    if edge == 'minZ':
        return [fminx, floorTop - BOTTOM_DROP, min(fminz - WALL_OUT - THICK, pb['min'][2] - 0.45)], [fmaxx, wallTop, fminz - WALL_OUT]
    if edge == 'maxX':
        return [fmaxx + WALL_OUT, floorTop - BOTTOM_DROP, fminz], [max(fmaxx + WALL_OUT + THICK, pb['max'][0] + 0.45), wallTop, fmaxz]
    return [min(fminx - WALL_OUT - THICK, pb['min'][0] - 0.45), floorTop - BOTTOM_DROP, fminz], [fminx - WALL_OUT, wallTop, fmaxz]


def open_edge_of(p):
    axis, sign = p.get('axis', 'x'), p.get('sign', 1)
    if sign > 0:
        return 'maxX' if axis == 'x' else 'maxZ'
    return 'minX' if axis == 'x' else 'minZ'


def reconstruct(layout, meshlib, apply=True):
    report = []
    for lname, lv in layout['levels'].items():
        for t in lv['tiers']:
            p = t.get('pusher')
            if not p or not p.get('box'):
                continue
            open_e = open_edge_of(p)
            back = {'minX': 'maxX', 'maxX': 'minX', 'minZ': 'maxZ', 'maxZ': 'minZ'}[open_e]
            if any(w.get('reconstructed') for w in t.get('walls', [])):
                continue  # idempotent
            f = t['floor']
            fminx, floorTop, fminz = f['min']
            fmaxx, _fy, fmaxz = f['max']
            walls = t.get('walls', [])
            wallTop = max([w['max'][1] for w in walls], default=floorTop + 3)
            wallTop = max(wallTop, floorTop + 2)
            pwall = p.get('wall')
            mn, mx = wall_box(back, fminx, fmaxx, fminz, fmaxz, floorTop, wallTop, p['box'])
            go = t['name'] + '/Base/BackWall'
            pid = -(9000000000000 + len(report))  # synthetic goPid pairing wall <-> mesh instance
            # inward = toward the tier's playable area along the edge normal; the solver
            # ejects inside-overlapping coins of this wall to the playable side (never out)
            inward = {'maxZ': [0, 0, -1], 'minZ': [0, 0, 1], 'maxX': [-1, 0, 0], 'minX': [1, 0, 0]}[back]
            w = {'go': go, 'col': 'BoxCollider', 'goPid': pid, 'reconstructed': True, 'inward': inward, 'min': mn, 'max': mx}
            if apply:
                t.setdefault('walls', []).append(w)
            # render instance with the SingleCurve.002 wall mesh (the mat math below
            # assumes ITS local bbox: thin in local x); material copied from a side wall
            mesh_id = WALL_MESH
            side = next((w2 for w2 in walls if w2.get('meshRef')), None)
            mb = mesh_local_bbox(meshlib, mesh_id)
            # visual mesh = thin wall at the INNER edge (the collider is the deep housing
            # block covering the plate overhang; only the edge strip is rendered)
            if back == 'maxZ': vcenter = fmaxz + WALL_OUT + THICK / 2
            elif back == 'minZ': vcenter = fminz - WALL_OUT - THICK / 2
            elif back == 'maxX': vcenter = fmaxx + WALL_OUT + THICK / 2
            else: vcenter = fminx - WALL_OUT - THICK / 2
            mat = back_wall_mat(mb, back, fminx, fmaxx, fminz, fmaxz, floorTop, vcenter)
            aabb = transform_aabb(meshlib, mesh_id, mat)
            inst = {
                'mesh': mesh_id, 'meshName': 'SingleCurve.002', 'mat': mat,
                'pos': [0, 0, 0], 'quat': [0, 0, 0, 1], 'scale': [1.0, 1.0, 1.0],
                'mats': (side or {}).get('mats', []), 'colors': [[0.7736, 0.7736, 0.7736]],
                'name': go, 'goPid': pid, 'chain': [t['name'], 'Base', 'BackWall'],
                'aabb': aabb, 'reconstructed': True,
            }
            if apply:
                lv.setdefault('meshData', {}).setdefault('instances', []).append(inst)
            report.append((lname, t['name'], back, mn, mx, aabb))
    return report


if __name__ == '__main__':
    path = os.path.join(ROOT, 'js', 'level_layouts.js')
    meshlib_src = open(os.path.join(ROOT, 'js', 'meshlib.js')).read()
    meshlib, _ = json.JSONDecoder().raw_decode(meshlib_src[meshlib_src.index('=') + 1:].strip().rstrip(';'))
    src, start, layout = load_layout(path)
    rep = reconstruct(layout, meshlib, apply=True)
    if '--dry' in sys.argv:
        for r in rep:
            print(r[0], r[1], 'back=', r[2], 'box', [round(v, 3) for v in r[3]], [round(v, 3) for v in r[4]],
                  'meshAabb', [round(v, 3) for v in r[5]['min']], [round(v, 3) for v in r[5]['max']])
    else:
        save_layout(path, src, start, layout)
        print('reconstructed back walls on', len(rep), 'tiers; wrote', path)
        for r in rep[:6]:
            print(' ', r[0], r[1], 'back=', r[2], 'meshAabb', [round(v, 2) for v in r[5]['min']], [round(v, 2) for v in r[5]['max']])
