#!/usr/bin/env python3
"""Round 16: extract the REAL environmental housing (BG_New / Background.001) from the
XAPK and wire it into js/meshlib.js + js/level_layouts.js.

Evidence (from the APK, v1.0.11, versionCode 11, re-downloaded from APKPure):
  * Every level scene has exactly one top-level node "BG_New" (active, layer 0) with
    Transform + MeshFilter(mesh -5056976109917655465 "Background.001") + MeshRenderer
    (enabled, material -8898731780019982105 "Background_Mat") + MeshCollider
    (m_Enabled=true, m_IsTrigger=false, m_Convex=FALSE, same mesh).
  * Background.001 is a 2-quad L-shell (8 verts, 4 tris): a back plane (local z ~ -0.55)
    and a side plane (local x ~ -1.5), spanning y 0.087..19.409 - the big backdrop that
    encloses/conceals the rear of the moving pusher plates.
  * Coin prefabs (Bronze/Silver/Gold/GemCoin) carry m_Convex=TRUE MeshColliders, so in
    Unity coins DO collide with BG_New's non-convex MeshCollider; the kinematic Dozer
    (box + kinematic Rigidbody) vs the static mesh produces no response, i.e. the plate
    passes through the housing plane freely - exactly the original's functional
    relationship, which our engine reproduces (DiscNarrowphase only solves coin pairs).

This script:
  1. extracts Background.001 geometry and appends it (x-mirrored + winding-flipped,
     quantized like every other meshlib entry) to js/meshlib.js;
  2. restores js/level_layouts.js to the pre-round-15 state (3d3d9b0, no invented walls)
     and, per level, appends a real mesh instance for BG_New (exact conjugated world
     matrix) to meshData.instances, plus level.bg.meshRef/aabb/goPid for the engine.

Run from re/:  python3 export_bg_housing.py
"""
import json, math, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
APK_FULL = '/workspace/re/apk_full'
META = f'{APK_FULL}/assets/bin/Data/Managed/Metadata/global-metadata.dat'
BUNDLE = f'{APK_FULL}/assets/aa/Android/defaultlocalgroup_assets_all_6e3d21aa82e0517f4a989c3366e60035.bundle'
MONO = f'{APK_FULL}/assets/aa/Android/8713be536fd0486a5bd5802129e5a43d_monoscripts_5cd2d5200e2a5c34818482f4e4949011.bundle'
BG_MESH_PID = -5056976109917655465
BG_MAT_PID = -8898731780019982105
BG_MAT_COLOR = [0.32, 0.0, 0.5566]

# ---------- TRS helpers (same math as re/unityload.py) ----------
def trs_mat(p, q, s):
    x, y, z, w = q
    R = [[1-2*(y*y+z*z), 2*(x*y-z*w),   2*(x*z+y*w)],
         [2*(x*y+z*w),   1-2*(x*x+z*z), 2*(y*z-x*w)],
         [2*(x*z-y*w),   2*(y*z+x*w),   1-2*(x*x+y*y)]]
    M = [[R[i][j] * s[j] for j in range(3)] + [p[i]] for i in range(3)]
    M.append([0.0, 0.0, 0.0, 1.0])
    return M

def mat_mul(a, b):
    return [[sum(a[i][k]*b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]

def negx(p): return [-p[0], p[1], p[2]]
def mirror_quat(q): return [q[0], -q[1], -q[2], q[3]]

def extract_mesh():
    import UnityPy
    from UnityPy.helpers.MeshHelper import MeshHandler
    env = UnityPy.load(BUNDLE, META, MONO)
    for o in env.objects:
        if o.type.name == 'Mesh' and o.path_id == BG_MESH_PID:
            h = MeshHandler(o.read()); h.process()
            tris = h.get_triangles()
            pos = h.m_Vertices
            nrm = h.m_Normals or []
            uv = h.m_UV0 or []
            q = lambda v: [int(round(v[0]*1000)), int(round(v[1]*1000)), int(round(v[2]*1000))]
            quv = lambda v: [int(round(v[0]*10000)), int(round(v[1]*10000))]
            subs = []
            for t in tris:
                # mirror x + flip winding (gen_js2.mirror_mesh convention), quantize
                sub = {
                    'pos': [q(negx(p)) for p in pos],
                    'idx': [int(x) for tri in t for x in (tri[0], tri[2], tri[1])],
                }
                if nrm: sub['nrm'] = [q(negx(n)) for n in nrm]
                if uv: sub['uv'] = [quv(u) for u in uv]
                subs.append(sub)
            return {'name': 'Background.001', 'subs': subs}, pos
    raise SystemExit('Background.001 mesh not found in APK')

def append_meshlib(entry):
    path = os.path.join(REPO, 'js', 'meshlib.js')
    src = open(path).read()
    key = f'"{BG_MESH_PID}":'
    if key in src:
        print('meshlib already has Background.001; leaving it')
        return
    i = src.index('const MESH_LIB = {') + len('const MESH_LIB = {')
    src = src[:i] + key + json.dumps(entry, separators=(',', ':')) + ',' + src[i:]
    open(path, 'w').write(src)
    print('appended Background.001 to js/meshlib.js')

def bg_world_mat(trees, lv):
    """world (row-major, Unity units) of BG_New in level lv, via hierarchy composition."""
    # index nodes by tf id
    index = {}
    root = trees[lv]
    def walk(n, parent):
        index[id(n)] = (n, parent)
        for c in n.get('children', []):
            walk(c, n)
    walk(root, None)
    node = None
    def find(n):
        nonlocal node
        if n.get('name') == 'BG_New': node = n
        for c in n.get('children', []): find(c)
    find(root)
    if node is None: raise SystemExit(f'{lv}: no BG_New')
    # compose up to root
    chain = []
    n = node
    while n is not None:
        chain.append(n)
        n = index[id(n)][1]
    M = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]
    for n in reversed(chain):
        loc = n['local']
        p = loc['pos']; q = loc['quat']; s = loc['scale']
        M = mat_mul(M, trs_mat(p, q, s))
    return M, node

def instance_mat(M):
    """Unity world row-major -> emitted instance mat (column-major, x10, x-mirror
    conjugation S*M*S) exactly as re/gen_js2.py mirror_inst does."""
    cm = [M[r][c] for c in range(4) for r in range(4)]
    for r in range(3):
        for c in range(4):
            cm[c*4 + r] *= 10
    for i in (1, 2, 3, 4, 8, 12):
        cm[i] = -cm[i]
    return [round(v, 5) for v in cm]

def xform_cm(cm, v):
    return [cm[0]*v[0]+cm[4]*v[1]+cm[8]*v[2]+cm[12],
            cm[1]*v[0]+cm[5]*v[1]+cm[9]*v[2]+cm[13],
            cm[2]*v[0]+cm[6]*v[1]+cm[10]*v[2]+cm[14]]

def main():
    entry, raw_pos = extract_mesh()
    append_meshlib(entry)

    # current layouts (round 18 regenerates them via gen_layouts/gen_js2; the invented
    # round-15 back walls were already removed in round 16). Patch the CURRENT file so
    # the round-18 exporter changes are preserved.
    clean = open(os.path.join(REPO, 'js', 'level_layouts.js')).read()
    m = re.search(r'const LEVEL_LAYOUTS = (\{.*\});\nif', clean, re.S)
    data = json.loads(m.group(1))
    trees = json.load(open(os.path.join(HERE, 'dump', 'level_trees.json')))

    # mirrored, quantized verts (as stored in meshlib) for aabb computation
    mverts = [[p[0]/1000.0, p[1]/1000.0, p[2]/1000.0] for sub in entry['subs'] for p in sub['pos']]

    for lv in sorted(data['levels'], key=lambda s: int(s.split()[1])):
        M, node = bg_world_mat(trees, lv)
        cm = instance_mat(M)
        pts = [xform_cm(cm, v) for v in mverts]
        aabb = {'min': [round(min(p[0] for p in pts), 3), round(min(p[1] for p in pts), 3), round(min(p[2] for p in pts), 3)],
                'max': [round(max(p[0] for p in pts), 3), round(max(p[1] for p in pts), 3), round(max(p[2] for p in pts), 3)]}
        loc = node['local']
        inst = {
            'mesh': str(BG_MESH_PID), 'meshName': 'Background.001', 'mat': cm,
            'pos': [round(v*10, 3) for v in negx(loc['pos'])],
            'quat': [round(v, 5) for v in mirror_quat(loc['quat'])],
            'scale': [round(v*10, 3) for v in loc['scale']],
            'mats': [str(BG_MAT_PID)], 'colors': [BG_MAT_COLOR],
            'name': 'BG_New', 'goPid': node['go'],
            'chain': [lv, 'BG_New'], 'aabb': aabb, 'origin': None,
            'skipRaster': True,  # software rasterizer paints its own gradient backdrop
        }
        lvl = data['levels'][lv]
        lvl.setdefault('meshData', {}).setdefault('instances', []).append(inst)
        bg = lvl.get('bg') or {}
        bg['meshRef'] = {'mesh': str(BG_MESH_PID), 'mat': cm}
        bg['aabb'] = aabb
        bg['goPid'] = node['go']
        lvl['bg'] = bg
        print(f'{lv}: BG_New go={node["go"]} aabb={aabb}')

    header = ('// GENERATED by re/gen_js2.py from re/dump/levels_final.json + level_visual.json + level_meshes.json\n'
              '// (Unity level prefab hierarchies, parent-resolved WORLD transforms, mirrored x for\n'
              '//  right-handed three.js; real mesh instances in meshData). Round 16 (re/export_bg_housing.py):\n'
              '//  adds the real BG_New / Background.001 environmental housing instance per level.\n')
    out = header + 'const LEVEL_LAYOUTS = ' + json.dumps(data, separators=(',', ':')) + ';\n'
    out += "if (typeof module !== 'undefined' && module.exports) module.exports = { LEVEL_LAYOUTS };\n"
    open(os.path.join(REPO, 'js', 'level_layouts.js'), 'w').write(out)
    print('wrote js/level_layouts.js with real BG housing per level')

if __name__ == '__main__':
    main()
