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

  function mount(root){
    const canvas=root.querySelector('canvas'),status=root.querySelector('[data-webgl-status]'),fallback=root.querySelector('[data-webgl-fallback]');
    const stage=root.querySelector('.branch-webgl-stage'),dot=root.querySelector('[data-webgl-crosshair]'),mapNode=root.querySelector('[data-webgl-map]');
    const doc=root.ownerDocument,win=doc.defaultView,scene=Scene.create();
    const staffDoor = scene.staffDoor;
    // Pushed stands, plotters and the staff door are remembered in this browser.
    const layoutKey = 'grabenplaner:branch-webgl:fil18-layout';
    function readLayout() { try { return JSON.parse(win.localStorage?.getItem(layoutKey) || 'null'); } catch { return null; } }
    function saveLayout() { try { win.localStorage?.setItem(layoutKey, JSON.stringify(Scene.layoutSnapshot(scene))); } catch { /* storage unavailable */ } }
    Scene.applyLayout(scene, readLayout());
    const movableParts = [], movableNames = { 'customer-stand': 'Werbeständer', plotter: 'Plotter' };
    let carried = null;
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
      buffers.length = textures.length = labelParts.length = surfaceParts.length = movableParts.length = 0;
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
        parts.staffDoor = upload(staffDoor.vertices, 7, gl.DYNAMIC_DRAW);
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
      for (const part of [parts.opaque, parts.staffDoor, ...movableParts.map(entry => entry.opaque)]) {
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
      const doorMoved = staffDoor.advance(seconds, mode === 'walk' ? player : null);
      if (doorMoved) {
        gl.bindBuffer(gl.ARRAY_BUFFER, parts.staffDoor.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, staffDoor.vertices);
        if (!staffDoor.moving) shadowDirty = true;
      }
      if (mode === 'walk') {
        const canUse = staffDoor.reachable(player);
        let hint = staffDoor.opening ? 'Personaltür schließen · E drücken oder Tür anklicken' : 'Personaltür öffnen · E drücken oder Tür anklicken';
        if (staffDoor.moving) {
          hint = staffDoor.opening ? 'Personaltür öffnet nach außen …' : 'Personaltür schließt …';
          if (!doorMoved) hint = 'Personaltür wartet · Bitte etwas Platz zum Schwenken lassen';
        }
        const nearby = carried ? null : Scene.reachableMovable(scene, player);
        if (carried) hint = movableNames[carried.kind] + ' auf Rollen · gehen schiebt mit · E stellt ab';
        else if (nearby) hint = movableNames[nearby.kind] + ' verschieben · E drücken';
        if ((canUse || carried || nearby) && status.textContent !== hint) announce(hint);
        else if (!canUse && !carried && !nearby && /^(Personaltür|Werbeständer|Plotter) /.test(status.textContent)) announce('Ich-Perspektive · WASD gehen');
      }
      const bounds=canvas.getBoundingClientRect(),[width,height]=renderSize(bounds.width,bounds.height,win.devicePixelRatio,renderLimit);
      if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
      const matrix=mode==='walk'?walkProjection(player,width/height):viewProjection(camera,width/height,target);
      bakeShadows();
      gl.viewport(0,0,width,height);gl.clearColor(...horizon,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.enable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);gl.depthMask(true);
      colored(parts.opaque,matrix);
      for (const entry of movableParts) colored(entry.opaque, matrix);
      colored(parts.staffDoor,matrix);
      const cutaway = ['top', 'fotowelt'].includes(root.dataset.webglPreset);
      const visible = surfaceParts.filter(part => !(cutaway && part.group === 'shopRoof') && (mode === 'walk' || part.group !== 'ceiling'));
      textured([...visible, ...movableParts.flatMap(entry => entry.surfaces)],matrix,false);
      drawSky(matrix);
      gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false);
      colored(parts.shadows,matrix,false);
      for (const entry of movableParts) colored(entry.shadows, matrix, false);
      textured([...labelParts, ...movableParts.flatMap(entry => entry.labels)],matrix,true);
      colored(parts.glass,matrix);colored(parts.interiorGlass,matrix);
      gl.depthMask(true);gl.disable(gl.BLEND);
      if((mode==='walk'&&walking())||airborne||(doorMoved&&staffDoor.moving))schedule();
    }
    function schedule(){if(active&&!frame&&!destroyed&&!doc.hidden)frame=win.requestAnimationFrame(draw);}
    function setMode(next,preset=''){
      if(carried){carried=null;shadowDirty=true;saveLayout();}
      freeMouse();endDrag();mapWorkspace?.suspend();mode=next;if(dot)dot.hidden=mode!=='walk';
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
    function useStaffDoor() {
      if (!staffDoor.toggle(player)) return false;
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
    function pointsAtStaffDoor(event) {
      if (!staffDoor.reachable(player)) return false;
      const r = canvas.getBoundingClientRect(), matrix = walkProjection(player, r.width / r.height);
      const locked = doc.pointerLockElement === canvas;
      const px = locked ? 0 : 2 * (event.clientX - r.left) / r.width - 1;
      const py = locked ? 0 : 1 - 2 * (event.clientY - r.top) / r.height;
      const corners = [];
      for (const [[x, z], y] of [[staffDoor.hinge, .02], [staffDoor.tip, .02],
        [staffDoor.tip, staffDoor.height], [staffDoor.hinge, staffDoor.height]]) {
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
      if(action==='street'){player=Scene.streetView();setMode('walk','street');announce('Blick vom Grabenweg Richtung Süden');canvas.focus({preventScroll:true});}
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
      if(!draggedCanvas && pointsAtStaffDoor(event)){useStaffDoor();return;}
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
      if(mode==='walk'&&event.code==='KeyE'&&!event.repeat&&(useMovable()||useStaffDoor())){event.preventDefault();return;}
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
      suspend(){active=false;freeMouse();endDrag();mapWorkspace?.suspend();observer?.disconnect();if(frame)win.cancelAnimationFrame(frame);frame=0;if(doc.fullscreenElement&&stage?.contains(doc.fullscreenElement))doc.exitFullscreen?.();},
      destroy(){this.suspend();destroyed=true;mapWorkspace?.destroy();for(const dispose of disposers)dispose();release();},
    };
  }
  return Object.freeze({mount,initialCamera,boundedCamera,viewProjection,walkProjection,renderSize});
}));
