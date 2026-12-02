import json, math, re, unityload as U

L = U.load()
W = U.World(L)
S = 10.0  # world scale: level units -> game units

def r3(v): return [round(x * S, 4) for x in v]

def wpos(tid): return W.world2(tid)[0]
def wyaw(tid): return W.world2(tid)[1]
def wscale(tid): return W.world2(tid)[2]
def wmat(tid): return W.world_mat(tid)

def world_aabb(node_tf):
    mesh, aabb = W.mesh_of({'comps': [c for c in W.comps(L['tf'][node_tf]['go']) if c['kind'] == 'MESH']})
    if not aabb: return None
    m = wmat(node_tf)
    c, e = aabb['center'], aabb['extent']
    corners = []
    for dx in (-1, 1):
        for dy in (-1, 1):
            for dz in (-1, 1):
                corners.append(U.xform(m, (c[0]+dx*e[0], c[1]+dy*e[1], c[2]+dz*e[2])))
    xs = [c[0] for c in corners]; ys = [c[1] for c in corners]; zs = [c[2] for c in corners]
    return {'min': [min(xs), min(ys), min(zs)], 'max': [max(xs), max(ys), max(zs)]}

def col_world_aabb(go, col):
    tid = W.tf_of_go(go)
    m = wmat(tid)
    f = col['fields']
    if col['type'] == 'BoxCollider':
        c = f.get('m_Center', {}); sz = f.get('m_Size', {})
        c = (c.get('x',0), c.get('y',0), c.get('z',0)); sz = (sz.get('x',0), sz.get('y',0), sz.get('z',0))
        corners = []
        for dx in (-1,1):
            for dy in (-1,1):
                for dz in (-1,1):
                    corners.append(U.xform(m, (c[0]+dx*sz[0]/2, c[1]+dy*sz[1]/2, c[2]+dz*sz[2]/2)))
    elif col['type'] == 'MeshCollider':
        mp = f.get('m_Mesh', {})
        pid = mp.get('m_PathID') if isinstance(mp, dict) else None
        aabb = None
        for tag in ('aa', 'data'):
            if (tag, pid) in L['meshaabb']:
                aabb = L['meshaabb'][(tag, pid)]; break
        if not aabb: return None
        c, e = aabb['center'], aabb['extent']
        corners = []
        for dx in (-1,1):
            for dy in (-1,1):
                for dz in (-1,1):
                    corners.append(U.xform(m, (c[0]+dx*e[0], c[1]+dy*e[1], c[2]+dz*e[2])))
    else:
        return None
    xs=[p[0] for p in corners]; ys=[p[1] for p in corners]; zs=[p[2] for p in corners]
    return {'min':[min(xs),min(ys),min(zs)], 'max':[max(xs),max(ys),max(zs)],
            'trigger': bool(f.get('m_IsTrigger')), 'enabled': bool(f.get('m_Enabled',1)),
            'go': L['names'].get(go, '?'), 'col': col['type'], 'goPid': go[1],
            'active': bool(W.eff_active_or_machine_variant(go)),
            'ownActive': bool(L['go_active'].get(go, 1))}

def descendants(tid):
    out = []
    def rec(t):
        out.append(t)
        for ch in W.children(t): rec(ch)
    rec(tid)
    return out

def find_mb(nodes, cls_suffix):
    for t in nodes:
        for c in W.comps(L['tf'][t]['go']):
            if c['kind'] == 'MB' and c['class'].endswith(cls_suffix):
                return t, c
    return None, None

INTERACTIONS = ['PusherInteraction','ConveyorBeltInteraction','FanInteraction','MagnetInteraction','MovingMagnetInteraction',
                'LaserInteraction','TeslaCoilInteraction','PortalInteraction','MultiplyingGateInteraction','DollarGateInteraction',
                'SpikeInteraction','MovingPlatformInteraction','CoinCollectorInteraction']

levels = {}
roots = sorted([k for k, d in L['tf'].items() if k[0] == 'aa' and d['father'] == ('aa', 0) and re.match(r'^Level \d+$', L['names'].get(d['go'], ''))],
               key=lambda k: int(L['names'][L['tf'][k]['go']].split()[1]))

for root in roots:
    nm = L['names'][L['tf'][root]['go']]
    nodes = descendants(root)
    spec = {'level': int(nm.split()[1])}

    # goal + camera
    t, c = find_mb(nodes, '.Level')
    if c: spec['goal'] = U.clean(c['fields']).get('targetCoins')
    t, c = find_mb(nodes, 'LevelCameraBounds')
    if c:
        f = U.resolve_pptr(L, W, U.clean(c['fields']))
        spec['camera'] = {'pos': r3(f['zoomInMarker']['pos']), 'fov': f.get('fieldOfView', 20),
                          'euler': [f['rotationEuler']['x'], f['rotationEuler']['y'], f['rotationEuler']['z']],
                          'zoomOut': r3(f['zoomOutMarker']['pos'])}

    # tiers: direct children named Pusher / Pusher (n)
    tiers = []
    for ch in W.children(root):
        gonm = L['names'][L['tf'][ch]['go']]
        if not re.match(r'^Pusher( \(\d+\))?$', gonm): continue
        cp = wpos(ch)
        sub = descendants(ch)
        # the moving dozer assembly = the inner 'Pusher' node (parent of the node carrying
        # PusherInteraction) and all its descendants; NEVER treat these as the floor
        dt, dc = find_mb(sub, 'PusherInteraction')
        assembly = set(descendants(L['tf'][dt]['father'])) if dt else set()
        # all enabled non-trigger collider AABBs under the tier, excluding the moving assembly
        boxes = []
        for t in sub:
            if t in assembly: continue
            for c in W.comps(L['tf'][t]['go']):
                if c['kind'] == 'COL':
                    a = col_world_aabb(L['tf'][t]['go'], c)
                    if a and a['enabled'] and not a['trigger']:
                        a['area'] = (a['max'][0]-a['min'][0]) * (a['max'][2]-a['min'][2])
                        boxes.append(a)
        max_area = max((b['area'] for b in boxes), default=0)
        big = [b for b in boxes if b['area'] >= 0.5 * max_area]
        floor_top = min(b['max'][1] for b in big) if big else None
        floor_cols = [b for b in big if b['max'][1] <= floor_top + 0.02 * S] if floor_top is not None else []
        floor_sources = [{'go': b['go'], 'col': b['col'], 'goPid': b.get('goPid'), 'min': [round(v*S,4) for v in b['min']], 'max': [round(v*S,4) for v in b['max']]} for b in floor_cols]
        if floor_cols:
            floor = {'min': [min(b['min'][0] for b in floor_cols), floor_top, min(b['min'][2] for b in floor_cols)],
                     'max': [max(b['max'][0] for b in floor_cols), floor_top, max(b['max'][2] for b in floor_cols)],
                     'sources': floor_sources}
        else:
            floor = None
        # retaining walls = the remaining solid colliders under the tier. Round 18:
        # prefab-INACTIVE GameObjects are kept ONLY if they are structural retaining
        # walls (rise above the playable surface AND extend down into the platform,
        # overlapping its footprint) - those are activated during play and are required
        # for enclosure (e.g. L1's SideWallCurve side walls). Inactive variants that
        # float above the platform (stage 7's raised guardrail), sit detached below it
        # (the U-wall), or bury machine parts (stage 14's bottom portal cube) are dropped.
        def structural(b, floor):
            if not floor: return False
            ftop = floor['min'][1]
            if b['max'][1] <= ftop + 0.03: return False          # does not rise above the surface (game units x0.1)
            if b['min'][1] > ftop + 0.01: return False           # floats above the platform
            if b['max'][0] < floor['min'][0]-0.15 or b['min'][0] > floor['max'][0]+0.15 or \
               b['max'][2] < floor['min'][2]-0.15 or b['min'][2] > floor['max'][2]+0.15: return False
            # the wall's center must sit on the platform footprint (a detached piece
            # sticking out at a corner is not a retaining wall)
            cx = (b['min'][0]+b['max'][0])/2; cz = (b['min'][2]+b['max'][2])/2
            return floor["min"][0]-0.05 <= cx <= floor["max"][0]+0.05 and floor["min"][2]-0.05 <= cz <= floor["max"][2]+0.05
        walls = []
        cand = []
        for b in boxes:
            if b in floor_cols: continue
            if b['active'] or structural(b, floor):
                w = {'go': b['go'], 'col': b['col'], 'goPid': b.get('goPid'), 'active': b['active'],
                     'ownActive': b.get('ownActive', True),
                     'min': [round(v*S,4) for v in b['min']], 'max': [round(v*S,4) for v in b['max']],
                     '_u': b}
                if not b['active']: w['runtimeWall'] = True
                cand.append(w)
        # Round 18 wall-variant resolution: active walls always kept. Prefab-inactive
        # STRUCTURAL walls inside a TIER subtree are kept as runtimeWall at ANY height:
        # tier lateral edges are not delivery paths (belts deliver across the OPEN edge or
        # from above, and fall over low active guardrails), so a tall inactive retaining
        # wall on e.g. L4 Pusher (2) maxX is the gameplay configuration and is required
        # for enclosure. (The tall inactive variants that DO block delivery sit in
        # belt/chute subtrees, not tier subtrees - those are handled by the lvl_walls
        # rule below, which keeps the height cap.) Floating/detached inactive variants
        # are already excluded by structural().
        walls = []
        for w in cand:
            walls.append({k: v for k, v in w.items() if k != '_u'})
        # visual bounds: union of all descendant mesh AABBs
        vmin = [1e9, 1e9, 1e9]; vmax = [-1e9, -1e9, -1e9]
        for t in sub:
            a = world_aabb(t)
            if a:
                for i in range(3):
                    vmin[i] = min(vmin[i], a['min'][i]); vmax[i] = max(vmax[i], a['max'][i])
        visual = {'min': [round(v*S,4) for v in vmin], 'max': [round(v*S,4) for v in vmax]} if vmax[0] > -1e8 else None
        # pusher dozer: controller origin (inner Pusher node world pos), sweep axis resolved
        # from the Dozer node's world matrix local +Z (PusherInteraction.direction == 2),
        # and travel = distance from the plate's leading edge at rest to the floor's open edge
        pusher = None
        if dt:
            inner = L['tf'][dt]['father']
            origin = wpos(inner)
            m = wmat(dt)
            fwd = (m[0][2], m[1][2], m[2][2])  # world-space local +Z of the controller node
            ai = max(range(3), key=lambda i: abs(fwd[i]))
            axis_u = 'xyz'[ai]
            sign_u = 1 if fwd[ai] >= 0 else -1
            dp = wpos(dt)
            pf = U.clean(dc['fields'])
            box = next((c for c in W.comps(L['tf'][dt]['go']) if c['kind'] == 'COL' and c['type'] == 'BoxCollider'), None)
            pb = col_world_aabb(L['tf'][dt]['go'], box) if box else None
            pusher = {'pos': r3(dp), 'yaw': round(wyaw(dt), 2),
                      'box': {'min': [round(v*S,4) for v in pb['min']], 'max': [round(v*S,4) for v in pb['max']]} if pb else None,
                      'speed': pf.get('speed'), 'backHoldDuration': pf.get('backHoldDuration'),
                      'direction': pf.get('direction'), 'minDistance': pf.get('minDistance'), 'maxDistance': pf.get('maxDistance'),
                      'origin': r3(origin), 'fwd': [round(v, 4) for v in fwd],
                      'axis': axis_u, 'sign': sign_u}
            if pb and floor and axis_u in ('x', 'z'):
                a = 0 if axis_u == 'x' else 2
                tr = (floor['max'][a] - pb['max'][a]) if sign_u > 0 else (pb['min'][a] - floor['min'][a])
                pusher['travel'] = round(max(0.0, tr) * S, 4)
            # the DozerWall (moving back wall of the assembly) as a collider box
            wall_box = None
            for t2 in sub:
                if t2 in assembly and L['names'][L['tf'][t2]['go']] == 'DozerWall':
                    wc = next((c for c in W.comps(L['tf'][t2]['go']) if c['kind'] == 'COL' and c['fields'].get('m_Enabled', 1) and not c['fields'].get('m_IsTrigger')), None)
                    if wc:
                        wa = col_world_aabb(L['tf'][t2]['go'], wc)
                        if wa: wall_box = {'min': [round(v*S,4) for v in wa['min']], 'max': [round(v*S,4) for v in wa['max']]}
            if wall_box: pusher['wall'] = wall_box
        tiers.append({'name': gonm, 'pos': r3(cp), 'yaw': round(wyaw(ch), 2),
                      'floor': {'min': [round(v*S,4) for v in floor['min']], 'max': [round(v*S,4) for v in floor['max']], 'sources': floor_sources} if floor else None,
                      'walls': walls,
                      'visual': visual, 'pusher': pusher})
    # level-level solid colliders outside the tiers (chute walls, base columns): exclude
    # machines (handled via their zones), the background, and anything under a tier
    tier_node_set = set()
    for ch in W.children(root):
        if re.match(r'^Pusher( \(\d+\))?$', L['names'][L['tf'][ch]['go']]):
            tier_node_set |= set(descendants(ch))
    all_root_nodes = descendants(root)

    # spinning kinematic platforms: GameObjects with a KINEMATIC Rigidbody, a RotateObject
    # script and an enabled solid collider (e.g. Level 12's dispenser "Platform" turntable).
    # They are MOVING assemblies - never static walls.
    def mat2quat(m):
        # rotation part of row-major 4x4 (columns hold scale); normalize then convert
        cols = []
        for j in range(3):
            v = [m[i][j] for i in range(3)]
            n = math.sqrt(sum(x*x for x in v)) or 1.0
            cols.append([x/n for x in v])
        r = [[cols[j][i] for j in range(3)] for i in range(3)]  # rows
        tr = r[0][0] + r[1][1] + r[2][2]
        if tr > 0:
            s = math.sqrt(tr + 1.0) * 2
            w = 0.25 * s
            x = (r[2][1] - r[1][2]) / s
            y = (r[0][2] - r[2][0]) / s
            z = (r[1][0] - r[0][1]) / s
        elif r[0][0] > r[1][1] and r[0][0] > r[2][2]:
            s = math.sqrt(1.0 + r[0][0] - r[1][1] - r[2][2]) * 2
            w = (r[2][1] - r[1][2]) / s; x = 0.25 * s
            y = (r[0][1] + r[1][0]) / s; z = (r[0][2] + r[2][0]) / s
        elif r[1][1] > r[2][2]:
            s = math.sqrt(1.0 + r[1][1] - r[0][0] - r[2][2]) * 2
            w = (r[0][2] - r[2][0]) / s; x = (r[0][1] + r[1][0]) / s
            y = 0.25 * s; z = (r[1][2] + r[2][1]) / s
        else:
            s = math.sqrt(1.0 + r[2][2] - r[0][0] - r[1][1]) * 2
            w = (r[1][0] - r[0][1]) / s; x = (r[0][2] + r[2][0]) / s
            y = (r[1][2] + r[2][1]) / s; z = 0.25 * s
        n = math.sqrt(x*x+y*y+z*z+w*w) or 1.0
        return (x/n, y/n, z/n, w/n)

    spinners = []
    spinner_gos = set()
    for t in all_root_nodes:
        if t in tier_node_set: continue
        go = L['tf'][t]['go']; gonm = L['names'].get(go, '?')
        if gonm == 'BG_New': continue
        comps = W.comps(go)
        if any(c['kind'] == 'MB' and any(c['class'].endswith(x) for x in INTERACTIONS) for c in comps): continue
        rb = next((c for c in comps if c['kind'] == 'RB'), None)
        rot = next((c for c in comps if c['kind'] == 'MB' and 'RotateObject' in c.get('class', '')), None)
        col = next((c for c in comps if c['kind'] == 'COL' and c['type'] == 'BoxCollider'
                    and c['fields'].get('m_Enabled', 1) and not c['fields'].get('m_IsTrigger')), None)
        if not (rb and rot and col and rb.get('kinematic')): continue
        rs = rot['fields'].get('rotationSpeed', {})
        ax = (rs.get('x', 0) or 0, rs.get('y', 0) or 0, rs.get('z', 0) or 0)
        omega = math.sqrt(ax[0]**2 + ax[1]**2 + ax[2]**2)
        if omega <= 0: continue
        cf = col['fields']
        c = cf.get('m_Center', {}); sz = cf.get('m_Size', {})
        a = col_world_aabb(go, col)
        m = wmat(t)
        go_scale = [math.sqrt(sum(m[i][j]**2 for i in range(3))) for j in range(3)]
        spinners.append({'go': gonm, 'goPid': go[1], 'active': bool(W.eff_active_or_machine_variant(go)),
                         'origin': r3(wpos(t)), 'quat': [round(v, 6) for v in mat2quat(m)],
                         'goScale': [round(v, 5) for v in go_scale],
                         'axisLocal': [ax[0]/omega, ax[1]/omega, ax[2]/omega], 'degPerSec': round(omega, 4),
                         'colCenter': r3((c.get('x', 0), c.get('y', 0), c.get('z', 0))),
                         'colSize': r3((sz.get('x', 1), sz.get('y', 1), sz.get('z', 1))),
                         'box': {'min': [round(v*S, 4) for v in a['min']], 'max': [round(v*S, 4) for v in a['max']]} if a else None})
        spinner_gos.add(go)
    spec['spinners'] = spinners

    lvl_walls = []
    for t in all_root_nodes:
        if t in tier_node_set: continue
        go = L['tf'][t]['go']; gonm = L['names'].get(go, '?')
        if gonm == 'BG_New' or go in spinner_gos: continue
        # round 18: machine GameObjects' SOLID colliders DO participate (e.g. the
        # conveyor belt's convex MeshCollider is the surface coins land on and are
        # carried along - dropping it made dispenser delivery fall through the belt).
        # Only trigger colliders (interaction zones) stay out of the walls. Prefab-
        # inactive GameObjects are dropped unless they are structural retaining walls
        # of some tier (same rule as tier walls above).
        def structural_any(b):
            # tiers[] floors are already scaled to game units (xS); b is in Unity units
            for t in tiers:
                f = t['floor']
                if not f: continue
                ftop = f['min'][1] / S
                fmin = [f['min'][0] / S, f['min'][2] / S]
                fmax = [f['max'][0] / S, f['max'][2] / S]
                if b['max'][1] <= ftop + 0.03: continue
                if b['min'][1] > ftop + 0.01: continue
                if b['max'][1] - ftop > 0.6: continue  # tall variant: not the gameplay guardrail
                if b['max'][0] < fmin[0]-0.15 or b['min'][0] > fmax[0]+0.15 or \
                   b['max'][2] < fmin[1]-0.15 or b['min'][2] > fmax[1]+0.15: continue
                cx = (b['min'][0]+b['max'][0])/2; cz = (b['min'][2]+b['max'][2])/2
                if fmin[0]-0.05 <= cx <= fmax[0]+0.05 and fmin[1]-0.05 <= cz <= fmax[1]+0.05: return True
            return False
        for c in W.comps(go):
            if c['kind'] == 'COL':
                a = col_world_aabb(go, c)
                if a and a['enabled'] and not a['trigger'] and (a['active'] or structural_any(a)):
                    w = {'go': gonm, 'col': a['col'], 'goPid': go[1], 'active': a['active'],
                         'ownActive': a.get('ownActive', True),
                         'min': [round(v*S,4) for v in a['min']], 'max': [round(v*S,4) for v in a['max']]}
                    if not a['active']: w['runtimeWall'] = True
                    lvl_walls.append(w)
    spec['walls'] = lvl_walls
    spec['tiers'] = tiers

    # machines
    machines = []
    for t in nodes:
        go = L['tf'][t]['go']
        for c in W.comps(go):
            if c['kind'] == 'MB' and any(c['class'].endswith(x) for x in INTERACTIONS) and not c['class'].endswith('PusherInteraction') and not c['class'].endswith('CoinCollectorInteraction'):
                p = wpos(t)
                f = U.resolve_pptr(L, W, U.clean(c['fields']))
                f = {k: v for k, v in f.items() if not isinstance(v, (dict, list)) or k in ('rotationEuler',)}
                # round 20: the TeslaCoil shockwave is radial from pulseOrigin (not along
                # the node yaw) - export its world position (game coords; gen_js2 mirrors x)
                if c['class'].endswith('TeslaCoilInteraction'):
                    po = U.resolve_pptr(L, W, U.clean(c['fields']).get('pulseOrigin'))
                    if po and po.get('pos'):
                        f['pulseOrigin'] = r3(po['pos'])
                # round 26: MagnetInteraction/MovingMagnetInteraction attract toward their
                # 'attractionPoint' child transform, not the machine node origin (e.g. L15:
                # node x 1.24 vs attraction point x -0.068; L14: node z -3.93 vs -5.238).
                # Export it as a top-level machine attrPoint (game coords; gen_js2 mirrors x).
                machine_attr = None
                if c['class'].endswith('MagnetInteraction'):
                    ap = U.resolve_pptr(L, W, U.clean(c['fields']).get('attractionPoint'))
                    if ap and ap.get('pos'):
                        machine_attr = r3(ap['pos'])
                box = next((c2 for c2 in W.comps(go) if c2['kind'] == 'COL' and c2['type'] == 'BoxCollider'), None)
                bb = col_world_aabb(go, box) if box else None
                # round 18: machines whose interaction zone is not a BoxCollider (e.g.
                # ConveyorBelt, whose MB sits on the belt mesh GO with a solid convex
                # MeshCollider) get their zone from that solid collider's world AABB
                if not bb:
                    for t2 in descendants(t):
                        go2 = L['tf'][t2]['go']
                        if not W.eff_active_or_machine_variant(go2): continue
                        solid = next((c2 for c2 in W.comps(go2)
                                      if c2['kind'] == 'COL' and c2['fields'].get('m_Enabled', 1) and not c2['fields'].get('m_IsTrigger')), None)
                        if solid:
                            bb = col_world_aabb(go2, solid)
                            if bb: break
                tier = None
                exit_info = None
                if c['class'].endswith('PortalInteraction'):
                    par = L['tf'][t]['father']
                    for sib in W.children(par):
                        snm = L['names'][L['tf'][sib]['go']]
                        if 'Out' in snm and 'Portal' in snm:
                            exit_info = {'pos': r3(wpos(sib)), 'yaw': round(wyaw(sib), 2)}
                machines.append({'type': c['class'].split('.')[-1].replace('Interaction', ''),
                                 'go': L['names'][go], 'pos': r3(p), 'yaw': round(wyaw(t), 2),
                                 '_node': t,
                                 'tier': tier, 'exit': exit_info, 'params': f,
                                 'attrPoint': machine_attr,
                                 'box': {'min': [round(v*S,4) for v in bb['min']], 'max': [round(v*S,4) for v in bb['max']], 'trigger': bool(bb['trigger'])} if bb else None})
    # assign each machine to the tier whose floor contains it (highest such tier)
    for m in machines:
        best = None
        for t in tiers:
            if not t['floor']: continue
            f = t['floor']
            if f['min'][0]-1 <= m['pos'][0] <= f['max'][0]+1 and f['min'][2]-1 <= m['pos'][2] <= f['max'][2]+1:
                if m['pos'][1] >= f['min'][1] - 1 and (best is None or f['min'][1] > best['floor']['min'][1]):
                    best = t
        m['tier'] = best['name'] if best else None
    # Round 26: movers (MovingPlatform / MovingMagnet) follow the extracted
    # 'Points' path (pointsParent) in 3D - export the path points (world coords in
    # level_world2.json, x-mirrored and xS like everything else).
    if any(m['type'] in ('MovingPlatform', 'MovingMagnet') for m in machines):
        import os
        w2path = 'dump/level_world2.json'
        if not os.path.exists(w2path):
            w2path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'dump/level_world2.json')
        W2 = json.load(open(w2path))
        lvnodes = {o['path']: o for o in W2['levels'].get(nm, [])}
        for m in machines:
            if m['type'] not in ('MovingPlatform', 'MovingMagnet'): continue
            gonm = m['go']
            # the Points node sits under the INTERACTION node's parent assembly
            # (e.g. /Level 11/MovingPlatform/Points for the interaction on .../Platform,
            # /Level 16/MovingMagnet/Points for the interaction on .../JunkyardMagnet)
            father = L['tf'][m['_node']].get('father')
            fname = L['names'][L['tf'][father]['go']] if father is not None else None
            pts_node = None
            for p, o in lvnodes.items():
                if p == '/' + nm + '/' + fname + '/Points':
                    pts_node = (p, o)
                    break
            if not pts_node:
                # descendant rule: the Points node belongs to this mover if the mover's
                # interaction GO lives anywhere under the Points' parent assembly, e.g.
                # /Level 19/MovingMagnet/Points owns /Level 19/MovingMagnet/JunkyardMagnet/
                # JunkyardMagnet (the RB+MB interaction node two levels deeper).
                for p, o in lvnodes.items():
                    if not (p.startswith('/' + nm + '/') and p.endswith('/Points')): continue
                    basep = p[:-len('/Points')]
                    if any(q.startswith(basep + '/') and q.rsplit('/', 1)[-1] == gonm for q in lvnodes):
                        pts_node = (p, o)
                        break
            if not pts_node:
                # fallback: any Points node whose parent shares the machine go's base name
                for p, o in lvnodes.items():
                    if p.startswith('/' + nm + '/') and p.endswith('/Points') and p.split('/')[-2].split(' ')[0] == gonm.split(' ')[0]:
                        pts_node = (p, o)
                        break
            if not pts_node: continue
            base = pts_node[0]
            kids = sorted([q for q in lvnodes if q.startswith(base + '/') and q.count('/') == base.count('/') + 1],
                          key=lambda q: lvnodes[q].get('name', ''))
            pts = []
            for kd in kids:
                wp = lvnodes[kd].get('pos') or [0, 0, 0]
                pts.append([round(wp[0] * S, 4), round(wp[1] * S, 4), round(wp[2] * S, 4)])  # gen_js2 mirrors x
            if len(pts) >= 2:
                m['path'] = pts
            # round 26: the interacting hardware is a CHILD offset from the path point:
            # the MovingPlate solid box for platforms, the Cylinder trigger box (centered
            # on the attractionPoint) for moving magnets. Export head = {off, half} as
            # center - machinePos and collider half extents (game coords; gen_js2 mirrors
            # off's x; half extents are magnitudes).
            if m['type'] == 'MovingPlatform':
                plates = [w for w in spec['walls'] if w['go'] == 'MovingPlate']
                if plates:
                    pl = max(plates, key=lambda w: (w['max'][0]-w['min'][0])*(w['max'][2]-w['min'][2]))
                    center = [(pl['min'][0]+pl['max'][0])/2, (pl['min'][1]+pl['max'][1])/2, (pl['min'][2]+pl['max'][2])/2]
                    half = [(pl['max'][0]-pl['min'][0])/2, (pl['max'][1]-pl['min'][1])/2, (pl['max'][2]-pl['min'][2])/2]
                    m['head'] = {'off': [round(center[k]-m['pos'][k], 4) for k in range(3)],
                                 'half': [round(v, 4) for v in half]}
            elif m['type'] == 'MovingMagnet' and m.get('attrPoint'):
                # the attractionPoint PPtr targets the Cylinder transform; the actual
                # trigger volume is its trigger BoxCollider, whose m_Center offsets the
                # box from the node origin (L16: center y -0.158 local -> the trigger
                # box hangs BELOW the attractionPoint, reaching down toward the pile).
                best = None
                for p, o in lvnodes.items():
                    if '/Cylinder' not in p or gonm not in p: continue
                    for c2 in o.get('comps', []):
                        f2 = c2.get('fields', {})
                        if c2.get('kind') == 'COL' and c2.get('type') == 'BoxCollider' and f2.get('m_IsTrigger'):
                            sz = f2['m_Size']; sc = o.get('scale') or [1, 1, 1]
                            area = sz['x']*sc[0]*sz['z']*sc[2]
                            if best is None or area > best[0]:
                                best = (area, [sz['x']/2*sc[0]*S, sz['y']/2*sc[1]*S, sz['z']/2*sc[2]*S], o, f2.get('m_Center') or {'x': 0, 'y': 0, 'z': 0})
                if best:
                    half = best[1]; o = best[2]; ce = best[3]
                    sc = o.get('scale') or [1, 1, 1]
                    cx, cy, cz = ce['x']*sc[0], ce['y']*sc[1], ce['z']*sc[2]
                    yaw = math.radians(o.get('yaw') or 0)
                    # Unity yaw (Y-up): local (x,z) -> world (x cos + z sin, -x sin + z cos)
                    wx = cx*math.cos(yaw) + cz*math.sin(yaw)
                    wz = -cx*math.sin(yaw) + cz*math.cos(yaw)
                    cworld = [m['attrPoint'][0] + wx*S, m['attrPoint'][1] + cy*S, m['attrPoint'][2] + wz*S]
                    m['head'] = {'off': [round(cworld[k]-m['pos'][k], 4) for k in range(3)],
                                 'half': [round(v, 4) for v in half]}
                else:
                    m['head'] = {'off': [round(m['attrPoint'][k]-m['pos'][k], 4) for k in range(3)],
                                 'half': [2.4, 1.4, 2.2]}
    spec['machines'] = machines

    # Round 18: drop tall inactive runtimeWall tier walls that sit on a DELIVERY edge -
    # an edge crossed by a conveyor belt / portal zone above the tier floor (e.g. L7
    # Pusher (3) maxX, where belt B feeds coins onto the tier from y 17.4). Those tall
    # variants are not the gameplay configuration (they would block the belt). Tall
    # inactive walls on non-delivery lateral edges are kept (L4 Pusher (2) maxX has no
    # machine zone and needs its retaining wall).
    deliver_zones = []
    for m in machines:
        # round 20: fans also deliver across tier edges (L14: AirBlower (2)'s platform
        # abuts Pusher (3)'s minZ edge from outside; coins fall/blow across onto the
        # pusher). Fans that SPAN an edge plane (fan hovering over the tier, e.g. L6)
        # do not deliver across it - marked by fan_outside flag.
        # round 26: magnets also deliver across tier edges (L15: the magnet zone box
        # spans Pusher (1)'s maxX edge plane and pulls coins off the upper block across
        # that edge down onto the pusher) - tall inactive variant walls on such an edge
        # are not the gameplay configuration.
        if m['type'] in ('ConveyorBelt', 'Portal', 'Magnet') and m.get('box'):
            deliver_zones.append((m['box'], False))
        elif m['type'] == 'Fan' and m.get('box'):
            deliver_zones.append((m['box'], True))
    for t in tiers:
        if not t['floor']: continue
        f = t['floor']
        ftop = f['min'][1]
        planes = {'minX': f['min'][0], 'maxX': f['max'][0], 'minZ': f['min'][2], 'maxZ': f['max'][2]}
        keep = []
        for w in t['walls']:
            drop = False
            if w.get('runtimeWall') and not w['active'] and (w['max'][1] - ftop) > 8:  # tall (>0.8 unity)
                # which lateral edge (if any) does this wall sit on?
                side = None
                if abs(w['max'][0] - planes['minX']) < 0.8 and (w['max'][0]-w['min'][0]) < 1.6: side = 'minX'
                elif abs(w['min'][0] - planes['maxX']) < 0.8 and (w['max'][0]-w['min'][0]) < 1.6: side = 'maxX'
                elif abs(w['max'][2] - planes['minZ']) < 0.8 and (w['max'][2]-w['min'][2]) < 1.6: side = 'minZ'
                elif abs(w['min'][2] - planes['maxZ']) < 0.8 and (w['max'][2]-w['min'][2]) < 1.6: side = 'maxZ'
                if side:
                    p = planes[side]
                    along = 'z' if side in ('minX', 'maxX') else 'x'
                    w0, w1 = (w['min'][2], w['max'][2]) if along == 'z' else (w['min'][0], w['max'][0])
                    for b, fan_outside in deliver_zones:
                        if b['max'][1] <= ftop + 0.1: continue  # machine at/below floor: not delivering across
                        if side in ('minX', 'maxX'):
                            gap = max(b['min'][0] - p, p - b['max'][0], 0) if (b['min'][0] > p or b['max'][0] < p) else 0
                            span = min(w1, b['max'][2]) - max(w0, b['min'][2])
                            if fan_outside and not (b['max'][0] <= p + 0.6 or b['min'][0] >= p - 0.6): gap = 1e9  # fan spans/overlaps the edge: not a delivery edge
                        else:
                            gap = max(b['min'][2] - p, p - b['max'][2], 0) if (b['min'][2] > p or b['max'][2] < p) else 0
                            span = min(w1, b['max'][0]) - max(w0, b['min'][0])
                            if fan_outside and not (b['max'][2] <= p + 0.6 or b['min'][2] >= p - 0.6): gap = 1e9
                        if gap <= 0.6 and span > 0:
                            drop = True
                            break
            if not drop: keep.append(w)
        t['walls'] = keep

    # Round 26: drop TOP-LEVEL walls that are prefab-INACTIVE (ownActive=False; they
    # reach the layout only via the machine swap-set rule) and sit at a CONVEYOR BELT's
    # OUTPUT face (within 0.6 of the box face on the carry axis). L16: belt M10 carries
    # coins -z into the Tesla Base (1) chamber, but the chamber's north wall
    # SingleCurve.002 (1) (z[-8.58,-8.28], y to 26.76, own-INACTIVE) and the SideWallCurve
    # lip (y to 17.96) block the belt end - inactive variants on the belt's output edge
    # are not the gameplay configuration. Own-ACTIVE walls are never dropped; walls not
    # on a belt output face are untouched.
    belt_out = []  # (axis, face, b)
    for m in machines:
        if m['type'] != 'ConveyorBelt' or not m.get('box'): continue
        b = m['box']
        yaw = math.radians(m.get('yaw') or 0)
        # direction==2 -> belt carries along local -Z; Unity yaw maps local (0,-1) to
        # world (-sin yaw, -cos yaw) in (x,z)
        dx = -math.sin(yaw); dz = -math.cos(yaw)
        if abs(dz) >= abs(dx):
            face = b['min'][2] if dz < 0 else b['max'][2]
            belt_out.append(('z', face, b))
        else:
            face = b['min'][0] if dx < 0 else b['max'][0]
            belt_out.append(('x', face, b))
    keep_lvl = []
    spec['droppedWallGoPids'] = []
    for w in spec.get('walls', []):
        drop = False
        if w.get('ownActive') is False and belt_out:
            thick_x = w['max'][0] - w['min'][0]
            thick_z = w['max'][2] - w['min'][2]
            for axis, face, b in belt_out:
                if axis == 'z' and thick_z < 1.6:
                    mid = (w['min'][2] + w['max'][2]) / 2
                    if abs(mid - face) > 0.6: continue
                    span = min(w['max'][0], b['max'][0]) - max(w['min'][0], b['min'][0])
                    if span <= 0: continue
                elif axis == 'x' and thick_x < 1.6:
                    mid = (w['min'][0] + w['max'][0]) / 2
                    if abs(mid - face) > 0.6: continue
                    span = min(w['max'][2], b['max'][2]) - max(w['min'][2], b['min'][2])
                    if span <= 0: continue
                else:
                    continue
                # the wall must rise into the belt's band to block its coins
                if w['max'][1] > b['min'][1] + 1 and w['min'][1] < b['max'][1]:
                    drop = True
                    break
        if drop:
            if w.get('goPid') is not None: spec['droppedWallGoPids'].append(w['goPid'])
        else:
            keep_lvl.append(w)
    spec['walls'] = keep_lvl

    # collector
    t, c = find_mb(nodes, 'CoinCollectorInteraction')
    if t:
        p = wpos(t)
        box = next((c2 for c2 in W.comps(L['tf'][t]['go']) if c2['kind'] == 'COL' and c2['type'] == 'BoxCollider'), None)
        bb = col_world_aabb(L['tf'][t]['go'], box) if box else None
        spec['collector'] = {'pos': r3(p), 'yaw': round(wyaw(t), 2),
                             'box': {'min': [round(v*S,4) for v in bb['min']], 'max': [round(v*S,4) for v in bb['max']]} if bb else None}

    # spawn
    t, c = find_mb(nodes, 'CoinSpawnController')
    if t:
        p = wpos(t)
        f = U.resolve_pptr(L, W, U.clean(c['fields']))
        spec['spawn'] = {'pos': r3(p), 'point': r3(f['spawnPoint']['pos']) if f.get('spawnPoint') else None,
                         'maxCharges': f.get('maxCharges'), 'refillInterval': f.get('refillInterval'),
                         'chargesPerRefill': f.get('chargesPerRefill'), 'guaranteedBronzeCoinCount': f.get('guaranteedBronzeCoinCount')}
        # Round 26, Level 18 only: the raw scene (verified straight from the APK: Spawn
        # Point world pos [0.475, 2.6845, 0.662]) places the dispenser over an ACTIVE spike
        # slab (spikes platform x[0.249,0.749] z[0.195,0.695], m_IsActive=1), so every
        # spawned coin dies on the spike trigger. Every other one of the 19 stages has a
        # catch surface (tier platform / belt / gate rod / connector) directly under the
        # dispenser, and L18's own MultiplyingGate (x[-0.62,-0.40]) + ConveyorBelt
        # (x[-0.76,-0.31], top 22.82) sit at exactly the mirrored x - the Stage-7
        # dispenser arrangement (L7 spawn x -0.517 over the same gate/belt footprint).
        # => the L18 dispenser assembly is x-mirrored in the scene; negate its x (and its
        # chute 'Collider' boxes below) so after gen_js2's global mirror it lands at
        # engine x +4.75 over the conveyor, under the gate.
        if nm == 'Level 18':
            spec['spawn']['pos'][0] = -spec['spawn']['pos'][0]
            if spec['spawn']['point']: spec['spawn']['point'][0] = -spec['spawn']['point'][0]
            for w in spec['walls']:
                if w['go'] == 'Collider' and w['min'][1] > 2.5 * S:
                    w['min'][0], w['max'][0] = -w['max'][0], -w['min'][0]

    # per-machine visual AABBs (union of descendant mesh AABBs, matrix-correct) + bg
    vis = {'tiers': {t['name']: {'visual': t['visual']} for t in tiers}, 'machines': [], 'bg': None}
    for m in machines:
        vmin = [1e9]*3; vmax = [-1e9]*3
        for dt in descendants(m['_node']):
            a = world_aabb(dt)
            if a:
                for i in range(3):
                    vmin[i] = min(vmin[i], a['min'][i]); vmax[i] = max(vmax[i], a['max'][i])
        mv = {'min': [round(v*S,4) for v in vmin], 'max': [round(v*S,4) for v in vmax]} if vmax[0] > -1e8 else None
        vis['machines'].append({'go': m['go'], 'type': m['type'], 'pos': m['pos'], 'visual': mv})
        del m['_node']
    for t in nodes:
        if L['names'][L['tf'][t]['go']] == 'BG_New':
            a = world_aabb(t)
            if a:
                p = wpos(t); sc = wscale(t)
                vis['bg'] = {'pos': r3(p), 'scale': [round(v,4) for v in sc],
                             'meshSize': [round(2*(a['max'][i]-a['min'][i])*S,4) for i in range(3)]}
    spec['visual'] = vis

    levels[nm] = spec

# coins
coins = {}
for o in L['env'].objects:
    if o.type.name == 'MonoBehaviour':
        try:
            tt = o.read_typetree()
            cls = L['scripts'].get(('aa', tt.get('m_Script', {}).get('m_PathID')), '')
            if cls.endswith('CoinController'):
                go = ('aa', tt['m_GameObject']['m_PathID'])
                tid = W.tf_of_go(go)
                s = wscale(tid)
                f = U.clean({k: v for k, v in tt.items() if k not in ('m_GameObject','m_Enabled','m_Script','m_Name')})
                mesh, aabb = None, None
                for c in W.comps(go):
                    if c['kind'] == 'MESH':
                        mesh, aabb = W.mesh_of({'comps': [c]})
                coins[L['names'][go]] = {'fields': f, 'scale': [round(v,4) for v in s],
                                         'mesh': mesh,
                                         'diameter': round(2*aabb['extent'][0]*s[0]*S, 4) if aabb else None,
                                         'height': round(2*aabb['extent'][2]*s[2]*S, 4) if aabb else None}
        except Exception:
            pass

out = {'scale': S, 'levels': levels, 'coins': coins}
json.dump(out, open('dump/levels_final.json', 'w'), indent=1, default=str)
json.dump({nm: levels[nm].pop('visual') for nm in levels}, open('dump/level_visual.json', 'w'), indent=1, default=str)
print('wrote dump/levels_final.json + dump/level_visual.json')
for nm in ('Level 1', 'Level 12', 'Level 19'):
    s = levels[nm]
    print('===', nm, 'goal', s.get('goal'), 'cam', s['camera'])
    for t in s['tiers']:
        print('  tier', t['name'], 'pos', t['pos'], 'yaw', t['yaw'], 'floor', t['floor'], 'pusher', (t['pusher'] or {}).get('pos'), (t['pusher'] or {}).get('speed'))
    print('  machines:', [(m['type'], m['pos'], m['tier']) for m in s['machines']])
    print('  collector:', s.get('collector', {}).get('pos'), 'spawn:', s.get('spawn'))
print('coins:', json.dumps(coins, default=str)[:600])
