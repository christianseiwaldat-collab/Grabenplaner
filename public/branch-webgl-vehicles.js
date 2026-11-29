(function (root, factory) {
  'use strict';
  const vehicles = factory();
  if (typeof module === 'object' && module.exports) module.exports = vehicles;
  else root.GrabenplanerBranchVehicles = vehicles;
}(globalThis, function () {
  'use strict';

  // All four orthographic views share one atlas. Coordinates below run from nose
  // to tail, ground to roof and centreline to either side of the body.
  const atlas = {
    side: [6, 6, 1268, 500], front: [1290, 6, 752, 500],
    top: [6, 518, 1268, 500], rear: [1290, 518, 752, 500],
    mirror: [22, 17, 124, 72],
  };
  const models = {
    peugeot: {
      material: 'car-peugeot-2008', width: 1.77, mirrorSpan: 1.987, height: 1.55, rails: true,
      // Registered tyre centres in the side elevation, followed by the physical axle positions.
      wheelU: [.208, .835], axle: [.203, .809], tyreU: .084, tyreV: .225,
      sill: .166, belt: .682, mirrorU: .371, mirrorV: .716,
      // Longitudinal roofline traced from the side. Each pair is (station, height).
      crown: [[.065,.638],[.13,.672],[.22,.687],[.288,.704],[.34,.798],[.40,.887],
        [.455,.951],[.52,.979],[.62,.987],[.76,.983],[.84,.963],[.89,.926],[.919,.84],[.96,.746]],
      // The windscreen and rear glass meet the roof at different projected stations in plan.
      topU: [[0,0],[.288,.245],[.505,.415],[.846,.837],[.96,.97],[1,1]],
      windshield: [.288,.505,.288,.046], backlight: [.856,.96,.089,.276],
    },
    hatch: {
      material: 'car-hatchback', width: 1.79, mirrorSpan: 1.98, height: 1.46, rails: false,
      wheelU: [.201, .822], axle: [.201, .822], tyreU: .080, tyreV: .223,
      sill: .135, belt: .665, mirrorU: .365, mirrorV: .695,
      crown: [[.065,.57],[.14,.625],[.22,.665],[.277,.702],[.34,.798],[.407,.892],
        [.47,.952],[.53,.98],[.62,.995],[.76,.982],[.849,.959],[.895,.925],[.917,.822],[.96,.703]],
      topU: [[0,0],[.277,.239],[.50,.42],[.879,.873],[.96,.965],[1,1]],
      windshield: [.277,.50,.309,.051], backlight: [.866,.96,.087,.306],
    },
    estate: {
      material: 'car-estate', width: 1.81, mirrorSpan: 2.01, height: 1.49, rails: true,
      wheelU: [.189, .789], axle: [.189, .789], tyreU: .070, tyreV: .216,
      sill: .137, belt: .655, mirrorU: .344, mirrorV: .686,
      crown: [[.065,.568],[.14,.63],[.225,.662],[.266,.68],[.34,.814],[.40,.909],
        [.463,.969],[.53,.984],[.65,.991],[.78,.98],[.855,.951],[.897,.916],[.923,.847],[.96,.735]],
      topU: [[0,0],[.266,.227],[.479,.411],[.876,.879],[.96,.966],[1,1]],
      windshield: [.266,.479,.334,.074], backlight: [.881,.96,.092,.328],
    },
  };

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = value => Math.min(1, Math.max(0, value));
  function sample(points, value) {
    for (let i = 1; i < points.length; i++) {
      const [b, y] = points[i];
      if (value <= b) {
        const [a, x] = points[i - 1];
        return lerp(x, y, clamp((value - a) / (b - a)));
      }
    }
    return points[points.length - 1][1];
  }
  function uv(view, u, v) {
    const [x, y, w, h] = atlas[view];
    return [(x + .5 + clamp(u) * (w - 1)) / 2048, (y + .5 + clamp(v) * (h - 1)) / 1024];
  }
  const sideUV = ([u, h]) => uv('side', u, 1 - h);
  const breadth = [[.065,.873],[.10,.946],[.16,.991],[.23,.997],[.35,.978],
    [.54,.977],[.76,.991],[.84,.994],[.90,.961],[.94,.895],[.96,.817]];
  const lanes = [-1,-.88,-.68,-.38,0,.38,.68,.88,1];
  const tri = [0,1,2], quad = [0,1,2,0,2,3];
  const lining = [.075,.078,.081], chassis = [.10,.107,.111];

  function park(mesh, { type, x, z, base, length, yaw, paint }) {
    const model = models[type], { height, width, wheelU, tyreU, tyreV } = model;
    const c = Math.cos(yaw), s = Math.sin(yaw), halfWidth = width / 2;
    const axleMap = [[0,0], [wheelU[0],model.axle[0]], [wheelU[1],model.axle[1]], [1,1]];
    const vertices = mesh.vehicleBatch(model.material, paint);
    const metres = (px, y, pz) => [x + px * c - pz * s, base + y, z + px * s + pz * c];
    const world = ([u,h,w]) => metres((sample(axleMap,u) - .5) * length, h * height, w * halfWidth);
    function textured(points, coords) {
      for (const i of points.length === 3 ? tri : quad) vertices.push(...points[i], ...coords[i]);
    }
    function panel(points, project) { textured(points.map(world), points.map(project)); }
    function solid(points, color) { mesh.quad(...points.map(world),color); }

    function section(u) {
      const top = sample(model.crown, u), widthAt = sample(breadth, u);
      const archRadius = tyreU * 1.077;
      const d = Math.min(...wheelU.map(axle => Math.abs(u - axle))) / archRadius;
      const low = d < 1 ? tyreV + tyreV * 1.077 * Math.sqrt(1 - d * d) : model.sill;
      const shoulder = Math.min(top - .047, model.belt + .065 * u);
      const cabin = clamp((top - shoulder - .045) / .26);
      const drop = .022 + .011 * cabin, roofWidth = widthAt * (.951 - .170 * cabin);
      const heights = [low, lerp(low,shoulder,.34),shoulder,lerp(shoulder,top-drop,.49),top-drop];
      const widths = [widthAt*.97,widthAt, widthAt*.997,lerp(widthAt*.995,roofWidth,.47),roofWidth];
      // Tuck the nose and tail around the corners. The bumper and bonnet meet on the same ring.
      const endOffset = -.065 * Math.exp(-Math.max(0,u-.065)/.031) +
        .04 * Math.exp(-Math.max(0,.96-u)/.023);
      const noseDrop = .046 * Math.exp(-Math.max(0,u-.065)/.030);
      function point(row, lane) {
        const curve = 1 - lane * lane;
        const edge = row === 4 ? drop * (1 - Math.abs(lane) ** 3) - noseDrop * curve : 0;
        return [u + endOffset*curve, heights[row] + edge, widths[row]*lane];
      }
      return {u, point};
    }
    const stations = new Set([...model.crown.map(p => p[0]), ...breadth.map(p => p[0]),
      ...model.windshield.slice(0,2), ...model.backlight.slice(0,2)]);
    for (const axle of wheelU) {
      const r = tyreU * 1.077;
      stations.add(axle-r-.003);
      stations.add(axle+r+.003);
      for (let i = 0; i <= 14; i++) stations.add(axle + r*.99999*Math.cos(i*Math.PI/14));
    }
    const rings = [...stations].sort((a,b)=>a-b).map(section);
    const topUV = ([u,,w]) => uv('top', sample(model.topU,u), (1+w)/2);
    for (let i = 1; i < rings.length; i++) {
      const a = rings[i-1], b = rings[i];
      for (const side of [-1,1]) {
        for (let row = 0; row < 4; row++) {
          panel([a.point(row,side), b.point(row,side), b.point(row+1,side), a.point(row+1,side)], sideUV);
        }
        const p = a.point(0,side), q = b.point(0,side);
        const inside = point => [point[0],point[1],side*.66];
        solid([p,q,inside(q),inside(p)],lining);
      }
      const isWindshield = a.u >= model.windshield[0] && b.u <= model.windshield[1];
      const isRearGlass = a.u >= model.backlight[0] && b.u <= model.backlight[1];
      const glassRange = isWindshield ? model.windshield : model.backlight;
      function deckUV(ring, lane, point) {
        if (!isWindshield && !isRearGlass) return topUV(point);
        const t = clamp((ring.u - glassRange[0]) / (glassRange[1] - glassRange[0]));
        const across = isWindshield ? lane * lerp(.394, .30, t) : -lane * lerp(.31, .385, t);
        return uv(isWindshield ? 'front' : 'rear', .5 + across, lerp(glassRange[2], glassRange[3], t));
      }
      for (let k = 1; k < lanes.length; k++) {
        const lo = lanes[k-1], hi = lanes[k], corners = [[a, lo], [b, lo], [b, hi], [a, hi]];
        const points = corners.map(([ring, lane]) => ring.point(4, lane));
        textured(points.map(world), corners.map(([ring, lane], j) => deckUV(ring, lane, points[j])));
      }
    }
    for (const [cap, view, sign] of [[rings[0],'front',1], [rings[rings.length-1],'rear',-1]]) {
      const endUV = ([,h,w]) => uv(view,.5 + sign*w/2,1-h);
      for (let row = 0; row < 4; row++) {
        for (let k = 1; k < lanes.length; k++) {
          const lo = lanes[k-1], hi = lanes[k];
          panel([cap.point(row, lo), cap.point(row, hi), cap.point(row+1, hi), cap.point(row+1, lo)], endUV);
        }
      }
    }
    solid([[.02,model.sill,-.67],[.98,model.sill,-.67],[.98,model.sill,.67],[.02,model.sill,.67]],chassis);

    function wheel(index, side) {
      const axle = wheelU[index], cx = (model.axle[index]-.5)*length, radius = tyreV*height;
      const outside = halfWidth*.972;
      const faceUV = (a,r) => sideUV([axle + Math.cos(a)*tyreU*r, tyreV*(1+Math.sin(a)*r)]);
      const point = (a,r,depth) => metres(cx + radius*r*Math.cos(a),radius*(1+r*Math.sin(a)),side*(outside+depth));
      const profile = [[.66, .005], [.79, .015], [.92, .022], [1, -.006]];
      const steps = 32;
      for (let i = 0; i < steps; i++) {
        const a = i * 2 * Math.PI / steps, b = (i + 1) * 2 * Math.PI / steps;
        textured([point(0, 0, 0), point(a, ...profile[0]), point(b, ...profile[0])],
          [faceUV(0, 0), faceUV(a, profile[0][0]), faceUV(b, profile[0][0])]);
        for (let j = 1; j < profile.length; j++) {
          const [inner, di] = profile[j-1], [outer, doff] = profile[j];
          textured([point(a, inner, di), point(a, outer, doff), point(b, outer, doff), point(b, inner, di)],
            [faceUV(a, inner), faceUV(a, outer), faceUV(b, outer), faceUV(b, inner)]);
        }
        const v = .889 + (i%3)*.027;
        textured([point(a,1,-.006),point(b,1,-.006),point(b,1,-.206),point(a,1,-.206)],
          [uv('front',.034,v),uv('front',.034,v+.027),uv('front',.115,v+.027),uv('front',.115,v)]);
      }
    }
    for (const side of [-1,1]) {
      for (let axle = 0; axle < wheelU.length; axle++) wheel(axle, side);
      const u = model.mirrorU, h = model.mirrorV, outer = model.mirrorSpan/width;
      const mirrorUV = ([s, y]) => uv('mirror', .5 + (s-u)/.063, .5 - (y-h)/.115);
      const mirrorRing = (w, scale) => Array.from({length: 12}, (_,i) => {
        const angle = i * Math.PI/6;
        return [u + .026 * scale * Math.cos(angle), h + .046 * scale * Math.sin(angle), side*w];
      });
      const mount = mirrorRing(.933, .49), shell = mirrorRing(outer - .042, 1), tip = mirrorRing(outer, .73);
      solid([[u+.006, h-.051, side*.87], [u+.027, h-.049, side*.88], mount[0], mount[8]], lining);
      for (let i = 0; i < shell.length; i++) {
        const j = (i + 1) % shell.length;
        const face = [mount[i], mount[j], shell[j], shell[i]];
        if (i === 0 || j === 0) solid(face, [.35, .42, .47]);
        else panel(face, mirrorUV);
        panel([shell[i], shell[j], tip[j], tip[i]], mirrorUV);
        panel([[u, h, side*outer], tip[i], tip[j]], mirrorUV);
      }
      if (model.rails) {
        const rail = [.515, .55, .62, .73, .80, .833].map((u, index, stations) => {
          const mountingFoot = index === 0 || index === stations.length - 1;
          const h = sample(model.crown, u) - (mountingFoot ? .029 : .008);
          return [[u,h,side*.692], [u,h+.020,side*.692], [u,h+.020,side*.718], [u,h,side*.718]];
        });
        for (let i = 1; i < rail.length; i++) {
          for (let j = 0; j < 3; j++) {
            solid([rail[i-1][j], rail[i][j], rail[i][j+1], rail[i-1][j+1]], j === 1 ? [.34,.36,.37] : chassis);
          }
        }
      }
    }
    const halfLength = length/2, halfSpan = model.mirrorSpan/2;
    const hx = Math.abs(c)*halfLength + Math.abs(s)*halfSpan, hz = Math.abs(s)*halfLength + Math.abs(c)*halfSpan;
    mesh.shadow(x-length*.47,z-width*.44,length*.94,width*.88,base+.008,.26,yaw);
    mesh.obstacle('car',x-hx,x+hx,z-hz,z+hz);
  }

  return Object.freeze({park});
}));
