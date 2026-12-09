import { PSD_BLEND_MODES, PSD_SPECIAL_8_MODES, type PsdBlendMode } from '@sakkan/shared';

// Keep uniforms and GLSL switches keyed by the shared mode names, never by a second hand-ordered list.
export const modeId = (name: string) => Math.max(0, PSD_BLEND_MODES.indexOf(name as PsdBlendMode));
export const op = { blend: 0, mix: 1, opaque: 2, restoreAlpha: 3, extract: 4, overlay: 5, ruby: 6, copy: 7 } as const;
export const vertexShader = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
export const fragmentShader = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D dest, source, shape, maskA, maskB;
// left, top, width, height in document space. Negative width: strip-local render target.
uniform vec4 boxes[5];
uniform vec2 stepSize;
uniform int stripY, operation, mode, seed;
uniform float opacity, fill;
uniform bool tsly, withShape;
uniform vec2 defaults, densities;
uniform vec3 color;
out vec4 pixel;
float q(float v) { return floor(clamp(v,0.,1.)*255.+0.5)/255.; }
float lum(vec3 v) { return dot(v,vec3(.3,.59,.11)); }
float lo(vec3 v) { return min(v.x,min(v.y,v.z)); }
float hi(vec3 v) { return max(v.x,max(v.y,v.z)); }
vec3 setLum(vec3 c,float l) {
  c+=l-lum(c); float n=lo(c), x=hi(c);
  if(n<0.) return l+(c-l)*l/(l-n);
  if(x>1.) return l+(c-l)*(1.-l)/(x-l);
  return c;
}
vec3 setSat(vec3 c,float s) { float r=hi(c)-lo(c); return r==0.?vec3(0.):(c-lo(c))*s/r; }
float burn(float a,float b) { return a==1.?1.:b==0.?0.:max(0.,1.-(1.-a)/b); }
float dodge(float a,float b) { return a==0.?0.:b==1.?1.:min(1.,a/(1.-b)); }
float channel(float a,float b,float f) {
  switch(mode) {
    case ${modeId('darken')}: return min(a,b);
    case ${modeId('multiply')}: return a*b;
    case ${modeId('color burn')}: return burn(a,1.-(1.-b)*f);
    case ${modeId('linear burn')}: return max(0.,a-(1.-b)*f);
    case ${modeId('lighten')}: return max(a,b);
    case ${modeId('screen')}: return a+b-a*b;
    case ${modeId('color dodge')}: return dodge(a,b*f);
    case ${modeId('linear dodge')}: return min(1.,a+b*f);
    case ${modeId('overlay')}: return a<.5?2.*a*b:1.-2.*(1.-a)*(1.-b);
    case ${modeId('soft light')}: return b<=.5?2.*a*b+a*a*(1.-2.*b):2.*a*(1.-b)+sqrt(a)*(2.*b-1.);
    case ${modeId('hard light')}: return b<.5?2.*a*b:1.-2.*(1.-a)*(1.-b);
    case ${modeId('vivid light')}: return b<.5?burn(a,1.-(1.-2.*b)*f):dodge(a,(2.*b-1.)*f);
    case ${modeId('linear light')}: return clamp(a+(2.*b-1.)*f,0.,1.);
    case ${modeId('pin light')}: return b<.5?min(a,2.*b):max(a,2.*b-1.);
    case ${modeId('hard mix')}: return f==1.?step(1.,a+b):clamp((a-(1.-b)*f)/(1.-f),0.,1.);
    case ${modeId('difference')}: return abs(a-b*f);
    case ${modeId('exclusion')}: return a+b-2.*a*b;
    case ${modeId('subtract')}: return max(0.,a-b);
    case ${modeId('divide')}: return b==0.?1.:min(1.,a/b);
    default: return b;
  }
}
vec3 transfer(vec3 b,vec3 s,float f) {
  switch(mode) {
    case ${modeId('darker color')}: return lum(b)<=lum(s)?b:s;
    case ${modeId('lighter color')}: return lum(b)>=lum(s)?b:s;
    case ${modeId('hue')}: return setLum(setSat(s,hi(b)-lo(b)),lum(b));
    case ${modeId('saturation')}: return setLum(setSat(b,hi(s)-lo(s)),lum(b));
    case ${modeId('color')}: return setLum(s,lum(b));
    case ${modeId('luminosity')}: return setLum(b,lum(s));
    default: return vec3(channel(b.r,s.r,f),channel(b.g,s.g,f),channel(b.b,s.b,f));
  }
}
float noise(ivec2 p) {
  uint v=uint(p.x+1)*0x9e3779b1u ^ uint(p.y+1)*0x85ebca77u ^ uint(seed);
  v=(v^(v>>16))*0x7feb352du; v=(v^(v>>15))*0x846ca68bu;
  return float(v^(v>>16))/4294967296.;
}
vec4 over(vec4 b,vec4 s,float cov,ivec2 pos) {
  float o=opacity*cov, a=s.a*fill*o;
  if(mode==${modeId('dissolve')}) a=noise(pos)<a?1.:0.;
  if(a==0.) return b;
  float ao=b.a+a*(1.-b.a);
  if(b.a==0.) return vec4(s.rgb,ao);
  bool special=${PSD_SPECIAL_8_MODES.map((m) => `mode==${modeId(m)}`).join(' || ')};
  float f=special?fill*(tsly?1.:s.a):1., w=special?o*(tsly?s.a:1.):a;
  return vec4(clamp((b.a*(1.-w)*b.rgb+a*(1.-b.a)*s.rgb+b.a*w*transfer(b.rgb,s.rgb,f))/ao,0.,1.),ao);
}
vec4 readAt(sampler2D tex,vec4 box,ivec2 p,vec2 doc,float outside) {
  if(box.z<0.) return texelFetch(tex,p,0);
  vec2 uv=(doc-box.xy)/max(box.zw,vec2(1.));
  if(box.z==0. || any(lessThan(uv,vec2(0.))) || any(greaterThanEqual(uv,vec2(1.)))) return vec4(outside);
  return texelFetch(tex,ivec2(uv*vec2(textureSize(tex,0))),0);
}
void main() {
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec2 doc=(vec2(p+ivec2(0,stripY))+.5)*stepSize;
  vec4 b=readAt(dest,boxes[0],p,doc,0.), s=readAt(source,boxes[1],p,doc,0.);
  float a=readAt(shape,boxes[2],p,doc,0.).a;
  float m=q(mix(1.,readAt(maskA,boxes[3],p,doc,defaults.x).r,densities.x));
  float n=q(mix(1.,readAt(maskB,boxes[4],p,doc,defaults.y).r,densities.y));
  float coverage=q(m*n);
  switch(operation) {
    case ${op.blend}: pixel=over(b,s,coverage,ivec2(doc)); break;
    case ${op.mix}: {
      float k=opacity*(withShape?q(a*coverage):coverage);
      float a0=b.a*(1.-k), a1=s.a*k;
      pixel=k==0.?b:vec4(a0+a1>0.?(b.rgb*a0+s.rgb*a1)/(a0+a1):vec3(0.),a0+a1); break;
    }
    case ${op.opaque}: pixel=vec4(s.rgb,1.); break;
    case ${op.restoreAlpha}: pixel=vec4(s.rgb,a); break;
    case ${op.extract}: pixel=a==0.?s:vec4(clamp((s.rgb*s.a-b.rgb*b.a*(1.-a))/a,0.,1.),1.); break;
    case ${op.overlay}: pixel=vec4(over(vec4(s.rgb,1.),vec4(color,1.),1.,ivec2(doc)).rgb,s.a); break;
    case ${op.ruby}: pixel=over(b,vec4(.82,.02,.13,.5*(1.-coverage)),1.,ivec2(doc)); break;
    default: pixel=s;
  }
  pixel=floor(clamp(pixel,0.,1.)*255.+.5)/255.;
}`;
