#!/usr/bin/env python3
# Dump the FULL GameObject hierarchy of selected levels (all components, world transforms,
# collider states, MonoBehaviour classes+fields, Animator/controllers) for dispenser /
# ground / portal / collector investigation. Run from /workspace/re :
#   python3 /workspace/github__mia-ks__mistral-coindropper/re/dump_level_full.py 7 10 14
import sys, json, math, re
sys.path.insert(0, '/workspace/github__mia-ks__mistral-coindropper/re')
import unityload as U

L = U.load()
W = U.World(L)
S = 10.0

# index all objects by (tag, path_id) for component reads
def obj_read(tag, pid):
    env = L['env'] if tag == 'aa' else L['env2']
    for o in env.objects:
        if o.path_id == pid and o.type.name != 'GameObject':
            try:
                return o.type.name, o.read_typetree()
            except Exception:
                return o.type.name, {}
    return None, {}

def comps_of(go):
    out = []
    for (tag, pid) in L['go_comps'].get(go, []):
        tname, tt = obj_read(tag, pid)
        out.append({'tag': tag, 'pid': pid, 'type': tname, 'tt': tt})
    return out

def clean(v, depth=0):
    if depth > 6: return '...'
    if isinstance(v, dict):
        if 'm_PathID' in v and len(v) <= 3 and 'm_FileID' in v:
            return f"ptr({v.get('m_FileID')},{v.get('m_PathID')})"
        return {k: clean(x, depth + 1) for k, x in v.items() if not k.startswith('m_Editor')}
    if isinstance(v, list):
        return [clean(x, depth + 1) for x in v[:12]]
    return v

def r3(v): return [round(x * S, 4) for x in v]

def dump_tree(tid, depth, maxdepth, out):
    if depth > maxdepth: return
    go = L['tf'][tid]['go']
    nm = L['names'].get(go, '?')
    active = L['go_active'].get(go, 1)
    pos, yaw, scale, M = W.world2(tid)
    line = {'depth': depth, 'go': nm, 'goPid': go[1], 'active': bool(active),
            'worldPos': r3(pos), 'yaw': round(yaw, 2), 'worldScale': [round(v, 4) for v in scale],
            'localPos': [round(v, 4) for v in L['tf'][tid]['pos']], 'comps': []}
    for c in comps_of(go):
        t = c['type']; tt = c['tt']
        if t in ('MeshFilter',):
            mp = tt.get('m_Mesh', {})
            line['comps'].append({'type': t, 'mesh': L['meshname'].get((c['tag'], mp.get('m_PathID', 0)), f"pid{mp.get('m_PathID')}")})
        elif t == 'MeshRenderer':
            line['comps'].append({'type': t, 'enabled': tt.get('m_Enabled', 1)})
        elif t in ('BoxCollider', 'MeshCollider', 'CapsuleCollider', 'SphereCollider'):
            f = tt
            line['comps'].append({'type': t, 'enabled': f.get('m_Enabled', 1), 'trigger': f.get('m_IsTrigger', 0),
                                  'convex': f.get('m_Convex'), 'layer': f.get('m_Layer', 0),
                                  'center': f.get('m_Center'), 'size': f.get('m_Size'),
                                  'mesh': L['meshname'].get((c['tag'], (f.get('m_Mesh') or {}).get('m_PathID', 0)), None)})
        elif t == 'Rigidbody':
            line['comps'].append({'type': t, 'kinematic': tt.get('m_IsKinematic', 0), 'mass': tt.get('m_Mass'),
                                  'layer': tt.get('m_Layer', 0), 'collisionDetection': tt.get('m_CollisionDetection')})
        elif t == 'MonoBehaviour':
            cls = L['scripts'].get((c['tag'], (tt.get('m_Script') or {}).get('m_PathID', 0)), '?')
            f = U.clean({k: v for k, v in tt.items() if k not in ('m_GameObject', 'm_Enabled', 'm_Script', 'm_Name', 'm_EditorClassIdentifier')})
            line['comps'].append({'type': 'MB', 'class': cls, 'enabled': tt.get('m_Enabled', 1), 'fields': f})
        elif t == 'Animator':
            ctrl = tt.get('m_Controller', {})
            line['comps'].append({'type': t, 'enabled': tt.get('m_Enabled', 1), 'controller': f"ptr({ctrl.get('m_FileID')},{ctrl.get('m_PathID')})", 'cullingMode': tt.get('m_CullingMode')})
        elif t == 'Animation':
            line['comps'].append({'type': t, 'enabled': tt.get('m_Enabled', 1), 'clip': f"ptr({(tt.get('m_Clip') or {}).get('m_FileID')},{(tt.get('m_Clip') or {}).get('m_PathID')})"})
        else:
            line['comps'].append({'type': t})
    out.append(line)
    for ch in W.children(tid):
        dump_tree(ch, depth + 1, maxdepth, out)

want = sys.argv[1:] or ['1', '7', '10', '12', '14']
roots = sorted([k for k, d in L['tf'].items() if k[0] == 'aa' and d['father'] == ('aa', 0) and re.match(r'^Level \d+$', L['names'].get(d['go'], ''))],
               key=lambda k: int(L['names'][L['tf'][k]['go']].split()[1]))
result = {}
for root in roots:
    nm = L['names'][L['tf'][root]['go']]
    n = int(nm.split()[1])
    if str(n) not in want: continue
    out = []
    dump_tree(root, 0, 12, out)
    result[nm] = out
    print(f'== {nm}: {len(out)} nodes')

json.dump(result, open('/workspace/re/dump_levels_full.json', 'w'), indent=1, default=str)
print('wrote /workspace/re/dump_levels_full.json')
