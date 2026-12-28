(function(root,factory){'use strict';const common=typeof module==='object'&&module.exports;
  const api=factory(common?require('./branch-webgl-scene'):root.GrabenplanerBranchScene,
    common?require('./branch-webgl-map'):root.GrabenplanerBranchMap,
    common?require('./branch-webgl-materials'):root.GrabenplanerBranchMaterials);
  if(common)module.exports=api;else root.GrabenplanerBranchWebgl=api;
}(globalThis,function(Scene,MapView,Materials){
  'use strict';
  const presetAspect = 1.8;
  const initialTarget = () => [20, 0, 23];
  const initialCamera = () => ({ yaw: 2.28, pitch: .64, distance: 91, fieldOfView: 54 });
  const boundedCamera=c=>({...c,yaw:Number.isFinite(c.yaw)?c.yaw:2.28,
    pitch:Math.max(.08,Math.min(1.54,c.pitch)),distance:Math.max(2.5,Math.min(150,c.distance))});

  function topView() {
    const xs = Scene.footprint.map(([x]) => x);
    const zs = Scene.footprint.map(([, z]) => z);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minZ = Math.min(...zs), maxZ = Math.max(...zs);
    const fieldOfView = 60;
    // Fit the footprint with margin at the aspect used by the preset projection.
    const halfExtent = Math.max((maxX - minX) / presetAspect, maxZ - minZ) / 2;
    const distance = Scene.assumptions.provisionalHeight + 1.2 * halfExtent / Math.tan(fieldOfView * Math.PI / 360);
    return {
      camera: { yaw: Math.PI, pitch: 1.54, distance, fieldOfView },
      target: [(minX + maxX) / 2, 0, (minZ + maxZ) / 2],
    };
  }

  function multiply(a,b){const out=new Float32Array(16);for(let col=0;col<4;col++)for(let row=0;row<4;row++)for(let k=0;k<4;k++)out[col*4+row]+=a[k*4+row]*b[col*4+k];return out;}
  function projection(eye,target,aspect,fov,near=.05){
    const normal=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);},cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],dot=(a,b)=>a.reduce((n,v,i)=>n+v*b[i],0);
    const z=normal(eye.map((v,i)=>v-target[i])),x=normal(cross([0,1,0],z)),y=cross(z,x);
    const view=[x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1];
    const far=400,f=1/Math.tan(fov/2),a=Math.max(.1,aspect);
    return multiply([f/a,0,0,0,0,f,0,0,0,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0],view);
  }
  function viewProjection(camera,aspect,target=[0,0,0]){
    const c=boundedCamera(camera),d=c.distance,a=Math.max(.1,aspect);
    const eye=[target[0]+d*Math.cos(c.pitch)*Math.sin(c.yaw),target[1]+d*Math.sin(c.pitch),target[2]+d*Math.cos(c.pitch)*Math.cos(c.yaw)];
    const preset=Number.isFinite(c.fieldOfView)?c.fieldOfView*Math.PI/180:0;
    const fov=preset?2*Math.atan(Math.tan(preset/2)*Math.max(1,presetAspect/a)):Math.PI/3;
    // At aerial distances, reserve depth precision for flush kerbs and road markings.
    const near = Math.max(.05, Math.min(1.5, (eye[1] - target[1]) * .015));
    return projection(eye,target,a,fov,near);
  }
  function walkProjection(player, aspect) {
    const eye = [player.x, Scene.groundElevation(player.x, player.z) + 1.55 + (player.lift > 0 ? player.lift : 0), player.z];
    const direction = [-Math.sin(player.yaw) * Math.cos(player.pitch), Math.sin(player.pitch), -Math.cos(player.yaw) * Math.cos(player.pitch)];
    const fov = Number.isFinite(player.fieldOfView) ? Math.max(35, Math.min(90, player.fieldOfView)) : 70;
    return projection(eye, eye.map((value, i) => value + direction[i]), aspect, Math.PI * fov / 180);
  }

  function renderSize(width,height,pixelRatio,limit) {
    width=Math.max(1,width);
    height=Math.max(1,height);
    const maxPixels=4_500_000;
    const scale=Math.min(2,Math.max(1.5,pixelRatio||1),Math.sqrt(maxPixels/(width*height)),limit/width,limit/height);
    return [Math.max(1,Math.floor(width*scale)),Math.max(1,Math.floor(height*scale))];
  }

  const horizon = [.735, .825, .887];
  const sun = Scene.sunOffset.map(value => value.toFixed(3)).join(',');
  const shadowProjection = `
    vec2 solarPlane(vec3 point) {
      return (point.xz + point.y * vec2(${sun}) + vec2(57.0,67.0)) / vec2(211.0,193.0);
    }`;
  const lighting = `
    uniform sampler2D sunMap;
    uniform bool shadowsEnabled;
    uniform float shadowPixel;
    ${shadowProjection}
    vec3 daylight(vec3 color, vec3 point) {
      if (!shadowsEnabled) return color;
      vec2 uv = solarPlane(point);
      if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return color;
      float height = max(0.0, point.y + 0.41) / 22.0;
      vec2 pixel = vec2(shadowPixel, -shadowPixel);
      float sunlit = 0.25 * (
        step(texture2D(sunMap, uv + pixel.xx).r, height) +
        step(texture2D(sunMap, uv + pixel.xy).r, height) +
        step(texture2D(sunMap, uv + pixel.yx).r, height) +
        step(texture2D(sunMap, uv + pixel.yy).r, height)
      );
      return color * mix(vec3(0.63,0.70,0.79), vec3(1.0), sunlit);
    }`;
  const shadowVertex = `
    attribute vec3 position;
    attribute vec2 uv;
    varying mediump float level;
    varying mediump vec2 tex;
    ${shadowProjection}
    void main() {
      level=clamp(position.y / 22.0,0.0,1.0);
      tex=uv;
      gl_Position=vec4(solarPlane(position)*2.0-1.0,1.0-2.0*level,1.0);
    }`;
  const shadowFragment = `
    precision mediump float;
    uniform sampler2D image;
    uniform bool cutout;
    varying mediump float level;
    varying mediump vec2 tex;
    void main() {
      if (cutout && texture2D(image,tex).a < 0.40) discard;
      gl_FragColor=vec4(level,0.0,0.0,1.0);
    }`;
  const skyVertex=`
    attribute vec2 position;
    uniform vec3 forward;
    uniform vec3 screenRight;
    uniform vec3 screenUp;
    varying mediump vec3 ray;
    void main(){
      ray=forward+position.x*screenRight+position.y*screenUp;
      gl_Position=vec4(position,1.0,1.0);
    }`;
  const skyFragment=`
    precision mediump float;
    varying mediump vec3 ray;
    void main(){
      vec3 direction=normalize(ray);
      float height=smoothstep(0.0,0.62,direction.y);
      vec3 gradient=mix(vec3(${horizon.join(',')}),vec3(0.32,0.57,0.75),height);
      float glow=pow(max(0.0,dot(direction,vec3(-0.43,0.52,0.74))),12.0);
      gl_FragColor=vec4(gradient+glow*vec3(0.105,0.075,0.035),1.0);
    }`;
  const colorVertex=`
    attribute vec3 position;
    attribute vec4 color;
    uniform mat4 matrix;
    varying mediump vec4 tint;
    varying mediump float depth;
    varying mediump vec3 world;
    void main(){
      tint=color;
      gl_Position=matrix*vec4(position,1.0);
      depth=gl_Position.w;
      world=position;
    }`;
  const materialVertex=`
    attribute vec3 position;
    attribute vec2 uv;
    uniform mat4 matrix;
    varying mediump vec2 tex;
    varying mediump float depth;
    varying mediump vec3 world;
    void main(){
      tex=uv;
      gl_Position=matrix*vec4(position,1.0);
      depth=gl_Position.w;
      world=position;
    }`;
  const fog=`vec3 distanceTint(vec3 base, float z){
    return mix(base, vec3(${horizon.join(',')}), smoothstep(78.0, 257.0, z));
  }`;
  const colorFragment=`
    precision mediump float;
    varying mediump vec4 tint;
    varying mediump float depth;
    varying mediump vec3 world;
    ${fog}
    ${lighting}
    // Opaque furniture flagged with alpha 0.995 stands indoors and always takes the shade light.
    void main(){bool indoor=tint.a>0.99&&tint.a<0.999;vec3 lit=indoor?tint.rgb*vec3(0.63,0.70,0.79):daylight(tint.rgb,world);gl_FragColor=vec4(distanceTint(lit,depth),indoor?1.0:tint.a);}`;
  const materialFragment=`
    precision mediump float;
    uniform sampler2D image;
    uniform bool mirrorBack;
    uniform bool cutout;
    uniform bool vehicle;
    uniform vec3 materialTint;
    uniform float variation;
    varying mediump vec2 tex;
    varying mediump float depth;
    varying mediump vec3 world;
    ${fog}
    ${lighting}
    float grain(vec2 point) {
      vec3 p = fract(vec3(point.xyx) * 0.1031);
      p += dot(p,p.yzx + 13.71);
      return fract((p.x + p.y) * p.z);
    }
    float patch(vec2 point) {
      vec2 grid=floor(point);
      vec2 fraction=smoothstep(vec2(0.0),vec2(1.0),fract(point));
      return mix(mix(grain(grid),grain(grid+vec2(1.0,0.0)),fraction.x),
        mix(grain(grid+vec2(0.0,1.0)),grain(grid+1.0),fraction.x),fraction.y);
    }
    void main(){
      vec2 t=vec2(mirrorBack && !gl_FrontFacing ? 1.0-tex.x : tex.x,tex.y);
      vec4 pixel=texture2D(image,t);
      if(pixel.a < ((cutout || vehicle) ? 0.40 : 0.02)) discard;
      float broad=1.0;
      if (variation > 0.0) {
        broad += variation * (1.32 * patch(world.xz*.12) + 0.68 * patch(world.xz*.37) - 1.0);
      }
      vec3 tint = materialTint;
      if (vehicle) {
        // The atlas stores coverage below 0.4 and a paint-selection mask above 145/255.
        // Bright specular reflections retain their colour across different paint finishes.
        float paint = clamp((pixel.a * 255.0 - 145.0) / 110.0, 0.0, 1.0);
        float highlight = smoothstep(0.64, 0.98, max(pixel.r, max(pixel.g, pixel.b)));
        tint = mix(vec3(1.0), materialTint, paint * (1.0 - 0.58 * highlight));
      }
      vec3 color=daylight(pixel.rgb*tint*broad,world);
      gl_FragColor=vec4(distanceTint(color,depth),vehicle ? 1.0 : pixel.a);
    }`;

  // Floor plan window opened with Tab, styled after Windows 11 (Mica surface, rounded corners,
  // caption buttons). Built lazily from safe DOM nodes; the drawing is a 2D canvas.
  const pixelsPerMetre = 96 / .0254;
  const decimal = (value, digits = 2) => Number(value).toLocaleString('de-AT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  function createFloorPlan({ doc, win, scene, host, getPlayer, onClose }) {
    const state = { area: 'shop', grid: true, building: true, furniture: true, labels: true };
    const off = [];
    let shell = null, frame = null, canvas = null, ctx = null, info = null, summary = null, clock = null, scaleInput = null;
    let timer = 0, selected = null, view = null, drag = null, fitted = false, data = null;
    const on = (target, type, fn, options) => { target.addEventListener(type, fn, options); off.push(() => target.removeEventListener(type, fn, options)); };
    const el = (tag, className, text) => {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };
    const button = (text, className, label) => {
      const node = el('button', 'w11-button' + (className ? ' ' + className : ''), text);
      node.type = 'button';
      if (label) { node.title = label; node.setAttribute('aria-label', label); }
      return node;
    };
    function field(label, choices, value, change) {
      const wrap = el('label', 'w11-field'), input = el('select', 'w11-select');
      for (const [key, text] of choices) { const option = el('option', '', text); option.value = key; input.append(option); }
      input.value = value;
      on(input, 'change', () => change(input.value));
      wrap.append(el('span', 'w11-field-label', label), input);
      return { wrap, input };
    }
    function toggle(label, key) {
      const wrap = el('label', 'w11-check'), input = el('input');
      input.type = 'checkbox';
      input.checked = state[key];
      on(input, 'change', () => { state[key] = input.checked; draw(); });
      wrap.append(input, el('span', '', label));
      return wrap;
    }
    function build() {
      shell = el('div', 'w11-plan-overlay');
      frame = el('div', 'w11-window');
      frame.setAttribute('role', 'dialog');
      frame.setAttribute('aria-modal', 'true');
      frame.setAttribute('aria-label', 'Grundriss Filiale 18');
      const title = el('div', 'w11-titlebar'), captions = el('div', 'w11-captions');
      const icon = el('span', 'w11-app-icon');
      icon.setAttribute('aria-hidden', 'true');
      const minimize = button('', 'w11-caption w11-minimize', 'Minimieren');
      const maximize = button('', 'w11-caption w11-maximize', 'Maximieren');
      const close = button('', 'w11-caption w11-close', 'Schließen');
      captions.append(minimize, maximize, close);
      title.append(icon, el('span', 'w11-title', 'Grundriss – Filiale 18' + placeSuffix), captions);
      on(minimize, 'click', hide);
      on(close, 'click', hide);
      const toggleSize = () => {
        const big = frame.classList.toggle('w11-maximized');
        maximize.setAttribute('aria-label', big ? 'Wiederherstellen' : 'Maximieren');
        maximize.title = big ? 'Wiederherstellen' : 'Maximieren';
        win.requestAnimationFrame(() => { fit(); });
      };
      on(maximize, 'click', toggleSize);
      on(title, 'dblclick', event => { if (!event.target.closest('button')) toggleSize(); });

      const commands = el('div', 'w11-commandbar');
      const area = field('Bereich', [['shop', 'Filiale 18'], ['building', 'Gesamtgebäude']], state.area, value => { state.area = value; fit(); });
      const scale = field('Planmaßstab', [['fit', 'Einpassen'], ['50', '1:50'], ['100', '1:100'], ['200', '1:200'], ['500', '1:500']], 'fit',
        value => { if (value === 'fit') fit(); else { view.scale = pixelsPerMetre / Number(value); draw(); } });
      scaleInput = scale.input;
      const fitButton = button('Einpassen'), centre = button('Auf meinen Standort'), full = button('Vollbild');
      on(fitButton, 'click', fit);
      on(centre, 'click', () => { const p = getPlayer(); view.cx = p.x; view.cz = p.z; draw(); });
      on(full, 'click', () => {
        if (doc.fullscreenElement === shell) doc.exitFullscreen?.();
        else shell.requestFullscreen?.()?.catch?.(() => {});
      });
      commands.append(area.wrap, scale.wrap, el('span', 'w11-divider'), fitButton, centre, full);
      const layers = el('div', 'w11-commandbar w11-layers');
      const floors = el('div', 'w11-segmented'), ground = button('EG', 'w11-segment', 'Erdgeschoss');
      ground.setAttribute('aria-pressed', 'true');
      floors.append(ground);
      layers.append(el('span', 'w11-field-label', 'Stockwerk'), floors, el('span', 'w11-divider'), el('span', 'w11-field-label', 'Anzeigen'),
        toggle('Gesamtgebäude', 'building'), toggle('Raster', 'grid'), toggle('Einrichtung', 'furniture'), toggle('Beschriftung', 'labels'));

      const body = el('div', 'w11-body'), main = el('div', 'w11-main');
      const stage = el('div', 'w11-card w11-stage');
      canvas = el('canvas', 'w11-plan-canvas');
      canvas.tabIndex = 0;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'Grundriss des Erdgeschosses der Filiale 18 mit Einrichtung und Standort');
      stage.append(canvas);
      const legendCard = el('div', 'w11-card w11-legend-card'), legend = el('div', 'w11-legend');
      for (const [kind, text] of [['wall', 'Außenwand'], ['partition', 'Trennwand ORION'], ['glass', 'Glasfront'], ['door', 'Tür mit Aufschlag'],
        ['curtain', 'Vorhang'], ['wet', 'WC und Waschbecken'], ['stair', 'Stiege abwärts'], ['sales', 'Lochwand mit Ware'], ['deck', 'Metallablage 15 cm'], ['furniture', 'Einrichtung'], ['movable', 'verschiebbar (E)'], ['you', 'Standort']]) {
        const item = el('span', 'w11-legend-item');
        item.append(el('i', 'w11-swatch w11-swatch-' + kind), doc.createTextNode(text));
        legend.append(item);
      }
      summary = el('p', 'w11-summary');
      legendCard.append(legend, el('p', 'w11-hint', 'Einrichtung anklicken · Mausrad zoomt · Ziehen verschiebt · Pfeiltasten verschieben · + und − zoomen'), summary);
      main.append(stage, legendCard);
      info = el('aside', 'w11-card w11-info');
      info.setAttribute('aria-live', 'polite');
      body.append(main, info);
      const status = el('div', 'w11-statusbar');
      clock = el('span', 'w11-clock');
      status.append(el('span', '', 'Tab oder Esc schließt den Grundriss'), clock);
      frame.append(title, commands, layers, body, status);
      shell.append(frame);
      ctx = canvas.getContext('2d');

      on(shell, 'keydown', event => {
        if (event.key === 'Escape' || (event.key === 'Tab' && !event.shiftKey)) { event.preventDefault(); event.stopPropagation(); hide(); }
      });
      on(shell, 'pointerdown', event => { if (event.target === shell) hide(); });
      on(canvas, 'wheel', event => {
        event.preventDefault();
        const r = canvas.getBoundingClientRect(), before = toWorld(event.clientX - r.left, event.clientY - r.top);
        view.scale = Math.max(2, Math.min(400, view.scale * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .002)));
        const after = toWorld(event.clientX - r.left, event.clientY - r.top);
        view.cx += before[0] - after[0];
        view.cz += before[1] - after[1];
        scaleInput.value = 'fit';
        draw();
      }, { passive: false });
      on(canvas, 'pointerdown', event => {
        if (event.button !== 0) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
        canvas.setPointerCapture?.(event.pointerId);
        canvas.focus({ preventScroll: true });
      });
      on(canvas, 'pointermove', event => {
        if (!drag || drag.id !== event.pointerId) return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        drag.moved += Math.hypot(dx, dy);
        view.cx -= dx / view.scale;
        view.cz -= dy / view.scale;
        drag.x = event.clientX;
        drag.y = event.clientY;
        draw();
      });
      on(canvas, 'pointerup', event => {
        if (!drag || drag.id !== event.pointerId) return;
        const click = drag.moved < 4;
        drag = null;
        if (!click) return;
        const r = canvas.getBoundingClientRect(), [x, z] = toWorld(event.clientX - r.left, event.clientY - r.top);
        const hits = data.items.filter(item => x >= item.minX && x <= item.maxX && z >= item.minZ && z <= item.maxZ);
        selected = hits.sort((a, b) => a.width * a.depth - b.width * b.depth)[0]?.id ?? null;
        draw();
      });
      on(canvas, 'pointercancel', () => { drag = null; });
      on(canvas, 'keydown', event => {
        const step = 40 / view.scale;
        const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (moves[event.key]) { view.cx += moves[event.key][0]; view.cz += moves[event.key][1]; }
        else if (event.key === '+' || event.key === '=') view.scale = Math.min(400, view.scale * 1.2);
        else if (event.key === '-') view.scale = Math.max(2, view.scale / 1.2);
        else return;
        event.preventDefault();
        draw();
      });
      on(win, 'resize', () => { if (shell?.isConnected) draw(); });
    }
    function toWorld(px, py) {
      const r = canvas.getBoundingClientRect();
      return [view.cx + (px - r.width / 2) / view.scale, view.cz + (py - r.height / 2) / view.scale];
    }
    function bounds() {
      data = Scene.floorPlan(scene);
      const points = state.area === 'building' ? data.building : [...data.footprint, [42.2, 4.4], [42.2, data.shopEnd + .4]];
      const xs = points.map(p => p[0]), zs = points.map(p => p[1]);
      return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
    }
    function fit() {
      if (!canvas) return;
      const r = canvas.getBoundingClientRect(), [x0, z0, x1, z1] = bounds();
      view = { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, scale: Math.max(2, Math.min((r.width - 70) / (x1 - x0), (r.height - 70) / (z1 - z0))) };
      if (scaleInput) scaleInput.value = 'fit';
      draw();
    }
    function palette() {
      const dark = shell?.dataset.theme === 'dark';
      return dark ? {
        paper: '#1f1f1f', grid: '#2c2c2c', gridStrong: '#3a3a3a', neighbor: '#2a2a2a', neighborLine: '#555', floor: '#2b2b2b',
        wall: '#e6e6e6', partition: '#9a9a9a', glass: '#60cdff', door: '#d0d0d0', curtain: '#c8a27a', furniture: '#3a3a3a',
        furnitureLine: '#8a8a8a', movable: '#1c3b55', movableLine: '#60cdff', text: '#f3f3f3', muted: '#a8a8a8', accent: '#60cdff',
        wet: '#23303a', stair: '#333333', fixture: '#f3f3f3', fixtureLine: '#9fb3c2',
        deck: '#4a5056', deckLine: '#b9c1c8', peg: '#c8b48a', salesWall: '#bdbdbd',
      } : {
        paper: '#fbfbfb', grid: '#efefef', gridStrong: '#e0e0e0', neighbor: '#efefee', neighborLine: '#b8b8b8', floor: '#ffffff',
        wall: '#1b1b1b', partition: '#5f6368', glass: '#0078d4', door: '#3b3b3b', curtain: '#9b7653', furniture: '#ececec',
        furnitureLine: '#6b6b6b', movable: '#deecf9', movableLine: '#005fb8', text: '#1b1b1b', muted: '#616161', accent: '#005fb8',
        wet: '#eef4f8', stair: '#f1f1f1', fixture: '#ffffff', fixtureLine: '#4a6274',
        deck: '#dfe3e6', deckLine: '#7d868e', peg: '#a88a55', salesWall: '#444a4f',
      };
    }
    function draw() {
      if (!ctx || !view) return;
      data = Scene.floorPlan(scene);
      const r = canvas.getBoundingClientRect(), ratio = win.devicePixelRatio || 1;
      const W = Math.max(1, r.width), H = Math.max(1, r.height);
      if (canvas.width !== Math.round(W * ratio) || canvas.height !== Math.round(H * ratio)) {
        canvas.width = Math.round(W * ratio);
        canvas.height = Math.round(H * ratio);
      }
      const c = palette(), s = view.scale, font = '"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif';
      const P = ([x, z]) => [(x - view.cx) * s + W / 2, (z - view.cz) * s + H / 2];
      const path = polygon => { ctx.beginPath(); polygon.forEach((point, i) => ctx[i ? 'lineTo' : 'moveTo'](...P(point))); ctx.closePath(); };
      const line = (a, b, color, width, dash = []) => {
        ctx.beginPath(); ctx.setLineDash(dash); ctx.strokeStyle = color; ctx.lineWidth = width;
        ctx.moveTo(...P(a)); ctx.lineTo(...P(b)); ctx.stroke(); ctx.setLineDash([]);
      };
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.fillStyle = c.paper;
      ctx.fillRect(0, 0, W, H);
      if (state.grid) {
        const step = s > 14 ? 1 : 5, [x0, z0] = toWorld(0, 0), [x1, z1] = toWorld(W, H);
        for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) line([x, z0], [x, z1], x % 5 ? c.grid : c.gridStrong, 1);
        for (let z = Math.floor(z0 / step) * step; z <= z1; z += step) line([x0, z], [x1, z], z % 5 ? c.grid : c.gridStrong, 1);
      }
      if (state.building) {
        path(data.neighbor); ctx.fillStyle = c.neighbor; ctx.fill(); ctx.strokeStyle = c.neighborLine; ctx.lineWidth = 1; ctx.stroke();
      }
      path(data.footprint); ctx.fillStyle = c.floor; ctx.fill();
      const wall = Math.max(2, .24 * s);
      ctx.lineJoin = 'miter';
      path(data.footprint); ctx.strokeStyle = c.wall; ctx.lineWidth = wall; ctx.stroke();
      line(...data.partition, c.partition, wall);
      // Openings: glass front with sliding door, staff door with its swing.
      const [g0, g1] = data.glass;
      line([40, g0[1]], [40, g1[1]], c.floor, wall + 2);
      line([g0[0], g0[1]], [40, g0[1]], c.wall, wall * .7);
      line([g1[0], g1[1]], [40, g1[1]], c.wall, wall * .7);
      for (const offset of [-.03, .03]) line([g0[0] + offset, g0[1]], [g1[0] + offset, g1[1]], c.glass, Math.max(1.2, .025 * s));
      const half = data.entrance.width / 2, ez = data.entrance.center[1];
      line([g0[0] - .08, ez - half], [g0[0] - .08, ez + .1], c.glass, Math.max(2, .05 * s));
      line([g0[0] + .08, ez - .1], [g0[0] + .08, ez + half], c.glass, Math.max(2, .05 * s));
      const door = data.staffDoor, [hx, hz] = door.hinge;
      line([hx - door.clear + .055 * 2, hz], [hx, hz], c.floor, wall + 2);
      const angle = door.open ? Math.PI / 2 : 0;
      line([hx, hz], [hx - door.width * Math.cos(angle), hz - door.width * Math.sin(angle)], c.door, Math.max(1.5, .05 * s));
      ctx.beginPath(); ctx.setLineDash([4, 3]); ctx.strokeStyle = c.door; ctx.lineWidth = 1;
      ctx.arc(...P([hx, hz]), door.width * s, Math.PI, Math.PI * 1.5); ctx.stroke(); ctx.setLineDash([]);
      // WC block and cellar stair: wet rooms, stair treads, walls, door swings and sanitary fixtures.
      for (const room of data.rooms) {
        const [rx, ry] = P([room.minX, room.minZ]);
        ctx.fillStyle = room.wet ? c.wet : c.stair;
        ctx.fillRect(rx, ry, (room.maxX - room.minX) * s, (room.maxZ - room.minZ) * s);
      }
      const st = data.stairs;
      // Treads beyond the new south wall run on underneath it and are drawn dashed.
      for (const z of st.treads) line([st.minX, z], [st.maxX, z], c.furnitureLine, 1, z > st.end ? [3, 3] : []);
      const hidden = st.treads.filter(z => z > st.end);
      if (hidden.length) {
        for (const x of [st.minX, st.maxX]) line([x, st.end], [x, hidden[hidden.length - 1]], c.furnitureLine, 1, [3, 3]);
      }
      const mid = (st.minX + st.maxX) / 2, arrowTip = Math.min(st.treads[st.treads.length - 1], st.end - .2);
      line([mid, st.head + .15], [mid, arrowTip - .1], c.text, Math.max(1.2, .03 * s));
      {
        const [ax, ay] = P([mid, arrowTip]), head = Math.max(5, .18 * s);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax - head * .6, ay - head); ctx.lineTo(ax + head * .6, ay - head); ctx.closePath();
        ctx.fillStyle = c.text; ctx.fill();
        const [bx, by] = P([mid, st.head + .1]);
        ctx.beginPath(); ctx.arc(bx, by, Math.max(2.5, .06 * s), 0, Math.PI * 2); ctx.fill();
      }
      ctx.lineCap = 'butt';
      for (const piece of data.walls) line(piece.from, piece.to, c.wall, Math.max(2, piece.thickness * s));
      for (const item of data.doors) {
        const [px0, pz0] = item.hinge, angle = item.open ? Math.PI / 2 : 0;
        const tip = [px0 + item.width * (item.closed[0] * Math.cos(angle) + item.opens[0] * Math.sin(angle)),
          pz0 + item.width * (item.closed[1] * Math.cos(angle) + item.opens[1] * Math.sin(angle))];
        line(item.hinge, tip, c.door, Math.max(1.5, .05 * s));
        const from = Math.atan2(item.closed[1], item.closed[0]), to = Math.atan2(item.opens[1], item.opens[0]);
        const turn = item.closed[0] * item.opens[1] - item.closed[1] * item.opens[0];
        ctx.beginPath(); ctx.setLineDash([4, 3]); ctx.strokeStyle = c.door; ctx.lineWidth = 1;
        ctx.arc(...P(item.hinge), item.width * s, from, to, turn < 0); ctx.stroke(); ctx.setLineDash([]);
      }
      for (const fixture of data.fixtures) {
        const [fx, fy] = P([fixture.minX, fixture.minZ]), fw = (fixture.maxX - fixture.minX) * s, fh = (fixture.maxZ - fixture.minZ) * s;
        ctx.fillStyle = c.fixture; ctx.strokeStyle = c.fixtureLine; ctx.lineWidth = 1.2;
        const wallSide = fixture.facing < 0 ? fy + fh : fy, dir = fixture.facing < 0 ? -1 : 1;
        if (fixture.type === 'toilet') {
          const tank = fh * .28;
          ctx.beginPath(); ctx.rect(fx, dir > 0 ? wallSide : wallSide - tank, fw, tank); ctx.fill(); ctx.stroke();
          ctx.beginPath(); ctx.ellipse(fx + fw / 2, wallSide + dir * (tank + (fh - tank) * .5), fw * .42, (fh - tank) * .5, 0, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();
        } else {
          ctx.beginPath(); ctx.roundRect ? ctx.roundRect(fx, fy, fw, fh, Math.min(4, fw / 5)) : ctx.rect(fx, fy, fw, fh); ctx.fill(); ctx.stroke();
          ctx.beginPath(); ctx.ellipse(fx + fw / 2, fy + fh / 2 + dir * fh * .06, fw * .32, fh * .3, 0, 0, Math.PI * 2); ctx.stroke();
        }
      }
      // Curtain as a wavy line.
      const [c0, c1] = data.curtain;
      ctx.beginPath(); ctx.strokeStyle = c.curtain; ctx.lineWidth = Math.max(1.5, .04 * s);
      for (let t = 0; t <= 1.0001; t += .01) {
        const x = c0[0] + (c1[0] - c0[0]) * t, z = c0[1] + Math.sin(t * Math.PI * 16) * .05;
        ctx[t ? 'lineTo' : 'moveTo'](...P([x, z]));
      }
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (state.labels) {
        ctx.fillStyle = c.muted;
        ctx.font = '600 ' + Math.max(11, Math.min(18, s * .5)) + 'px ' + font;
        ctx.fillText('Verkauf · ' + decimal(data.area) + ' m²', ...P([30.6, 2.7]));
        ctx.fillText('Fotowelt', ...P([34.2, 7.3]));
        ctx.font = Math.max(10, Math.min(13, s * .32)) + 'px ' + font;
        ctx.fillText('Lager', ...P([16.7, 1.1]));
        for (const room of data.rooms) {
          const width = (room.maxX - room.minX) * s, height = (room.maxZ - room.minZ) * s;
          if (Math.min(width, height) < 26) continue;
          // Small rooms: label sized to the room, placed in the free half away from the fixture; area only when it fits.
          const stair = room.name === 'Kellerstiege', along = stair && height > width * 1.6 ? height : width;
          const size = Math.max(9, Math.min(13, along / 7)), roomy = along > size * 7.5;
          const fixture = data.fixtures.find(item => item.minX >= room.minX - 1e-6 && item.maxX <= room.maxX + 1e-6 &&
            item.minZ >= room.minZ - 1e-6 && item.maxZ <= room.maxZ + 1e-6);
          const freeZ = fixture ? ((fixture.minZ + fixture.maxZ) / 2 < (room.minZ + room.maxZ) / 2
            ? (fixture.maxZ + room.maxZ) / 2 : (room.minZ + fixture.minZ) / 2) : (room.minZ + room.maxZ) / 2;
          ctx.save();
          ctx.translate(...P([(room.minX + room.maxX) / 2, stair ? (room.minZ + room.maxZ) / 2 : freeZ]));
          if (stair && height > width * 1.6) ctx.rotate(-Math.PI / 2);
          ctx.font = '600 ' + size + 'px ' + font;
          ctx.fillStyle = c.text;
          ctx.fillText(room.name, 0, roomy ? -size * .55 : 0, along - 6);
          if (roomy) {
            ctx.font = size + 'px ' + font;
            ctx.fillStyle = c.muted;
            ctx.fillText(decimal(room.area) + ' m²', 0, size * .65, along - 6);
          }
          ctx.restore();
        }
        if (state.building) ctx.fillText('ORION und weitere Mieter', ...P([20, 20]));
      }
      if (state.furniture) {
        // Sales partition: silver base deck in front, the wall core and its pegboard face towards the hardware area.
        const sw = data.salesWall, swHalf = sw.thickness / 2;
        for (const [a, b] of sw.decks) {
          const [dx, dy] = P([a, sw.z - swHalf - sw.deckDepth]), dw = (b - a) * s, dh = sw.deckDepth * s;
          ctx.fillStyle = c.deck; ctx.fillRect(dx, dy, dw, dh);
          ctx.strokeStyle = c.deckLine; ctx.lineWidth = 1; ctx.strokeRect(dx + .5, dy + .5, dw - 1, dh - 1);
          ctx.save(); ctx.beginPath(); ctx.rect(dx, dy, dw, dh); ctx.clip();
          ctx.globalAlpha = .45;
          for (let x = dx - dh; x < dx + dw; x += Math.max(5, .14 * s)) { ctx.beginPath(); ctx.moveTo(x, dy + dh); ctx.lineTo(x + dh, dy); ctx.stroke(); }
          ctx.restore();
        }
        for (const [a, b] of sw.segments) {
          line([a, sw.z], [b, sw.z], c.salesWall, Math.max(2, sw.thickness * s));
          const pz = sw.z - swHalf + .025;
          line([a + .04, pz], [b - .04, pz], c.peg, Math.max(1.5, .05 * s), [1.5, Math.max(2, .06 * s)]);
        }
        for (const item of data.items) {
          if (item.kind === 'sales-wall' || item.kind === 'base-deck') {
            if (item.id !== selected) continue;
          }
          const [x0, y0] = P([item.minX, item.minZ]), w = (item.maxX - item.minX) * s, h = (item.maxZ - item.minZ) * s;
          const chosen = item.id === selected;
          ctx.fillStyle = chosen ? (c.accent + '55') : item.movable ? c.movable : c.furniture;
          ctx.strokeStyle = chosen ? c.accent : item.movable ? c.movableLine : c.furnitureLine;
          ctx.lineWidth = chosen ? 2.5 : 1;
          ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x0, y0, w, h, Math.min(4, w / 4, h / 4)) : ctx.rect(x0, y0, w, h);
          ctx.fill(); ctx.stroke();
          if (state.labels && Math.max(w, h) > 46) {
            ctx.save();
            ctx.translate(x0 + w / 2, y0 + h / 2);
            if (h > w * 1.6) ctx.rotate(-Math.PI / 2);
            ctx.fillStyle = c.text;
            ctx.font = '600 ' + Math.max(10, Math.min(13, s * .28)) + 'px ' + font;
            ctx.fillText(item.name.replace('Canon imagePROGRAF ', ''), 0, 0, Math.max(w, h) - 6);
            ctx.restore();
          }
        }
      }
      // Standpoint with viewing direction.
      const player = getPlayer(), [px, py] = P([player.x, player.z]), fx = -Math.sin(player.yaw), fz = -Math.cos(player.yaw);
      ctx.beginPath(); ctx.moveTo(px, py);
      for (const turn of [-.45, .45]) {
        const c2 = Math.cos(turn), s2 = Math.sin(turn);
        ctx.lineTo(px + (fx * c2 - fz * s2) * 34, py + (fx * s2 + fz * c2) * 34);
      }
      ctx.closePath(); ctx.fillStyle = 'rgba(196,43,28,.18)'; ctx.fill();
      ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.fillStyle = '#c42b1c'; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      // North arrow and scale bar.
      ctx.fillStyle = c.text; ctx.font = '600 12px ' + font;
      ctx.fillText('N', W - 30, 20);
      ctx.beginPath(); ctx.moveTo(W - 30, 30); ctx.lineTo(W - 37, 50); ctx.lineTo(W - 30, 45); ctx.lineTo(W - 23, 50); ctx.closePath(); ctx.fill();
      const nice = [1, 2, 5, 10, 20, 50].find(length => length * s >= 70) ?? 50, barW = nice * s;
      ctx.fillStyle = c.paper + 'dd'; ctx.fillRect(W - barW - 34, H - 42, barW + 24, 30);
      ctx.fillStyle = c.text; ctx.fillRect(W - barW - 22, H - 22, barW, 4);
      ctx.font = '11px ' + font; ctx.textAlign = 'left';
      ctx.fillText('1:' + Math.round(pixelsPerMetre / s), W - barW - 22, H - 32);
      ctx.textAlign = 'right'; ctx.fillText(nice + ' m', W - 22, H - 32);
      describe(player);
    }
    function describe(player) {
      const items = data.items, chosen = items.find(item => item.id === selected);
      summary.textContent = 'Erdgeschoss: ' + decimal(data.area) + ' m² Filialfläche (Außenmaß) · ' + items.length + ' Einrichtungsgegenstände · lichte Höhe ' + decimal(data.ceiling) + ' m';
      const list = entries => { const ul = el('ul', 'w11-list'); for (const text of entries) ul.append(el('li', '', text)); return ul; };
      const nodes = [el('h2', 'w11-info-title', 'Erdgeschoss'), el('p', 'w11-info-subtitle', 'Filiale 18' + placeSuffix + ' · ca. 1 m unter der Straße'),
        list([
          'Filialfläche ' + decimal(data.area) + ' m² (Außenmaß)',
          'Eingang: ' + data.entrance.type + ' ' + decimal(data.entrance.width) + ' m in der Glasfront',
          'Personaltür ' + decimal(data.staffDoor.clear) + ' m · ' + (data.staffDoor.open ? 'offen' : 'geschlossen'),
          'WC-Anlage: 2 WCs, 2 Vorräume mit Waschbecken · Kellerstiege mit ' + (data.stairs.treads.length - 1) + ' Stufen',
          'Türen offen: ' + (data.doors.filter(item => item.open).map(item => item.name).join(', ') || 'keine'),
          'Standort: ' + decimal(player.x, 1) + ' m Ost · ' + decimal(player.z, 1) + ' m Süd',
        ])];
      if (chosen) {
        nodes.push(el('h3', 'w11-info-heading', chosen.name), list([
          'Größe ' + decimal(chosen.width) + ' × ' + decimal(chosen.depth) + ' m',
          'Lage ' + decimal(chosen.minX, 1) + ' m Ost · ' + decimal(chosen.minZ, 1) + ' m Süd',
          chosen.movable ? 'Mit E verschiebbar · Position wird im Browser gespeichert' : 'Fest aufgestellt',
        ]));
      } else {
        nodes.push(el('p', 'w11-info-hint', 'Einrichtung im Plan anklicken, um Größe und Lage zu sehen.'));
      }
      info.replaceChildren(...nodes);
    }
    function tick() {
      if (clock) clock.textContent = new Date().toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });
    }
    function show() {
      if (!shell) build();
      const theme = host.closest?.('[data-page-theme]')?.getAttribute('data-page-theme');
      shell.dataset.theme = theme === 'dark' ? 'dark' : 'light';
      (doc.fullscreenElement || doc.body).append(shell);
      tick();
      timer = win.setInterval(tick, 15000);
      if (!fitted) { fitted = true; fit(); } else draw();
      canvas.focus({ preventScroll: true });
    }
    function hide() {
      if (!shell?.isConnected) return;
      if (doc.fullscreenElement === shell) doc.exitFullscreen?.();
      shell.remove();
      win.clearInterval(timer);
      drag = null;
      onClose?.();
    }
    return {
      get open() { return !!shell?.isConnected; },
      show, hide,
      toggle() { if (shell?.isConnected) hide(); else show(); },
      destroy() { hide(); for (const stop of off) stop(); off.length = 0; shell = null; },
    };
  }

  // What the E key would do right now, for the on-screen prompt; key is null while a door is still swinging.
  function interactionPrompt({ door = null, waiting = false, carried = null, nearby = null, names = {} } = {}) {
    if (carried) return { key: 'E', text: (names[carried.kind] || 'Möbel') + ' abstellen' };
    if (nearby) return { key: 'E', text: (names[nearby.kind] || 'Möbel') + ' verschieben' };
    if (!door) return null;
    if (door.moving) {
      if (waiting) return { key: null, text: door.name + ' braucht Platz zum Schwenken' };
      return { key: null, text: door.name + (door.opening ? ' öffnet …' : ' schließt …') };
    }
    return { key: 'E', text: door.name + (door.opening ? ' schließen' : ' öffnen') };
  }

  // Branch and company names belong to the installation and come from the page.
  let placeSuffix = '';
  function mount(root, names = {}){
    placeSuffix = names.street ? ' · ' + names.street : '';
    const company = Materials.setCompany(names.company);
    MapView?.setNames({ street: names.street, company: names.company ? company : '' });
    const canvas=root.querySelector('canvas'),status=root.querySelector('[data-webgl-status]'),fallback=root.querySelector('[data-webgl-fallback]');
    const stage=root.querySelector('.branch-webgl-stage'),dot=root.querySelector('[data-webgl-crosshair]'),mapNode=root.querySelector('[data-webgl-map]');
    const doc=root.ownerDocument,win=doc.defaultView,scene=Scene.create();
    const doors = scene.doors;
    // Pushed stands, plotters and the staff door are remembered in this browser.
    const layoutKey = 'grabenplaner:branch-webgl:fil18-layout';
    function readLayout() { try { return JSON.parse(win.localStorage?.getItem(layoutKey) || 'null'); } catch { return null; } }
    function saveLayout() { try { win.localStorage?.setItem(layoutKey, JSON.stringify(Scene.layoutSnapshot(scene))); } catch { /* storage unavailable */ } }
    Scene.applyLayout(scene, readLayout());
    const movableParts = [], doorParts = [], movableNames = { 'customer-stand': 'Werbeständer', plotter: 'Plotter', 'magazine-rack': 'Prospektständer' };
    let hinted = null;
    let carried = null;
    const floorPlan = createFloorPlan({ doc, win, scene, host: root, getPlayer: () => player,
      onClose: () => { if (active) { canvas.focus({ preventScroll: true }); announce('Grundriss geschlossen'); schedule(); } } });
    // On-screen E prompt: built with createElement and textContent only, mirrored for screen readers by the status line.
    const prompt = stage && doc.createElement ? doc.createElement('div') : null;
    const promptKey = prompt ? doc.createElement('kbd') : null, promptText = prompt ? doc.createElement('span') : null;
    if (prompt) {
      prompt.className = 'branch-webgl-prompt';
      prompt.setAttribute('aria-hidden', 'true');
      prompt.hidden = true;
      promptKey.textContent = 'E';
      prompt.append(promptKey, promptText);
      stage.append(prompt);
    }
    let promptShown = '';
    function showPrompt(next) {
      if (!prompt) return;
      const id = next ? (next.key || '') + '|' + next.text : '';
      if (id === promptShown) return;
      promptShown = id;
      prompt.hidden = !next;
      if (!next) return;
      promptKey.hidden = !next.key;
      prompt.classList.toggle('is-waiting', !next.key);
      promptText.textContent = next.text;
    }
    let active=false,destroyed=false,gl=null,colorProgram=null,textureProgram=null,skyProgram=null,frame=0,last=0,drag=null,lost=false,mode='overview',camera=initialCamera(),target=initialTarget(),player=Scene.spawn(),mapWorkspace=null;
    let draggedCanvas = false;
    const keys=new Set(),disposers=[],buffers=[],textures=[],parts={},labelParts=[],surfaceParts=[];
    const materialTextures = new Map();
    let textureEpoch = 0, shadowTarget = null, shadowDirty = true;
    let anisotropic=null,renderLimit=4096;
    const walking=()=>['KeyW','KeyA','KeyS','KeyD'].some(key=>keys.has(key));
    function listen(object,type,fn,options){object.addEventListener(type,fn,options);disposers.push(()=>object.removeEventListener(type,fn,options));}
    function announce(text){status.textContent=text;}
    function controls(enabled){for(const button of root.querySelectorAll('[data-webgl-action]'))button.disabled=!enabled&&!['map','in','out','fullscreen'].includes(button.dataset.webglAction);}
    function clearInput(){keys.clear();last=0;}
    function freeMouse(){clearInput();if(doc.pointerLockElement===canvas)doc.exitPointerLock();}
    function endDrag(){if(drag&&canvas.hasPointerCapture?.(drag.id))canvas.releasePointerCapture(drag.id);drag=null;}
    function release() {
      textureEpoch++;
      if (gl && !lost) {
        for (const buffer of buffers) gl.deleteBuffer(buffer);
        for (const texture of textures) gl.deleteTexture(texture);
        for (const shader of [colorProgram, textureProgram, skyProgram, shadowTarget?.program]) {
          if (shader) gl.deleteProgram(shader);
        }
        if (shadowTarget) {
          gl.deleteFramebuffer(shadowTarget.framebuffer);
          gl.deleteRenderbuffer(shadowTarget.depth);
        }
      }
      buffers.length = textures.length = labelParts.length = surfaceParts.length = movableParts.length = doorParts.length = 0;
      materialTextures.clear();
      colorProgram = textureProgram = skyProgram = shadowTarget = null;
      shadowDirty = true;
    }
    function program(vertex,fragment){
      const result=gl.createProgram(),shaders=[];try{for(const[type,source]of[[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){const shader=gl.createShader(type);shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error('Shader failed');gl.attachShader(result,shader);}gl.linkProgram(result);if(!gl.getProgramParameter(result,gl.LINK_STATUS))throw Error('Program failed');return result;}catch(error){gl.deleteProgram(result);throw error;}finally{for(const shader of shaders)gl.deleteShader(shader);}
    }
    function upload(vertices,stride,usage=gl.STATIC_DRAW){const buffer=gl.createBuffer();buffers.push(buffer);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,vertices,usage);return {buffer,count:vertices.length/stride};}
    function texture(source, repeat = false, filterOblique = repeat) {
      const value=gl.createTexture();
      textures.push(value);
      gl.bindTexture(gl.TEXTURE_2D,value);
      if (ArrayBuffer.isView(source)) {
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,Materials.size,Materials.size,0,gl.RGBA,gl.UNSIGNED_BYTE,source);
      } else {
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      const wrap=repeat?gl.REPEAT:gl.CLAMP_TO_EDGE;
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,wrap);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,wrap);
      if(filterOblique&&anisotropic) {
        const level=Math.min(8,gl.getParameter(anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
        gl.texParameterf(gl.TEXTURE_2D,anisotropic.TEXTURE_MAX_ANISOTROPY_EXT,level);
      }
      return value;
    }
    function surfaceTexture(material) {
      const descriptor = Materials.surfaces[material], key = descriptor?.asset ?? material;
      if (materialTextures.has(key)) return materialTextures.get(key);
      let value;
      if (descriptor) {
        value = texture(Materials.pixels(material), !descriptor.cutout && !descriptor.vehicle, !descriptor.cutout);
        if (descriptor.asset && typeof win.Image === 'function') {
          const image = new win.Image(), epoch = textureEpoch;
          image.addEventListener('load', () => {
            if (!gl || lost || destroyed || epoch !== textureEpoch) return;
            const sizes = [image.naturalWidth, image.naturalHeight];
            if (sizes.some(size => !size || (size & (size - 1)) !== 0)) return;
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, value);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            gl.generateMipmap(gl.TEXTURE_2D);
            if (descriptor.cutout || descriptor.vehicle) shadowDirty = true;
            schedule();
          }, { once: true });
          image.src = '/assets/branch-webgl/' + descriptor.asset + '.webp';
        }
      } else {
        const paper = doc.createElement('canvas');
        paper.width = paper.height = 512;
        Materials.fineArt(paper.getContext('2d'), material === 'fine-art-mono');
        value = texture(paper);
      }
      materialTextures.set(key, value);
      return value;
    }
    function labelTexture(label){
      const art=Materials.facadeArt[label.theme];
      if(art){
        const painted=doc.createElement('canvas');[painted.width,painted.height]=art.canvas;
        Materials.paintFacadeArt(painted.getContext('2d'),label.theme);
        return texture(painted);
      }
      const surface=doc.createElement('canvas');surface.width=label.vertical?256:1024;surface.height=label.vertical?1024:128;
      const ctx=surface.getContext('2d'),w=surface.width,h=surface.height;
      if(label.theme==='canon'||label.theme==='model'){
        ctx.textAlign='center';
        ctx.textBaseline='middle';
        ctx.fillStyle=label.theme==='canon'?'#f4f4f1':'#dedfdf';
        ctx.font=label.theme==='canon'?'bold 102px Georgia':'bold 76px Arial';
        ctx.fillText(label.text,w/2,h/2,w*.88);
        return texture(surface);
      }
      if(label.theme==='printer-screen'){
        ctx.fillStyle='#173943';ctx.fillRect(0,0,w,h);
        ctx.fillStyle='#6399a5';ctx.fillRect(32,14,960,25);
        ctx.fillStyle='#d2e1df';ctx.fillRect(44,60,214,43);
        ctx.fillStyle='#9ec8c7';
        for(let i=0;i<4;i+=1)ctx.fillRect(334+i*155,76,82,12);
        return texture(surface);
      }
      if (label.theme === 'blue' || label.theme === 'burgundy') {
        ctx.fillStyle = label.theme === 'blue' ? '#194570' : '#682b37';
        ctx.fillRect(0, 0, w, h);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#f4f5f4';
        ctx.font = 'bold 78px Arial';
        ctx.fillText(label.text, w / 2, h / 2, w * .9);
        return texture(surface);
      }
      ctx.fillStyle=label.theme==='red'?'#c6192d':label.theme==='white'?'#f6f5f0':'#171a1c';ctx.fillRect(0,0,w,h);
      ctx.fillStyle=label.theme==='white'?'#111':'#fff';ctx.textAlign='center';ctx.textBaseline='middle';
      if(label.vertical){ctx.translate(w/2,h/2);ctx.rotate(-Math.PI/2);ctx.font='bold 100px Arial';ctx.fillText(label.text,0,0,h-70);}
      else if(label.theme==='brand'){const words=label.text.split('|');ctx.fillStyle='#c6192d';ctx.fillRect(w*.36,0,w*.64,h);ctx.fillStyle='#fff';ctx.font='bold 57px Arial';ctx.fillText(words[0].trim(),w*.18,h/2,w*.33);ctx.fillText((words[1]||'').trim(),w*.68,h/2,w*.60);}
      else{ctx.font='bold 70px Arial';ctx.fillText(label.text,w/2,h/2,w-45);}
      return texture(surface);
    }
    function initialize(){
      try{
        gl=canvas.getContext('webgl',{alpha:false,antialias:true});if(!gl)throw Error('WebGL unavailable');
        anisotropic=gl.getExtension('EXT_texture_filter_anisotropic');
        renderLimit=Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
        colorProgram=program(colorVertex,colorFragment);
        textureProgram=program(materialVertex,materialFragment);
        skyProgram=program(skyVertex,skyFragment);
        parts.sky=upload(new Float32Array([-1,-1,3,-1,-1,3]),2);
        for(const name of['opaque','glass','interiorGlass','shadows'])parts[name]=upload(scene[name],7);
        for(const {material,group,vertices,light,paint} of scene.surfaces) {
          const descriptor = Materials.surfaces[material];
          const tint = (paint ?? descriptor?.tint ?? [1, 1, 1]).map(channel => channel * light);
          surfaceParts.push({...upload(vertices,5),group,descriptor,tint,texture:surfaceTexture(material)});
        }
        const cache=new Map();for(const label of scene.labels){const key=[label.text,label.theme,label.vertical].join('|');if(!cache.has(key))cache.set(key,labelTexture(label));
          const vertices=[],uvs=[[0,1],[1,1],[1,0],[0,0]];for(const i of[0,1,2,0,2,3])vertices.push(...label.points[i],...uvs[i]);labelParts.push({...upload(new Float32Array(vertices),5),texture:cache.get(key)});
        }
        for (const item of scene.movables) {
          const dynamic = (vertices, stride) => ({ ...upload(vertices, stride, gl.DYNAMIC_DRAW), source: vertices });
          const surfaces = item.surfaces.map(part => {
            const descriptor = Materials.surfaces[part.material];
            const tint = (part.paint ?? descriptor?.tint ?? [1, 1, 1]).map(channel => channel * part.light);
            return { ...dynamic(part.vertices, 5), group: part.group, descriptor, tint, texture: surfaceTexture(part.material) };
          });
          const labels = item.labels.map(part => {
            const key = [part.text, part.theme, part.vertical].join('|');
            if (!cache.has(key)) cache.set(key, labelTexture(part));
            return { ...dynamic(part.vertices, 5), texture: cache.get(key) };
          });
          movableParts.push({ item, opaque: dynamic(item.opaque, 7), shadows: dynamic(item.shadows, 7), surfaces, labels });
        }
        // Door leaves and the prints on them turn about their hinges, so they keep their own buffers.
        for (const door of doors) {
          const labels = door.labels.map(part => {
            const key = [part.text, part.theme, part.vertical].join('|');
            if (!cache.has(key)) cache.set(key, labelTexture(part));
            return { ...upload(part.vertices, 5, gl.DYNAMIC_DRAW), source: part.vertices, texture: cache.get(key) };
          });
          doorParts.push({ door, opaque: { ...upload(door.vertices, 7, gl.DYNAMIC_DRAW), source: door.vertices }, labels, waiting: false });
        }
        shadowTarget = createShadowTarget();
        fallback.hidden=true;canvas.hidden=mode==='map';controls(true);if(mode!=='map')announce('Übersicht · Gesamtgebäude 62 × 40 m');return true;
      }catch{release();controls(false);fallback.hidden=mode==='map';canvas.hidden=true;if(mode!=='map')announce('WebGL steht in diesem Browser nicht zur Verfügung. Die Planungsgrundlagen bleiben sichtbar.');return false;}
    }
    function createShadowTarget() {
      const framebuffer = gl.createFramebuffer();
      if (!framebuffer) return null;
      const depth = gl.createRenderbuffer(), map = gl.createTexture(), size = Math.min(1536, renderLimit);
      gl.bindTexture(gl.TEXTURE_2D, map);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (const slot of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, slot, gl.NEAREST);
      for (const slot of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, slot, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, map, 0);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      if (!complete) {
        gl.deleteFramebuffer(framebuffer);
        gl.deleteRenderbuffer(depth);
        gl.deleteTexture(map);
        return null;
      }
      textures.push(map);
      return { framebuffer, depth, map, size, program: program(shadowVertex, shadowFragment) };
    }
    function bakeShadows() {
      if (!shadowDirty || !shadowTarget) return;
      const { framebuffer, size, program } = shadowTarget;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, size, size);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.disable(gl.DITHER);
      gl.depthMask(true);
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, 'image'), 0);
      const position = gl.getAttribLocation(program, 'position'), uv = gl.getAttribLocation(program, 'uv');
      const cutout = gl.getUniformLocation(program, 'cutout');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, surfaceParts[0].texture);
      gl.enableVertexAttribArray(position);
      gl.disableVertexAttribArray(uv);
      gl.vertexAttrib2f(uv, 0, 0);
      gl.uniform1i(cutout, 0);
      for (const part of [parts.opaque, ...doorParts.map(entry => entry.opaque), ...movableParts.map(entry => entry.opaque)]) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 28, 0);
        gl.drawArrays(gl.TRIANGLES, 0, part.count);
      }
      for (const part of surfaceParts) {
        const masked = part.descriptor?.cutout || part.descriptor?.vehicle;
        if (!masked && part.group !== 'shopRoof' && part.group !== 'neighborRoof') continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 20, 0);
        if (masked) {
          gl.enableVertexAttribArray(uv);
          gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 20, 12);
          gl.bindTexture(gl.TEXTURE_2D, part.texture);
        } else {
          gl.disableVertexAttribArray(uv);
        }
        gl.uniform1i(cutout, masked ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, part.count);
      }
      gl.disableVertexAttribArray(uv);
      gl.enable(gl.DITHER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      shadowDirty = false;
    }
    function useShadows(shader, enabled) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, shadowTarget?.map ?? surfaceParts[0].texture);
      gl.uniform1i(gl.getUniformLocation(shader, 'sunMap'), 1);
      gl.uniform1i(gl.getUniformLocation(shader, 'shadowsEnabled'), enabled && shadowTarget ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(shader, 'shadowPixel'), .91 / (shadowTarget?.size ?? 1));
      gl.activeTexture(gl.TEXTURE0);
    }
    function colored(part,matrix,lit=true){
      gl.useProgram(colorProgram);gl.bindBuffer(gl.ARRAY_BUFFER,part.buffer);
      useShadows(colorProgram, lit);
      for(const[name,size,offset]of[['position',3,0],['color',4,12]]){const at=gl.getAttribLocation(colorProgram,name);gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,size,gl.FLOAT,false,28,offset);}
      gl.uniformMatrix4fv(gl.getUniformLocation(colorProgram,'matrix'),false,matrix);gl.drawArrays(gl.TRIANGLES,0,part.count);
    }
    function textured(collection,matrix,mirrorBack){
      gl.useProgram(textureProgram);
      useShadows(textureProgram, !mirrorBack);
      gl.uniformMatrix4fv(gl.getUniformLocation(textureProgram,'matrix'),false,matrix);
      gl.uniform1i(gl.getUniformLocation(textureProgram,'image'),0);
      gl.uniform1i(gl.getUniformLocation(textureProgram,'mirrorBack'),mirrorBack?1:0);
      const cutout = gl.getUniformLocation(textureProgram, 'cutout');
      const vehicle = gl.getUniformLocation(textureProgram, 'vehicle');
      const tint = gl.getUniformLocation(textureProgram, 'materialTint');
      const variation = gl.getUniformLocation(textureProgram, 'variation');
      for(const part of collection){
        gl.uniform1i(cutout, part.descriptor?.cutout ? 1 : 0);
        gl.uniform1i(vehicle, part.descriptor?.vehicle ? 1 : 0);
        gl.uniform3fv(tint, part.tint ?? [1, 1, 1]);
        gl.uniform1f(variation, part.descriptor?.variation ?? 0);
        gl.bindTexture(gl.TEXTURE_2D,part.texture);gl.bindBuffer(gl.ARRAY_BUFFER,part.buffer);
        for(const[name,size,offset]of[['position',3,0],['uv',2,12]]){
          const slot=gl.getAttribLocation(textureProgram,name);
          gl.enableVertexAttribArray(slot);gl.vertexAttribPointer(slot,size,gl.FLOAT,false,20,offset);
        }
        gl.drawArrays(gl.TRIANGLES,0,part.count);
      }
    }
    function drawSky(matrix) {
      // The view-projection rows carry the camera basis with its horizontal
      // and vertical focal lengths. Their scaled inverses give world rays.
      const axis = row => {
        const vector = [matrix[row],matrix[row+4],matrix[row+8]];
        const scale = vector.reduce((length,value)=>length+value*value,0);
        return vector.map(value=>value/scale);
      };
      gl.depthFunc(gl.LEQUAL);
      gl.useProgram(skyProgram);
      gl.bindBuffer(gl.ARRAY_BUFFER,parts.sky.buffer);
      const position=gl.getAttribLocation(skyProgram,'position');
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
      gl.uniform3fv(gl.getUniformLocation(skyProgram,'forward'),[matrix[3],matrix[7],matrix[11]]);
      gl.uniform3fv(gl.getUniformLocation(skyProgram,'screenRight'),axis(0));
      gl.uniform3fv(gl.getUniformLocation(skyProgram,'screenUp'),axis(1));
      gl.drawArrays(gl.TRIANGLES,0,parts.sky.count);
      gl.depthFunc(gl.LESS);
    }
    function draw(at){
      frame=0;if(!active||destroyed||lost||doc.hidden||mode==='map'||!gl||!colorProgram)return;
      const seconds=last?Math.min(.05,(at-last)/1000):.016;
      last=at;
      if(mode==='walk'&&walking()){player=Scene.move(scene,player,(keys.has('KeyD')?1:0)-(keys.has('KeyA')?1:0),(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0),seconds,keys.has('ShiftLeft')||keys.has('ShiftRight'),carried);if(carried)refreshMovable(carried);}
      const airborne = mode === 'walk' && (player.lift > 0 || player.climb > 0);
      if (airborne) player = Scene.fall(player, seconds);
      let doorsMoving = false;
      for (const entry of doorParts) {
        const moved = entry.door.advance(seconds, mode === 'walk' ? player : null);
        entry.waiting = !moved && entry.door.moving;
        if (!moved) continue;
        for (const part of [entry.opaque, ...entry.labels]) {
          gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.source);
        }
        if (entry.door.moving) doorsMoving = true;
        else shadowDirty = true;
      }
      if (mode === 'walk') {
        const door = Scene.reachableDoor(scene, player);
        let hint = null;
        if (door) {
          hint = door.name + (door.opening ? ' schließen' : ' öffnen') + ' · E drücken oder Tür anklicken';
          if (door.moving) {
            hint = door.opening ? door.name + ' öffnet ' + door.swingText + ' …' : door.name + ' schließt …';
            if (doorParts.find(entry => entry.door === door)?.waiting) hint = door.name + ' wartet · Bitte etwas Platz zum Schwenken lassen';
          }
        }
        const nearby = carried ? null : Scene.reachableMovable(scene, player);
        if (carried) hint = movableNames[carried.kind] + ' auf Rollen · gehen schiebt mit · E stellt ab';
        else if (nearby) hint = movableNames[nearby.kind] + ' verschieben · E drücken';
        if (hint) { if (status.textContent !== hint) announce(hint); hinted = hint; }
        else if (hinted) { if (status.textContent === hinted) announce('Ich-Perspektive · WASD gehen'); hinted = null; }
        showPrompt(floorPlan.open ? null : interactionPrompt({ door, waiting: !!doorParts.find(entry => entry.door === door)?.waiting,
          carried, nearby, names: movableNames }));
      } else showPrompt(null);
      const bounds=canvas.getBoundingClientRect(),[width,height]=renderSize(bounds.width,bounds.height,win.devicePixelRatio,renderLimit);
      if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
      const matrix=mode==='walk'?walkProjection(player,width/height):viewProjection(camera,width/height,target);
      bakeShadows();
      gl.viewport(0,0,width,height);gl.clearColor(...horizon,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.enable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);gl.depthMask(true);
      colored(parts.opaque,matrix);
      for (const entry of movableParts) colored(entry.opaque, matrix);
      for (const entry of doorParts) colored(entry.opaque, matrix);
      const cutaway = ['top', 'fotowelt'].includes(root.dataset.webglPreset);
      const visible = surfaceParts.filter(part => !(cutaway && part.group === 'shopRoof') && (mode === 'walk' || part.group !== 'ceiling'));
      textured([...visible, ...movableParts.flatMap(entry => entry.surfaces)],matrix,false);
      drawSky(matrix);
      gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false);
      colored(parts.shadows,matrix,false);
      for (const entry of movableParts) colored(entry.shadows, matrix, false);
      textured([...labelParts, ...movableParts.flatMap(entry => entry.labels), ...doorParts.flatMap(entry => entry.labels)],matrix,true);
      colored(parts.glass,matrix);colored(parts.interiorGlass,matrix);
      gl.depthMask(true);gl.disable(gl.BLEND);
      if((mode==='walk'&&walking())||airborne||doorsMoving)schedule();
    }
    function schedule(){if(active&&!frame&&!destroyed&&!doc.hidden)frame=win.requestAnimationFrame(draw);}
    function setMode(next,preset=''){
      if(carried){carried=null;shadowDirty=true;saveLayout();}
      freeMouse();endDrag();mapWorkspace?.suspend();mode=next;if(dot)dot.hidden=mode!=='walk';if(mode!=='walk')showPrompt(null);
      if(mapNode)mapNode.hidden=mode!=='map';canvas.hidden=mode==='map'||!colorProgram;if(mode==='map')fallback.hidden=true;
      root.dataset.webglMode=mode;root.dataset.webglPreset=preset;for(const button of root.querySelectorAll('[data-webgl-action="walk"],[data-webgl-action="map"]'))button.setAttribute('aria-pressed',String(mode===button.dataset.webglAction));
      announce(mode==='map'?'Lageplan · Ziehen zum Verschieben · Mausrad oder +/− zum Zoomen · erneuter Klick auf Lageplan setzt die Karte zurück':mode==='walk'?'Ich-Perspektive · WASD gehen · Klick in die Ansicht für Mausblick · Esc gibt die Maus frei':'Übersicht · Ziehen zum Drehen · Mausrad zum Zoomen');schedule();
    }
    function step(forward) {
      const before = player;
      for (let i = 0; i < 4; i++) player = Scene.move(scene, player, 0, forward, .1, false, carried);
      if (carried) refreshMovable(carried);
      const direction = forward > 0 ? 'vorwärts' : 'zurück';
      const area = Scene.contains(player.x, player.z) ? 'Verkaufsraum' : 'Außenbereich';
      announce(Math.hypot(player.x - before.x, player.z - before.z) < .01
        ? 'Durchgang blockiert · Wand oder Einrichtung' : 'Schritt ' + direction + ' · ' + area);
      schedule();
    }
    function useDoor(door = Scene.reachableDoor(scene, player)) {
      if (!door || !door.toggle(player)) return false;
      saveLayout();
      schedule();
      return true;
    }
    function refreshMovable(item) {
      Scene.placeMovable(item);
      const entry = movableParts.find(candidate => candidate.item === item);
      if (!entry || !gl) return;
      for (const part of [entry.opaque, entry.shadows, ...entry.surfaces, ...entry.labels]) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.source);
      }
    }
    // E picks up the nearest stand or plotter onto its rollers; E again sets it down and remembers it.
    function useMovable() {
      if (carried) {
        const name = movableNames[carried.kind];
        carried = null;
        shadowDirty = true;
        saveLayout();
        announce(name + ' abgestellt · Position gespeichert');
        schedule();
        return true;
      }
      const item = Scene.reachableMovable(scene, player);
      if (!item) return false;
      carried = item;
      announce(movableNames[item.kind] + ' auf Rollen · gehen schiebt mit · E stellt ab');
      schedule();
      return true;
    }
    // The reachable door whose leaf lies under the pointer (or the crosshair while the mouse is captured).
    function doorAt(event) {
      return doors.find(door => door.reachable(player) && pointsAtDoor(event, door)) ?? null;
    }
    function pointsAtDoor(event, door) {
      const r = canvas.getBoundingClientRect(), matrix = walkProjection(player, r.width / r.height);
      const locked = doc.pointerLockElement === canvas;
      const px = locked ? 0 : 2 * (event.clientX - r.left) / r.width - 1;
      const py = locked ? 0 : 1 - 2 * (event.clientY - r.top) / r.height;
      const corners = [];
      for (const [[x, z], y] of [[door.hinge, .02], [door.tip, .02], [door.tip, door.height], [door.hinge, door.height]]) {
        const clip = row => matrix[row] * x + matrix[row + 4] * y + matrix[row + 8] * z + matrix[row + 12];
        corners.push([clip(0), clip(1), clip(3)]);
      }
      // At arm's length part of an open leaf can extend behind the near plane.
      const near = .05, visible = [];
      for (const [i, a] of corners.entries()) {
        const b = corners[(i + 1) % corners.length];
        if (a[2] >= near) visible.push([a[0] / a[2], a[1] / a[2]]);
        if ((a[2] >= near) === (b[2] >= near)) continue;
        const t = (near - a[2]) / (b[2] - a[2]);
        visible.push([(a[0] + (b[0] - a[0]) * t) / near, (a[1] + (b[1] - a[1]) * t) / near]);
      }
      return Scene.contains(px, py, visible);
    }
    listen(root,'click',event=>{
      if(!active)return;const action=event.target.closest('[data-webgl-action]')?.dataset.webglAction;
      if(action==='map'&&mapNode&&MapView){if(!mapWorkspace)mapWorkspace=MapView.mount(mapNode);else mapWorkspace.reset();setMode('map');return;}
      if(action==='fullscreen'){stage?.requestFullscreen?.().catch(()=>announce('Vollbild ist nicht verfügbar. Die Ansicht funktioniert eingebettet.'));return;}
      if(mode==='map'&&(action==='in'||action==='out')){mapWorkspace?.zoom(action==='in'?1.2:1/1.2);return;}
      if(!colorProgram)return;
      if(action==='walk'){setMode('walk');canvas.focus({preventScroll:true});}
      if(action==='outside'){player={...Scene.entranceView(10),fieldOfView:45};setMode('walk');announce('Ich-Perspektive · 10 Modellmeter vor dem Eingang · Augenhöhe 1,55 m · engerer Bildausschnitt mit 45° Blickfeld');canvas.focus({preventScroll:true});}
      if(action==='street'){player=Scene.streetView();setMode('walk','street');announce('Blick von der Straße Richtung Süden');canvas.focus({preventScroll:true});}
      if(action==='reset'){camera=initialCamera();target=initialTarget();setMode('overview');}
      if(action==='building'){
        camera={yaw:.79,pitch:.72,distance:95,fieldOfView:54};
        target=[20,0,31];
        setMode('overview','building');
        announce('Gesamtgebäude · 62 m Länge × 40 m Breite');
      }
      if(action==='fotowelt'){({camera,target}=Scene.fotoweltView());setMode('overview','fotowelt');announce('Fotowelt · Zwei Canon imagePROGRAF PRO-2000 · Aufstellung vorläufig');}
      if (action === 'top') {
        ({ camera, target } = topView());
        setMode('overview','top');
        announce('Draufsicht · Filiale 18 mit ausgeblendetem Dach');
      }
      if(action==='in'||action==='out'){if(mode==='walk')step(action==='in'?1:-1);else{camera=boundedCamera({...camera,distance:camera.distance*(action==='in'? 0.85:1.15)});schedule();}}
    });
    listen(canvas,'click',event=>{
      if(!active||mode!=='walk')return;
      const door = draggedCanvas ? null : doorAt(event);
      if(door){useDoor(door);return;}
      if(doc.pointerLockElement===canvas)return;
      canvas.focus({preventScroll:true});
      try{const result=canvas.requestPointerLock?.();result?.catch?.(()=>announce('Mausblick nicht freigegeben · zum Umschauen ziehen; WASD funktioniert weiterhin.'));}
      catch{announce('Zum Umschauen ziehen · WASD zum Gehen');}
    });
    listen(canvas,'pointerdown',event=>{
      if(!active||event.button!==0)return;
      draggedCanvas=false;
      if(doc.pointerLockElement===canvas)return;
      drag={id:event.pointerId,x:event.clientX,y:event.clientY,distance:0};
      canvas.setPointerCapture(event.pointerId);canvas.focus({preventScroll:true});
    });
    function look(dx,dy){player={...player,yaw:player.yaw-dx*.0022,pitch:Math.max(-1.45,Math.min(1.45,player.pitch-dy*.0022))};schedule();}
    listen(canvas,'pointermove',event=>{if(!active||!drag||drag.id!==event.pointerId)return;const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
      drag.distance+=Math.hypot(dx,dy);draggedCanvas=drag.distance>5;
      if(mode==='walk')look(dx,dy);else{camera=boundedCamera({...camera,yaw:camera.yaw-dx*.008,pitch:camera.pitch+dy*.008});schedule();}drag.x=event.clientX;drag.y=event.clientY;});
    listen(doc,'mousemove',event=>{if(active&&mode==='walk'&&doc.pointerLockElement===canvas)look(event.movementX,event.movementY);});
    listen(canvas,'pointerup',endDrag);listen(canvas,'pointercancel',endDrag);listen(canvas,'lostpointercapture',()=>{drag=null;});
    listen(doc,'pointerlockchange',()=>{endDrag();clearInput();if(doc.pointerLockElement!==canvas&&mode==='walk'&&active)announce('Maus frei · Klick in die Ansicht setzt den Mausblick fort');});
    listen(canvas,'wheel',event=>{if(!active||mode==='walk')return;event.preventDefault();camera=boundedCamera({...camera,distance:camera.distance*Math.exp(Math.max(-100,Math.min(100,event.deltaY))*.002)});schedule();},{passive:false});
    listen(doc,'keydown',event=>{
      if(!active||event.ctrlKey||event.metaKey||event.altKey||event.isComposing)return;
      const owns=doc.activeElement===canvas||doc.pointerLockElement===canvas;if(!owns)return;
      if(event.code==='Escape'||event.key==='Escape'){clearInput();freeMouse();endDrag();return;}
      if(event.key==='Tab'&&!event.shiftKey&&colorProgram){event.preventDefault();if(carried)useMovable();clearInput();freeMouse();endDrag();floorPlan.show();showPrompt(null);announce('Grundriss geöffnet · Tab oder Esc schließt ihn');return;}
      if(mode==='walk'&&event.code==='KeyE'&&!event.repeat&&(useMovable()||useDoor())){event.preventDefault();return;}
      if(mode==='walk'&&event.code==='Space'){event.preventDefault();if(!event.repeat&&!carried){player=Scene.jump(player);schedule();}return;}
      if(mode==='walk'&&['KeyW','KeyA','KeyS','KeyD','ShiftLeft','ShiftRight'].includes(event.code)){event.preventDefault();keys.add(event.code);schedule();}
      if(mode==='walk'&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();if(event.key==='ArrowLeft')player.yaw+=.12;if(event.key==='ArrowRight')player.yaw-=.12;if(event.key==='ArrowUp')step(1);if(event.key==='ArrowDown')step(-1);schedule();}
    });
    listen(doc,'keyup',event=>{keys.delete(event.code);if(!keys.size)last=0;});
    listen(win,'blur',()=>{freeMouse();endDrag();mapWorkspace?.suspend();});
    listen(doc,'visibilitychange',()=>{if(doc.hidden){freeMouse();endDrag();mapWorkspace?.suspend();}else schedule();});
    listen(canvas,'webglcontextlost',event=>{event.preventDefault();lost=true;freeMouse();controls(false);fallback.hidden=false;announce('3D-Ansicht unterbrochen. Sie wird nach Wiederherstellung der Grafik neu aufgebaut.');});
    listen(canvas,'webglcontextrestored',()=>{release();lost=false;if(initialize())schedule();});
    const observer=win.ResizeObserver?new win.ResizeObserver(schedule):null;if(!observer)listen(win,'resize',schedule);
    return {
      activate(){if(destroyed)return;active=true;observer?.observe(canvas);if(!gl&&!initialize())return;schedule();},
      suspend(){active=false;floorPlan.hide();freeMouse();endDrag();mapWorkspace?.suspend();observer?.disconnect();if(frame)win.cancelAnimationFrame(frame);frame=0;if(doc.fullscreenElement&&stage?.contains(doc.fullscreenElement))doc.exitFullscreen?.();},
      destroy(){this.suspend();floorPlan.destroy();destroyed=true;mapWorkspace?.destroy();for(const dispose of disposers)dispose();release();},
    };
  }
  return Object.freeze({mount,initialCamera,boundedCamera,viewProjection,walkProjection,renderSize,createFloorPlan,interactionPrompt});
}));
