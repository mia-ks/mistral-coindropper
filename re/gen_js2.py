import json

d = json.load(open('dump/levels_final.json'))
vis = json.load(open('dump/level_visual.json'))
import os
meshes = json.load(open('dump/level_meshes.json')) if os.path.exists('dump/level_meshes.json') else {}

S = d['scale']

def negx(p):  # mirror x (Unity left-handed -> three right-handed), returns new list
    return [-p[0], p[1], p[2]]

def mirror_inst(inst):
    # export_meshes stored pos = negx(p_u) and quat = mirror_quat(q_u) (conjugation by
    # diag(-1,1,1)). With the mesh vertices themselves mirrored below (negx + winding
    # flip), the mirrored-world instance transform is exactly the conjugated one, so the
    # stored values are already correct: M*T_u = (M*T_u*M^-1) * M.
    # The column-major matrix is mirrored by negating row 0 of the row-major form,
    # i.e. column-major elements 0, 4, 8, 12.
    out = dict(inst)
    if inst.get('mat'):
        # with already-mirrored vertices the instance matrix must be the CONJUGATION
        # S*M*S (S = diag(-1,1,1,1)): negate entries where exactly one of row/col is 0.
        # column-major e[j*4+i] = M[i][j] -> negate indices 1,2,3 (col 0) and 4,8,12 (row 0)
        m = inst['mat']
        cm = list(m)
        for i in (1, 2, 3, 4, 8, 12):
            cm[i] = -m[i]
        out['mat'] = cm
    if inst.get('aabb'):
        out['aabb'] = negx_box(inst['aabb'])
    if inst.get('origin'):
        out['origin'] = negx(inst['origin'])
    return out

def mirror_mesh(m):
    # true global mirror of geometry: x -> -x plus reversed winding so normals stay outward
    subs = []
    for s in m['subs']:
        pos = [[-p[0], p[1], p[2]] for p in s['pos']]
        idx = []
        for t in range(0, len(s['idx']), 3):
            idx.extend([s['idx'][t], s['idx'][t + 2], s['idx'][t + 1]])
        sub = {'pos': pos, 'idx': idx}
        if s.get('nrm'):
            sub['nrm'] = [[-n[0], n[1], n[2]] for n in s['nrm']]
        if s.get('uv'):
            sub['uv'] = [list(u) for u in s['uv']]
        if s.get('col'):
            sub['col'] = [list(c) for c in s['col']]
        subs.append(sub)
    return {'name': m['name'], 'subs': subs}

def negx_box(b):  # {min:[x,y,z], max:[x,y,z]} -> mirrored with min/max swapped in x
    if not b: return None
    return {'min': [-b['max'][0], b['min'][1], b['min'][2]], 'max': [-b['min'][0], b['max'][1], b['max'][2]]}

out = {'scale': S, 'coins': d['coins'], 'levels': {}}
for nm, s in d['levels'].items():
    lvl = {
        'goal': s.get('goal'),
        'camera': s.get('camera'),
        'spawn': s.get('spawn'),
        'collector': s.get('collector'),
        'tiers': [],
        'machines': s.get('machines', []),
    }
    v = vis.get(nm, {})
    m = meshes.get(nm, {})
    # Round 20: Stage 7 'SupportCubes>DoubleCurveCube.028' (goPid -9169500211614837364)
    # is a raised guardrail beside the blue pusher that the original Stage 7 reference
    # (store-4) does not show in that position (verified by hide-diff + screen-space
    # bbox projection against the reference). Drop its wall collider AND its mesh
    # instance on Level 7 only - targeted by goPid, no global rule change.
    DROP_GOPIDS = {7: {-9169500211614837364}}
    drop_pids = set(DROP_GOPIDS.get(s.get('level'), set()))
    # round 26: walls dropped by the delivery-edge rule (gen_layouts droppedWallGoPids)
    # lose their mesh instance too (no visual wall without a collider)
    drop_pids |= set(s.get('droppedWallGoPids') or [])
    if drop_pids:
        s = {**s,
             'walls': [w for w in s.get('walls', []) if w.get('goPid') not in drop_pids],
             'tiers': [{**t, 'walls': [w for w in t.get('walls', []) if w.get('goPid') not in drop_pids]}
                       for t in s.get('tiers', [])]}
        m = {**m,
             'instances': [i for i in m.get('instances', []) if i.get('goPid') not in drop_pids],
             'dozers': [i for i in m.get('dozers', []) if i.get('goPid') not in drop_pids]}
    # attach real mesh references (mirrored instance matrix + mesh-lib path id) to
    # MeshCollider walls / floor sources, so the physics engine can build true trimesh
    # colliders from the original meshes (captures curved slides/chutes that AABBs can't)
    # round 18: prefab-inactive instances are dropped unless their GO carries a kept
    # structural wall collider (runtime-activated retaining walls) - compute the kept
    # set once and use it for both meshRef attachment and meshData emission
    runtime_wall_pids = set()
    for t in s.get('tiers', []):
        for w in t.get('walls', []):
            if w.get('runtimeWall'): runtime_wall_pids.add(w.get('goPid'))
    for w in s.get('walls', []):
        if w.get('runtimeWall'): runtime_wall_pids.add(w.get('goPid'))
    kept_insts = [i for i in m.get('instances', [])
                  if i.get('active', True) or i.get('goPid') in runtime_wall_pids]
    inst_by_gopid, inst_by_name = {}, {}
    for inst in kept_insts + m.get('dozers', []):
        if inst.get('mesh') and inst.get('mat'):
            if inst.get('goPid') is not None:
                inst_by_gopid.setdefault(str(inst['goPid']), inst)
            if inst.get('name'):
                inst_by_name.setdefault(inst['name'], inst)
    def mesh_ref(w):
        if w.get('col') != 'MeshCollider':
            return None
        inst = inst_by_gopid.get(str(w.get('goPid'))) or inst_by_name.get(w.get('go'))
        if not inst:
            return None
        return {'mesh': inst['mesh'], 'mat': mirror_inst(inst)['mat']}
    # mesh camera (handedness-converted pos+quat)
    if m.get('camera'):
        lvl['cameraGL'] = m['camera']
    for t in s.get('tiers', []):
        tv = v.get('tiers', {}).get(t['name'], {}).get('visual') or t.get('visual')
        pusher = None
        if t.get('pusher'):
            p = t['pusher']
            # axis/sign come from the controller node's world local +Z (gen_layouts.py,
            # PusherInteraction.direction == 2 resolved through the full world matrix),
            # in UNITY coords; an x-mirror flips the x component of the sweep direction
            axis_u = p.get('axis') or 'x'
            sign_u = p.get('sign') if p.get('sign') is not None else 1
            pusher = {
                **p,
                'pos': negx(p['pos']),
                'box': negx_box(p['box']),
                'wall': negx_box(p['wall']) if p.get('wall') else None,
                'origin': negx(p['origin']) if p.get('origin') else None,
                'fwd': negx(p['fwd']) if p.get('fwd') else None,
                'axis': axis_u,
                'sign': sign_u if axis_u == 'z' else -sign_u,
            }
        lvl['tiers'].append({
            'name': t['name'],
            'pos': negx(t['pos']),
            'yaw': -t['yaw'],
            'floor': {**negx_box(t['floor']), 'sources': [{**src, 'meshRef': mesh_ref(src)} for src in t['floor'].get('sources', [])]},
            'walls': [{**w, **negx_box({'min': w['min'], 'max': w['max']}), 'meshRef': mesh_ref(w)} for w in t.get('walls', [])],
            'visual': negx_box(tv),
            'pusher': pusher,
        })
    if s.get('walls'):
        lvl['walls'] = [{**w, **negx_box({'min': w['min'], 'max': w['max']}), 'meshRef': mesh_ref(w)} for w in s['walls']]
    if s.get('spinners'):
        # spinning kinematic platforms (kinematic RB + RotateObject + solid collider).
        # Mirrored to the game world: origin/colCenter negated in x, quat conjugated by the
        # x-reflection, and the local spin axis/rate conjugated too (S*Rot(u,t)*S = Rot(Su,-t)),
        # so the engine/renderer just spin about 'axisSpin' at 'degPerSec' in game space.
        def mirror_quat(q): return [q[0], -q[1], -q[2], q[3]]
        lvl['spinners'] = [{
            'go': sp['go'], 'goPid': sp.get('goPid'), 'active': sp.get('active', True),
            'origin': negx(sp['origin']),
            'quat': mirror_quat(sp['quat']),
            'goScale': sp.get('goScale', [1, 1, 1]),
            'axisSpin': negx(sp['axisLocal']),
            'degPerSec': -sp['degPerSec'],
            'colCenter': negx(sp['colCenter']),
            'colSize': sp['colSize'],
            'box': negx_box(sp['box']) if sp.get('box') else None,
        } for sp in s['spinners']]
    if v.get('bg'):
        bg = dict(v['bg'])
        bg['pos'] = negx(bg['pos'])
        lvl['bg'] = bg
    vms = v.get('machines', [])
    for mm in lvl['machines']:
        mm['pos'] = negx(mm['pos'])
        mm['yaw'] = -mm.get('yaw', 0)  # x-mirror maps yaw -> -yaw for local +z directions
        if mm.get('box'): mm['box'] = negx_box(mm['box'])
        if mm.get('visual'): mm['visual'] = negx_box(mm['visual'])
        if mm.get('path'): mm['path'] = [negx(p) for p in mm['path']]  # round 26: mover path points mirrored
        if mm.get('attrPoint'): mm['attrPoint'] = negx(mm['attrPoint'])  # round 26: magnet attraction point mirrored
        if mm.get('head') and mm['head'].get('off'): mm['head']['off'] = negx(mm['head']['off'])  # round 26: mover head offset mirrored (half extents unchanged)
        if mm.get('exit'):
            mm['exit']['pos'] = negx(mm['exit']['pos'])
            mm['exit']['yaw'] = -mm['exit'].get('yaw', 0)
        if mm.get('params') and mm['params'].get('pulseOrigin'):
            mm['params']['pulseOrigin'] = negx(mm['params']['pulseOrigin'])
        for vm in vms:
            if vm['go'] == mm['go']:
                mm['visual'] = negx_box(vm.get('visual')) or mm.get('visual')
    if s.get('spawn'):
        lvl['spawn'] = dict(s['spawn'])
        lvl['spawn']['pos'] = negx(s['spawn']['pos'])
        if s['spawn'].get('point'): lvl['spawn']['point'] = negx(s['spawn']['point'])
    if s.get('collector'):
        lvl['collector'] = dict(s['collector'])
        lvl['collector']['pos'] = negx(s['collector']['pos'])
        if s['collector'].get('box'): lvl['collector']['box'] = negx_box(s['collector']['box'])
    if m:
        insts = [mirror_inst(i) for i in kept_insts]
        # round 26, Level 18 only: the dispenser assembly's x is negated in gen_layouts
        # (see the note there) - move its visual instances rigidly in engine x to match
        # the moved spawn point, so the rendered blue launcher box sits over the conveyor.
        if nm == 'Level 18' and lvl.get('spawn', {}).get('point'):
            spx = lvl['spawn']['point'][0]
            for inst in insts:
                if 'CoinSpawnController' in (inst.get('chain') or []):
                    dx = spx - inst['mat'][12]
                    inst['mat'][12] += dx
                    if inst.get('pos'): inst['pos'][0] += dx
                    if inst.get('aabb'):
                        inst['aabb']['min'][0] += dx; inst['aabb']['max'][0] += dx
        lvl['meshData'] = {'instances': insts,
                           'dozers': [mirror_inst(d) for d in m.get('dozers', [])]}
    out['levels'][nm] = lvl

header = """// GENERATED by re/gen_js2.py from re/dump/levels_final.json + level_visual.json + level_meshes.json
// (Unity level prefab hierarchies, parent-resolved WORLD transforms, mirrored x for
//  right-handed three.js; real mesh instances in meshData). Do not edit by hand.
"""
body = 'const LEVEL_LAYOUTS = ' + json.dumps(out, separators=(',', ':')) + ';\n'
body += "if (typeof module !== 'undefined' && module.exports) module.exports = { LEVEL_LAYOUTS };\n"
open('/workspace/github__mia-ks__mistral-coindropper/js/level_layouts.js', 'w').write(header + body)
print('wrote js/level_layouts.js', len(body) // 1024, 'KB')

# global mesh library -> js/meshlib.js (skip if the APK-derived dump is absent;
# js/meshlib.js is already committed and unchanged this round)
if os.path.exists('dump/meshes_global.json'):
    lib = {k: mirror_mesh(g) for k, g in json.load(open('dump/meshes_global.json')).items()}
    mats = json.load(open('dump/materials.json'))
    ml = 'const MESH_LIB = ' + json.dumps(lib, separators=(',', ':')) + ';\n'
    ml += 'const MESH_MATS = ' + json.dumps(mats, separators=(',', ':')) + ';\n'
    ml += "if (typeof module !== 'undefined' && module.exports) module.exports = { MESH_LIB, MESH_MATS };\n"
    open('/workspace/github__mia-ks__mistral-coindropper/js/meshlib.js', 'w').write('// GENERATED by re/export_meshes.py + re/gen_js2.py (original Unity meshes/materials, quantized) - do not edit\n' + ml)
    print('wrote js/meshlib.js', len(ml) // 1024, 'KB')
else:
    print('dump/meshes_global.json absent (APK not extracted here) - keeping committed js/meshlib.js')

# fixture (mirrored positions)
fix = {'scale': S, 'levels': {}}
for nm, s in d['levels'].items():
    lvl = out['levels'][nm]
    fix['levels'][nm] = {
        'goal': s.get('goal'),
        'camera': lvl.get('cameraGL') or s.get('camera'),
        'spawn': {k: lvl['spawn'].get(k) for k in ('maxCharges', 'refillInterval', 'chargesPerRefill', 'guaranteedBronzeCoinCount')} if lvl.get('spawn') else None,
        'tierCount': len(lvl['tiers']),
        'machineTypes': sorted(mm['type'] for mm in lvl['machines']),
        'machinePositions': [[mm['type'], mm['pos']] for mm in lvl['machines']],
        'collectorPos': lvl.get('collector', {}).get('pos'),
    }
json.dump(fix, open('/workspace/github__mia-ks__mistral-coindropper/test/fixture-levels.json', 'w'), indent=1)
print('wrote test/fixture-levels.json')
