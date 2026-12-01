// The hero picture: an eclipse, drawn live in the browser. Zero Lux's mark is a dark disc with one point of light on its
// rim; this is that mark at full size. The points in orbit are decoration except the orange ones: there is one for every
// paid run on the market, read from /api/status. No images are loaded. If WebGL is missing the hero keeps a plain ring.
(() => {
  const cv = document.getElementById('eclipse'); if (!cv) return;
  const gl = cv.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
  if (!gl) { cv.classList.add('flat'); return; }
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const prog = (v, f) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, v)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, f)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
  let sky, dots;
  try {
    sky = prog('attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}', `precision highp float;
uniform vec2 R;uniform vec2 C;uniform float r;uniform float T;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*n(p);p*=2.03;a*=.5;}return s;}
void main(){
  vec2 p=gl_FragCoord.xy;p.y=R.y-p.y;
  vec2 q=p-C;float d=length(q);float a=atan(q.y,q.x);float x=(d-r)/r;
  vec2 cs=vec2(cos(a),sin(a));
  float st=fbm(cs*2.6+vec2(T*.03,4.));float fine=fbm(cs*9.+vec2(7.,T*.05));
  float len=.14+.55*st*st+.08*fine;
  float out_=step(0.,x);
  float corona=out_*exp(-x/len)*(.5+.5*fine);
  float halo=out_*exp(-x/1.6)*.09;
  float rim=exp(-pow(x/.011,2.));
  float a0=-.72;float da=atan(sin(a-a0),cos(a-a0));float side=exp(-da*da/1.2);
  vec3 ink=vec3(.95,.93,.88),warm=vec3(1.,.34,.1),amber=vec3(1.,.69,.1);
  vec3 col=ink*(corona*.46+halo+rim*.7);
  col+=mix(warm,amber,fine)*(corona*side*.8+rim*side*.55);
  float inside=1.-smoothstep(-.004,.004,x);
  col=mix(col,vec3(.006)+ink*.03*exp(x/.06),inside);
  vec2 bp=C+r*cs*0.+r*vec2(cos(a0),sin(a0));float bd=length(p-bp)/r;
  col+=mix(vec3(1.,.92,.8),warm,.3)*(exp(-pow(bd/.05,2.))*1.7+exp(-bd/.3)*.22*out_);
  vec2 g=floor(p/2.);float s=h(g);
  col+=ink*step(.9988,s)*(.3+.7*h(g+7.))*(.6+.4*sin(T*1.4+s*90.))*.45*(1.-inside);
  col+=vec3(.047,.051,.047);
  col+=(h(p+fract(T)*61.)-.5)*.02;
  gl_FragColor=vec4(col,1.);
}`);
    dots = prog(`attribute vec4 P;uniform vec2 R;uniform vec2 C;uniform float r;uniform float T;uniform float D;varying float vA;varying float vK;
void main(){
  float a=P.x+T*.07/pow(P.y,1.5);float rad=r*P.y;
  vec2 e=vec2(cos(a)*rad,sin(a)*rad*.23);float z=sin(a);
  float tl=-.3;vec2 q=vec2(e.x*cos(tl)-e.y*sin(tl),e.x*sin(tl)+e.y*cos(tl));
  q.y+=(P.z-.5)*r*.045*P.y;
  float hid=(z<0.&&length(q)<r*1.01)?0.:1.;float depth=.5+.5*z;
  vK=P.w;vA=hid*(.35+.65*depth)*(P.w>.5?1.:.2+.8*fract(P.z*7.3));
  vec2 p=C+q;gl_Position=vec4(p.x/R.x*2.-1.,1.-p.y/R.y*2.,0.,1.);
  gl_PointSize=D*(P.w>.5?3.4:.9+1.5*fract(P.z*3.1))*(.75+.5*depth);
}`, 'precision mediump float;varying float vA;varying float vK;void main(){float d=length(gl_PointCoord-.5);float m=smoothstep(.5,.12,d);vec3 c=vK>.5?vec3(1.,.42,.12):vec3(.95,.93,.88)*.6;gl_FragColor=vec4(c*m*vA,1.);}');
  } catch (e) { cv.classList.add('flat'); return; }

  const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const pts = gl.createBuffer(); let count = 0;
  // A fixed sequence, so the picture is the same on every visit.
  let seed = 41; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const fill = (paid) => {
    seed = 41; const white = 5200, n = white + paid, a = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { const hot = i >= white; a[i * 4] = rnd() * 6.2832; a[i * 4 + 1] = hot ? 1.5 + rnd() * 0.75 : 1.32 + 1.5 * Math.pow(rnd(), 1.7); a[i * 4 + 2] = rnd(); a[i * 4 + 3] = hot ? 1 : 0; }
    gl.bindBuffer(gl.ARRAY_BUFFER, pts); gl.bufferData(gl.ARRAY_BUFFER, a, gl.STATIC_DRAW); count = n;
  };
  fill(0);

  let W = 0, H = 0, dpr = 1, cx = 0, cy = 0, rad = 0;
  const size = () => {
    const b = cv.getBoundingClientRect(); dpr = Math.min(devicePixelRatio || 1, 1.75);
    W = Math.max(2, Math.round(b.width * dpr)); H = Math.max(2, Math.round(b.height * dpr)); cv.width = W; cv.height = H; gl.viewport(0, 0, W, H);
    const wide = b.width > 1000;
    rad = wide ? Math.min(H * 0.27, W * 0.16) : W * 0.19;
    cx = wide ? W * 0.63 : W * 0.5; cy = wide ? H * 0.45 : rad * 1.75;
  };
  const u = (p, name) => gl.getUniformLocation(p, name);
  const draw = (t) => {
    gl.disable(gl.BLEND); gl.useProgram(sky);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad); const lp = gl.getAttribLocation(sky, 'p'); gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(u(sky, 'R'), W, H); gl.uniform2f(u(sky, 'C'), cx, cy); gl.uniform1f(u(sky, 'r'), rad); gl.uniform1f(u(sky, 'T'), t);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.useProgram(dots);
    gl.bindBuffer(gl.ARRAY_BUFFER, pts); const lq = gl.getAttribLocation(dots, 'P'); gl.enableVertexAttribArray(lq); gl.vertexAttribPointer(lq, 4, gl.FLOAT, false, 0, 0);
    gl.uniform2f(u(dots, 'R'), W, H); gl.uniform2f(u(dots, 'C'), cx, cy); gl.uniform1f(u(dots, 'r'), rad); gl.uniform1f(u(dots, 'T'), t); gl.uniform1f(u(dots, 'D'), dpr);
    gl.drawArrays(gl.POINTS, 0, count);
  };
  let seen = true, raf = 0; const t0 = performance.now();
  const loop = () => { raf = 0; draw(still ? 20 : 20 + (performance.now() - t0) / 1000); if (!still && seen && !document.hidden) raf = requestAnimationFrame(loop); };
  const kick = () => { if (!raf) raf = requestAnimationFrame(loop); };
  new ResizeObserver(() => { size(); kick(); }).observe(cv);
  new IntersectionObserver((es) => { seen = es[0].isIntersecting; if (seen) kick(); }).observe(cv);
  document.addEventListener('visibilitychange', kick);
  size(); kick(); cv.classList.add('on');
  // One orange point for each paid run. Until the count arrives there are none.
  window.zlOrbit = (paid) => { const n = Math.max(0, Math.min(600, Math.floor(Number(paid) || 0))); fill(n); kick(); };
  if (window.zlPaid != null) window.zlOrbit(window.zlPaid);
})();
