import { Color, DepthTexture, HalfFloatType, LinearFilter, Matrix4, NoBlending, ShaderMaterial, UnsignedIntType, Vector2, Vector3, Vector4, WebGLRenderTarget } from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { hdrShared, patchDisplayMaterial } from './hdr.js';

/**
 * [畫面] 主畫面的後製（HDR）：
 * 1. 場景畫進 HDR 圖（alpha 存「地面多濕」）
 * 2. 半解析度：路燈在霧裡的光、太陽的光束、環境遮蔽
 * 3. 合光：套上 2，濕地面做螢幕空間倒影（含雨滴漣漪）
 * 4. 光暈：一層一層縮小再放大
 * 5. 輸出：高速動態模糊、曝光、調色、暗角
 * 顯示卡不支援 HDR 圖時（supported = false）直接畫到螢幕，和以前一樣。
 */
export const MAX_LAMPS = 24;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const DEPTH = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 projInverse;
uniform mat4 viewInverse;
vec3 viewAt( vec2 uv ) {
  vec4 p = projInverse * vec4( vec3( uv, texture2D( tDepth, uv ).r ) * 2.0 - 1.0, 1.0 );
  return p.xyz / p.w;
}
float noiseAt( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }`;

const AUX = /* glsl */ `
varying vec2 vUv;
uniform vec2 texel;
uniform float projScale;
uniform vec4 lamps[ LAMPS ];
uniform int lampCount;
uniform vec3 lampColor;
uniform vec3 eye;
uniform vec3 sunUv;
uniform vec3 sunColor;
uniform int aoSteps;
uniform int shaftSteps;
${DEPTH}
void main() {
  float depth = texture2D( tDepth, vUv ).r;
  vec3 p = viewAt( vUv );
  float dist = length( p );
  float jitter = noiseAt( gl_FragCoord.xy );
  vec3 glow = vec3( 0.0 );

  // 路燈照亮霧氣：沿著視線的積分有公式解，不用一步一步走
  vec3 ray = normalize( mat3( viewInverse ) * p );
  for ( int i = 0; i < LAMPS; i ++ ) {
    if ( i >= lampCount ) break;
    vec3 q = eye - lamps[ i ].xyz;
    float b = dot( ray, q );
    float s = inversesqrt( max( dot( q, q ) - b * b, 0.0 ) + 0.35 );
    glow += lampColor * lamps[ i ].w * s * ( atan( ( dist + b ) * s ) - atan( b * s ) );
  }

  if ( shaftSteps > 0 && sunUv.z > 0.0 ) {
    vec2 stepUv = ( sunUv.xy - vUv ) / float( shaftSteps ) * 0.9;
    vec2 at = vUv + stepUv * jitter;
    float light = 0.0;
    for ( int i = 0; i < SHAFTS; i ++ ) {
      if ( i >= shaftSteps ) break;
      if ( at.x > 0.0 && at.x < 1.0 && at.y > 0.0 && at.y < 1.0 ) light += step( 0.99999, texture2D( tDepth, at ).r );
      at += stepUv;
    }
    vec2 away = ( sunUv.xy - vUv ) * vec2( texel.y / texel.x, 1.0 );
    glow += sunColor * sunUv.z * light / float( shaftSteps ) * exp( - dot( away, away ) * 5.0 );
  }

  float ao = 1.0;
  if ( aoSteps > 0 && depth < 1.0 && dist < 160.0 ) {
    vec3 r = viewAt( vUv + vec2( texel.x, 0.0 ) ) - p;
    vec3 l = p - viewAt( vUv - vec2( texel.x, 0.0 ) );
    vec3 u = viewAt( vUv + vec2( 0.0, texel.y ) ) - p;
    vec3 d = p - viewAt( vUv - vec2( 0.0, texel.y ) );
    vec3 n = normalize( cross( abs( r.z ) < abs( l.z ) ? r : l, abs( u.z ) < abs( d.z ) ? u : d ) );
    float radius = 1.1 + dist * 0.02;
    float reach = min( radius * projScale / - p.z, 0.14 );
    float sum = 0.0;
    for ( int i = 0; i < AO; i ++ ) {
      if ( i >= aoSteps ) break;
      float t = ( float( i ) + jitter ) / float( aoSteps );
      float a = float( i ) * 2.39996 + jitter * 6.2832;
      vec3 v = viewAt( vUv + vec2( cos( a ) * texel.x / texel.y, sin( a ) ) * reach * sqrt( t ) ) - p;
      float vv = dot( v, v );
      sum += max( dot( v, n ) - 0.02 - 0.0015 * dist, 0.0 ) / ( sqrt( vv ) + 0.05 ) * max( 0.0, 1.0 - vv / ( radius * radius ) );
    }
    ao = clamp( 1.0 - 2.1 * sum / float( aoSteps ), 0.0, 1.0 );
    ao = mix( ao, 1.0, smoothstep( 80.0, 160.0, dist ) );
  }
  gl_FragColor = vec4( glow, ao );
}`;

const LIGHT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tAux;
uniform vec2 auxTexel;
uniform mat4 proj;
uniform mat4 view;
uniform vec3 eye;
uniform float time;
uniform float rain;
uniform float wet;
uniform float fogDensity;
uniform vec3 fogColor;
uniform vec4 lamps[ LAMPS ];
uniform int lampCount;
uniform vec3 lampShine;
uniform vec4 tail;
uniform vec3 tailBack;
uniform int ssrSteps;
uniform float stepGrow;
${DEPTH}
float hash1( vec2 p ) { return fract( sin( dot( mod( p, 512.0 ), vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }

// 雨滴打在積水上的漣漪
vec2 ripples( vec2 p ) {
  vec2 cell = floor( p );
  vec2 slope = vec2( 0.0 );
  for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
    vec2 c = cell + vec2( float( x ), float( y ) );
    float h = hash1( c );
    float t = fract( time * ( 0.7 + 0.5 * h ) + h * 7.0 );
    vec2 d = p - c - vec2( hash1( c + 3.7 ), hash1( c + 9.1 ) );
    float r = length( d ) + 1e-4;
    float w = ( r - t * 0.9 ) * 24.0;
    slope += d / r * sin( w ) * exp( - w * w * 0.12 ) * ( 1.0 - t );
  }
  return slope;
}

void main() {
  vec4 scene = texture2D( tScene, vUv );
  vec3 color = clamp( scene.rgb, 0.0, 40.0 );
  vec4 aux = texture2D( tAux, vUv + auxTexel * vec2( 0.5, 0.5 ) ) + texture2D( tAux, vUv + auxTexel * vec2( - 0.5, 0.5 ) )
    + texture2D( tAux, vUv + auxTexel * vec2( 0.5, - 0.5 ) ) + texture2D( tAux, vUv - auxTexel * 0.5 );
  aux *= 0.25;
  // 亮的地方（直射光、燈）不受環境遮蔽影響
  float bright = smoothstep( 0.6, 2.5, max( color.r, max( color.g, color.b ) ) );
  color *= mix( aux.a, 1.0, bright );

  // 玩家的尾燈把車後面的路面照紅
  if ( tail.w > 0.0 ) {
    vec3 spot = ( viewInverse * vec4( viewAt( vUv ), 1.0 ) ).xyz;
    vec3 away = spot - tail.xyz;
    float back = dot( away, tailBack );
    if ( back > 0.0 && away.y < - 0.25 ) color += vec3( 1.0, 0.035, 0.03 ) * tail.w * smoothstep( 0.0, 0.8, back ) / ( 1.0 + dot( away, away ) * 0.55 );
  }

  float mask = clamp( 1.0 - scene.a, 0.0, 1.0 );
  if ( ssrSteps > 0 && mask > 0.02 && wet > 0.01 ) {
    vec3 p = viewAt( vUv );
    vec3 world = ( viewInverse * vec4( p, 1.0 ) ).xyz;
    float dist = length( p );
    vec2 slope = vec2( sin( world.x * 2.1 + time * 0.7 ) + sin( world.z * 3.3 - time ), sin( world.z * 2.4 - time * 0.8 ) + sin( world.x * 3.7 + time * 1.1 ) ) * 0.0035;
    if ( rain > 0.02 && dist < 40.0 ) slope += ripples( world.xz * 1.7 ) * 0.055 * rain * ( 1.0 - smoothstep( 14.0, 40.0, dist ) );
    slope += ( hash1( floor( world.xz * 9.0 ) ) - 0.5 ) * 0.02 * ( 1.0 - mask );
    vec3 n = normalize( vec3( slope.x, 1.0, slope.y ) );
    vec3 toEye = normalize( eye - world );
    vec3 bounce = reflect( - toEye, n );
    vec3 dir = mat3( view ) * bounce;
    float cosine = clamp( dot( n, toEye ), 0.0, 1.0 );
    float amount = ( 0.22 + 0.78 * pow( 1.0 - cosine, 2.5 ) ) * mask;

    float jitter = noiseAt( gl_FragCoord.xy );
    float stride = 0.18 + dist * 0.012;
    float t = stride * ( 0.4 + jitter );
    float last = 0.0;
    vec3 seen = vec3( 0.0 );
    float hit = 0.0;
    for ( int i = 0; i < SSR; i ++ ) {
      if ( i >= ssrSteps ) break;
      vec3 q = p + dir * t;
      if ( q.z > - 0.1 ) break;
      vec4 c = proj * vec4( q, 1.0 );
      vec2 uv = c.xy / c.w * 0.5 + 0.5;
      if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) break;
      float behind = viewAt( uv ).z - q.z;
      if ( behind > 0.0 && behind < ( t - last ) * 1.6 + 0.35 ) {
        float a = last;
        float b = t;
        for ( int k = 0; k < 5; k ++ ) {
          float m = ( a + b ) * 0.5;
          vec4 mc = proj * vec4( p + dir * m, 1.0 );
          vec2 mu = mc.xy / mc.w * 0.5 + 0.5;
          if ( viewAt( mu ).z > ( p + dir * m ).z ) { b = m; uv = mu; } else a = m;
        }
        vec2 edge = smoothstep( vec2( 0.0 ), vec2( 0.09 ), uv ) * ( 1.0 - smoothstep( vec2( 0.91 ), vec2( 1.0 ), uv ) );
        hit = edge.x * edge.y;
        // 濕柏油不是完美的鏡子：倒影上下拉長一點
        vec2 smear = vec2( 0.0, 0.007 + 0.014 * ( 1.0 - mask ) );
        seen = ( texture2D( tScene, uv ).rgb * 2.0 + texture2D( tScene, uv + smear ).rgb + texture2D( tScene, uv - smear ).rgb ) * 0.25;
        seen = min( seen, vec3( 12.0 ) );
        break;
      }
      last = t;
      stride *= stepGrow;
      t += stride;
    }
    float clear = exp( - fogDensity * fogDensity * dist * dist );
    // 沒打到東西的地方映出天空（城市的光），路面才不會一片黑
    vec3 sky = max( fogColor * 1.15, color );
    // 畫面外的路燈也會在積水上拉出一條光
    for ( int i = 0; i < LAMPS; i ++ ) {
      if ( i >= lampCount ) break;
      vec3 q = lamps[ i ].xyz - world;
      float along = dot( bounce, q );
      if ( along < 0.5 ) continue;
      float size = 0.22 + along * 0.05;
      sky += lampShine * lamps[ i ].w * exp( - max( dot( q, q ) - along * along, 0.0 ) / ( size * size ) );
    }
    sky = min( sky, vec3( 3.5 ) );
    color = mix( color, mix( sky, seen, hit ), min( 1.0, amount * 1.25 ) * clear );
  }

  gl_FragColor = vec4( color + aux.rgb, 1.0 );
}`;

const DOWN = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap;
uniform vec2 texel;
uniform float first;
vec3 at( vec2 o ) {
  vec3 c = texture2D( tMap, vUv + o * texel ).rgb;
  if ( first > 0.5 ) {
    // 壓掉單一亮點的閃爍；只留比較亮的部分
    float m = max( c.r, max( c.g, c.b ) );
    c *= smoothstep( 0.55, 1.8, m ) / ( 1.0 + m * 0.12 );
  }
  return c;
}
void main() {
  vec3 c = at( vec2( 0.0 ) ) * 0.125;
  c += ( at( vec2( - 1.0, - 1.0 ) ) + at( vec2( 1.0, - 1.0 ) ) + at( vec2( - 1.0, 1.0 ) ) + at( vec2( 1.0, 1.0 ) ) ) * 0.125;
  c += ( at( vec2( - 2.0, 0.0 ) ) + at( vec2( 2.0, 0.0 ) ) + at( vec2( 0.0, - 2.0 ) ) + at( vec2( 0.0, 2.0 ) ) ) * 0.0625;
  c += ( at( vec2( - 2.0, - 2.0 ) ) + at( vec2( 2.0, - 2.0 ) ) + at( vec2( - 2.0, 2.0 ) ) + at( vec2( 2.0, 2.0 ) ) ) * 0.03125;
  gl_FragColor = vec4( c, 1.0 );
}`;

const UP = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap;
uniform sampler2D tSame;
uniform vec2 texel;
void main() {
  vec3 c = texture2D( tMap, vUv ).rgb * 4.0;
  for ( int i = 0; i < 4; i ++ ) {
    vec2 o = i == 0 ? vec2( 1.0, 0.0 ) : i == 1 ? vec2( - 1.0, 0.0 ) : i == 2 ? vec2( 0.0, 1.0 ) : vec2( 0.0, - 1.0 );
    c += texture2D( tMap, vUv + o * texel ).rgb * 2.0;
    c += texture2D( tMap, vUv + ( o + o.yx * vec2( 1.0, - 1.0 ) ) * texel ).rgb;
  }
  gl_FragColor = vec4( mix( texture2D( tSame, vUv ).rgb, c / 16.0, 0.62 ), 1.0 );
}`;

const OUTPUT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap;
uniform sampler2D tBloom;
uniform float bloom;
uniform float exposure;
uniform float night;
uniform float gloom;
uniform vec2 texel;
uniform mat4 previous;
uniform mat4 carInverse;
uniform vec3 carHalf;
uniform float blur;
uniform int blurSteps;
${DEPTH}
vec3 aces( vec3 c ) {
  const mat3 inM = mat3( 0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777 );
  const mat3 outM = mat3( 1.60475, - 0.10208, - 0.00327, - 0.53108, 1.10813, - 0.07276, - 0.07367, - 0.00605, 1.07602 );
  c = inM * ( c * exposure / 0.6 );
  c = ( c * ( c + 0.0245786 ) - 0.000090537 ) / ( c * ( 0.983729 * c + 0.4329510 ) + 0.238081 );
  return clamp( outM * c, 0.0, 1.0 );
}
bool onCar( vec3 world ) {
  return all( lessThan( abs( ( carInverse * vec4( world, 1.0 ) ).xyz ), carHalf ) );
}
void main() {
  vec3 color = texture2D( tMap, vUv ).rgb;
  if ( blurSteps > 0 && blur > 0.001 ) {
    vec3 world = ( viewInverse * vec4( viewAt( vUv ), 1.0 ) ).xyz;
    if ( ! onCar( world ) ) {
      vec4 q = previous * vec4( world, 1.0 );
      vec2 move = ( vUv - ( q.xy / q.w * 0.5 + 0.5 ) ) * blur;
      move *= min( 1.0, 0.035 / max( length( move ), 1e-5 ) );
      float weight = 1.0;
      float jitter = noiseAt( gl_FragCoord.xy ) - 0.5;
      for ( int i = 0; i < BLUR; i ++ ) {
        if ( i >= blurSteps ) break;
        vec2 uv = vUv + move * ( ( float( i ) + 0.5 + jitter ) / float( blurSteps ) - 0.5 );
        if ( onCar( ( viewInverse * vec4( viewAt( uv ), 1.0 ) ).xyz ) ) continue;
        color += texture2D( tMap, uv ).rgb;
        weight += 1.0;
      }
      color /= weight;
    }
  }
  color += texture2D( tBloom, vUv ).rgb * bloom;
  color = aces( color );

  // 調色：暗部偏冷、亮部偏暖；晚上對比和飽和度高一點
  float luma = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) );
  float grade = 0.35 + 0.65 * night;
  color += ( vec3( - 0.006, 0.0, 0.012 ) * ( 1.0 - smoothstep( 0.0, 0.3, luma ) ) + vec3( 0.02, 0.006, - 0.018 ) * smoothstep( 0.25, 0.9, luma ) ) * grade;
  color = mix( vec3( luma ), color, 1.06 + 0.12 * night - 0.08 * gloom * ( 1.0 - night ) );
  // 白天的影子不要藍得太誇張
  color = mix( color, vec3( luma ), 0.6 * ( 1.0 - night ) * ( 1.0 - smoothstep( 0.06, 0.42, luma ) ) );
  color = mix( color, color * color * ( 3.0 - 2.0 * color ), 0.12 );
  vec2 c = vUv - 0.5;
  color *= 1.0 - dot( c, c ) * ( 0.22 + 0.3 * night );
  gl_FragColor = vec4( max( color, 0.0 ), 1.0 );
  #include <colorspace_fragment>
  gl_FragColor.rgb += ( noiseAt( gl_FragCoord.xy ) - 0.5 ) / 255.0;
}`;

const pass = (fragmentShader, uniforms, defines = {}) =>
  new ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false, blending: NoBlending, toneMapped: false });
const target = (w, h, options) => new WebGLRenderTarget(w, h, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, ...options });

const _size = new Vector2();
const _sun = new Vector3();
const _fog = new Color();
const _view = new Vector4();

/** 反推色調：螢幕上要看到的顏色 → HDR 的亮度 */
function inverse(y, exposure) {
  const v = Math.min(0.97, Math.max(0, y));
  const a = 2.51 - 2.43 * v;
  const b = 0.59 * v - 0.03;
  return ((b + Math.sqrt(b * b + 0.56 * v * a)) / (2 * a)) * (0.6 / exposure);
}

export class RenderPipeline {
  constructor(renderer) {
    this.renderer = renderer;
    this.supported = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
    this.quad = new FullScreenQuad();
    this.lamps = Array.from({ length: MAX_LAMPS }, () => new Vector4()); // xyz 燈的位置、w 亮度
    this.lampCount = 0;
    this.tail = new Vector4(); // 玩家的尾燈：xyz 位置、w 亮度（0：沒亮）
    this.tailBack = new Vector3();
    this.car = null; // 玩家的車（動態模糊時不要糊掉）：{ matrix, half }
    this.state = { night: 0, rain: 0, wet: 0, overcast: 0, time: 0, blur: 0, sun: null, sunColor: null };
    this._previous = new Matrix4();
    this._hasPrevious = false;
    this._key = '';
    const depth = { tDepth: { value: null }, projInverse: { value: new Matrix4() }, viewInverse: { value: new Matrix4() } };
    this.depth = depth;
    this.eye = { value: new Vector3() };
    this.color = { fog: { value: new Color() } };
    this.up = pass(UP, { tMap: { value: null }, tSame: { value: null }, texel: { value: new Vector2() } });
    this.down = pass(DOWN, { tMap: { value: null }, texel: { value: new Vector2() }, first: { value: 0 } });
  }

  /** 換畫質、改大小時重建 */
  _prepare(w, h, post) {
    const key = `${w}x${h}/${JSON.stringify(post)}`;
    if (key === this._key) return;
    this._key = key;
    this._disposeTargets();
    this.scene = target(w, h, { depthBuffer: true, samples: post.msaa, depthTexture: new DepthTexture(w, h, UnsignedIntType) });
    this.lit = target(w, h);
    const hw = Math.max(1, w >> 1);
    const hh = Math.max(1, h >> 1);
    this.aux = target(hw, hh);
    this.bloomDown = [];
    this.bloomUp = [];
    for (let i = 0, bw = hw, bh = hh; i < post.bloom && Math.min(bw, bh) > 4; i++, bw >>= 1, bh >>= 1) {
      this.bloomDown.push(target(bw, bh));
      this.bloomUp.push(target(bw, bh));
    }
    this._buildPasses();
    // 步數是變數、不是寫死在程式裡：換畫質時不用重新編譯，不會卡住
    this.auxPass.uniforms.aoSteps.value = post.ao;
    this.auxPass.uniforms.shaftSteps.value = post.shafts;
    this.lightPass.uniforms.ssrSteps.value = post.ssr;
    this.lightPass.uniforms.stepGrow.value = 1 + 4.2 / Math.max(post.ssr, 1);
    this.outputPass.uniforms.blurSteps.value = post.blur;
  }

  _buildPasses() {
    if (this.auxPass) return;
    const v = (value) => ({ value });
    this.auxPass = pass(AUX, {
      ...this.depth, eye: this.eye, texel: v(new Vector2()), projScale: v(1), lamps: v(this.lamps), lampCount: v(0), lampColor: v(new Color()), sunUv: v(new Vector3()), sunColor: v(new Color()), aoSteps: v(0), shaftSteps: v(0),
    }, { LAMPS: MAX_LAMPS, AO: 16, SHAFTS: 24 });
    this.lightPass = pass(LIGHT, {
      ...this.depth, eye: this.eye, tScene: v(null), tAux: v(null), auxTexel: v(new Vector2()), proj: v(new Matrix4()), view: v(new Matrix4()), time: v(0), rain: v(0), wet: v(0), fogDensity: v(0), fogColor: this.color.fog, lamps: v(this.lamps), lampCount: v(0), lampShine: v(new Color()), tail: v(this.tail), tailBack: v(this.tailBack), ssrSteps: v(0), stepGrow: v(1),
    }, { LAMPS: MAX_LAMPS, SSR: 48 });
    this.outputPass = pass(OUTPUT, {
      ...this.depth, tMap: v(null), tBloom: v(null), bloom: v(0), exposure: v(1), night: v(0), gloom: v(0), texel: v(new Vector2()), previous: v(new Matrix4()), carInverse: v(new Matrix4()), carHalf: v(new Vector3()), blur: v(0), blurSteps: v(0),
    }, { BLUR: 10 });
  }

  _disposeTargets() {
    this.scene?.depthTexture.dispose();
    for (const t of [this.scene, this.lit, this.aux, ...(this.bloomDown ?? []), ...(this.bloomUp ?? [])]) t?.dispose();
  }

  _draw(material, to) {
    this.quad.material = material;
    this.renderer.setRenderTarget(to);
    this.quad.render(this.renderer);
  }

  /** 場景裡新出現的燈、螢幕材質也要會反推色調（每秒檢查一次） */
  _patch(scene) {
    const now = performance.now();
    if (now < (this._nextPatch ?? 0)) return;
    this._nextPatch = now + 1000;
    scene.traverse((o) => {
      if (!o.material) return;
      if (Array.isArray(o.material)) o.material.forEach(patchDisplayMaterial);
      else patchDisplayMaterial(o.material);
    });
  }

  /** 畫進 HDR 圖（霧的顏色也先反推，遠方才會和以前一樣） */
  _renderScene(scene, camera, to) {
    const { renderer } = this;
    const exposure = renderer.toneMappingExposure;
    const fog = scene.fog;
    if (fog) {
      _fog.copy(fog.color);
      fog.color.setRGB(inverse(_fog.r, exposure), inverse(_fog.g, exposure), inverse(_fog.b, exposure));
      this.color.fog.value.copy(fog.color);
    }
    hdrShared.hdrOn.value = exposure / 0.6;
    renderer.setRenderTarget(to);
    renderer.render(scene, camera);
    hdrShared.hdrOn.value = 0;
    if (fog) fog.color.copy(_fog);
  }

  render(scene, camera, post) {
    const { renderer, state } = this;
    if (!this.supported) {
      renderer.render(scene, camera);
      return;
    }
    this._patch(scene);
    renderer.getDrawingBufferSize(_size);
    this._prepare(_size.x, _size.y, post);
    hdrShared.wetAmount.value = state.wet;
    this._renderScene(scene, camera, this.scene);

    const depth = this.depth;
    depth.tDepth.value = this.scene.depthTexture;
    depth.projInverse.value.copy(camera.projectionMatrixInverse);
    depth.viewInverse.value.copy(camera.matrixWorld);
    this.eye.value.setFromMatrixPosition(camera.matrixWorld);

    const a = this.auxPass.uniforms;
    a.texel.value.set(1 / this.aux.width, 1 / this.aux.height);
    a.projScale.value = camera.projectionMatrix.elements[5] * 0.5;
    a.lampCount.value = state.night > 0.02 ? this.lampCount : 0;
    const haze = state.night * (0.012 + state.rain * 0.05 + state.overcast * 0.012); // 下雨、起霧時光暈比較濃
    a.lampColor.value.setRGB(1, 0.68, 0.36).multiplyScalar(haze);
    this._aimSun(camera, a);
    this._draw(this.auxPass, this.aux);

    const l = this.lightPass.uniforms;
    l.tScene.value = this.scene.texture;
    l.tAux.value = this.aux.texture;
    l.auxTexel.value.copy(a.texel.value);
    l.proj.value.copy(camera.projectionMatrix);
    l.view.value.copy(camera.matrixWorldInverse);
    l.lampCount.value = a.lampCount.value;
    l.lampShine.value.setRGB(1, 0.72, 0.42).multiplyScalar(state.night * 1.9);
    l.time.value = state.time % 1000;
    l.rain.value = state.rain;
    l.wet.value = state.wet;
    l.fogDensity.value = scene.fog?.density ?? 0;
    this._draw(this.lightPass, this.lit);

    this._bloom();
    const o = this.outputPass.uniforms;
    o.tMap.value = this.lit.texture;
    o.tBloom.value = this.bloomUp[0].texture;
    o.bloom.value = 0.35 + state.night * 0.55;
    o.exposure.value = renderer.toneMappingExposure;
    o.night.value = state.night;
    o.gloom.value = state.overcast;
    o.blur.value = this._hasPrevious ? state.blur : 0;
    o.previous.value.copy(this._previous);
    if (this.car) {
      o.carInverse.value.copy(this.car.matrix).invert();
      o.carHalf.value.copy(this.car.half);
    } else o.carHalf.value.setScalar(0);
    this._draw(this.outputPass, null);
    this._previous.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._hasPrevious = true;
  }

  /** 太陽在畫面裡（或附近）才有光束 */
  _aimSun(camera, u) {
    const { sun, sunColor, night, overcast } = this.state;
    u.sunUv.value.z = 0;
    if (!sun || night > 0.8) return;
    _sun.copy(sun).multiplyScalar(1000).add(this.eye.value);
    _view.set(_sun.x, _sun.y, _sun.z, 1).applyMatrix4(camera.matrixWorldInverse);
    if (_view.z > -1) return;
    const facing = -_view.z / 1000;
    _view.applyMatrix4(camera.projectionMatrix);
    const low = 1 - Math.min(1, Math.max(0, sun.y) / 0.9); // 太陽越低光束越明顯
    u.sunUv.value.set(_view.x / _view.w / 2 + 0.5, _view.y / _view.w / 2 + 0.5, facing * (0.12 + 0.5 * low) * (1 - night) * (1 - overcast * 0.9));
    if (sunColor) u.sunColor.value.copy(sunColor);
  }

  _bloom() {
    const { down, up, bloomDown, bloomUp } = this;
    let from = this.lit;
    bloomDown.forEach((to, i) => {
      down.uniforms.tMap.value = from.texture;
      down.uniforms.texel.value.set(1 / from.width, 1 / from.height);
      down.uniforms.first.value = i === 0 ? 1 : 0;
      this._draw(down, to);
      from = to;
    });
    for (let i = bloomDown.length - 2; i >= 0; i--) {
      up.uniforms.tMap.value = from.texture;
      up.uniforms.tSame.value = bloomDown[i].texture;
      up.uniforms.texel.value.set(1 / from.width, 1 / from.height);
      this._draw(up, bloomUp[i]);
      from = bloomUp[i];
    }
  }

  /** 鏡頭瞬間移動（傳送、換視角）：那一格不要動態模糊 */
  cut() {
    this._hasPrevious = false;
  }
}
