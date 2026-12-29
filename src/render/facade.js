/**
 * [畫面] 建築外牆：窗戶不再是一張模糊的貼圖，而是每個像素現算。
 * 窗戶往內縮（從旁邊看有厚度）、玻璃後面看得到房間（天花板、地板、後牆、窗簾），
 * 每一戶晚上開不開燈、燈光偏黃或偏白都不一樣。遠到看不清楚時慢慢換成平均的顏色，才不會閃爍。
 *
 * 沿用原本的 UV（u：第幾個窗格／8，v：第幾層／8）和頂點顏色（每棟不一樣，拿來當亂數種子），
 * 所以信義區和北台灣的建築都能直接套用。公寓的牆照舊用貼圖（立體鐵窗要對得上），只把晚上的燈調自然。
 */
const STYLES = {
  // window：窗戶在一格裡的範圍（左、下、右、上）；glassy：玻璃多像鏡子；lit：晚上幾成的窗戶亮著
  glass: { window: [0.02, 0.17, 0.98, 0.985], recess: 0.05, glassy: 0.62, lit: 0.36, panel: 0.35 },
  office: { window: [0.05, 0.27, 0.95, 0.86], recess: 0.22, glassy: 0.3, lit: 0.42, panel: 0.8 },
  // 台北 101：藍綠色的玻璃帷幕
  tower: { window: [0.03, 0.2, 0.97, 0.98], recess: 0.05, glassy: 0.6, lit: 0.4, panel: 0.5, tint: [0.12, 0.27, 0.27] },
  brick: { window: [0.22, 0.25, 0.78, 0.82], recess: 0.24, glassy: 0.12, lit: 0.38, panel: 1 },
};

const f = (v) => v.toFixed(4);

const HEAD = /* glsl */ `
varying vec3 vFacadePos;
float facadeHash( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
float facadeBox( vec2 p, vec4 r, vec2 w ) {
  vec2 a = clamp( ( p - r.xy ) / w + 0.5, 0.0, 1.0 ) * clamp( ( r.zw - p ) / w + 0.5, 0.0, 1.0 );
  return a.x * a.y;
}
vec3 facadeLamp( float h ) { return h < 0.55 ? vec3( 1.0, 0.62, 0.3 ) : h < 0.85 ? vec3( 1.0, 0.82, 0.58 ) : vec3( 0.72, 0.88, 1.0 ); }
`;

const body = (s) => /* glsl */ `#include <color_fragment>
  vec3 facadeGlow = vec3( 0.0 );
  float facadeGlass = 0.0;
  {
    vec2 cell = vMapUv * 8.0;
    vec2 fw = max( fwidth( cell ), vec2( 1e-4 ) );
    vec2 id = floor( cell );
    vec2 at = cell - id;
    #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
    vec3 own = vColor.rgb;
    #else
    vec3 own = vec3( 0.9 );
    #endif
    float seed = facadeHash( floor( own.rg * 255.0 + 0.5 ) + floor( own.b * 255.0 + 0.5 ) * 0.37 );
    vec4 win = vec4( ${s.window.map(f).join(', ')} );
    win.xz += vec2( 0.05, - 0.05 ) * ( seed - 0.5 );
    win.y += 0.08 * ( facadeHash( vec2( seed, 3.0 ) ) - 0.5 );

    vec3 n = normalize( vNormal * mat3( viewMatrix ) );
    vec3 side = normalize( cross( vec3( 0.0, 1.0, 0.0 ), n ) + vec3( 1e-5, 0.0, 0.0 ) );
    float along = dot( vFacadePos, side );
    float flip = dFdx( cell.x ) * dFdx( along ) + dFdy( cell.x ) * dFdy( along ) < 0.0 ? - 1.0 : 1.0;
    vec3 ray = normalize( vFacadePos - cameraPosition );
    vec3 d = vec3( dot( ray, side ) * flip / 3.0, ray.y / 3.5, max( - dot( ray, n ), 0.04 ) / 3.5 );
    float far = clamp( max( fw.x, fw.y ) * 1.6 - 0.25, 0.0, 1.0 );

    // 牆：面板接縫、直的水痕、深淺不一
    vec3 wall = diffuse * own * ${f(s.panel)};
    vec2 joint = smoothstep( vec2( 0.0 ), fw + 0.012, at ) * smoothstep( vec2( 0.0 ), fw + 0.012, 1.0 - at );
    wall *= mix( 0.72, 1.0, mix( joint.x * joint.y, 0.95, far ) );
    wall *= 0.9 + 0.2 * facadeHash( id + seed * 91.0 ) * ( 1.0 - far );
    wall *= 1.0 - 0.16 * facadeHash( vec2( floor( along * 5.0 ), seed ) ) * smoothstep( 1.0, 0.2, at.y ) * ( 1.0 - clamp( fw.x * 4.0, 0.0, 1.0 ) );

    // 窗戶往內縮：開口在牆面上，玻璃在後面
    float open = facadeBox( at, win, fw );
    vec2 inner = at + d.xy * ( ${f(s.recess / 3.5)} / d.z ) * ( 1.0 - far );
    float pane = facadeBox( inner, win, fw );
    vec2 size = win.zw - win.xy;
    vec2 q = ( inner - win.xy ) / size;
    // 窗框和中間的直料
    float bar = min( min( q.x, 1.0 - q.x ) * size.x, min( q.y, 1.0 - q.y ) * size.y );
    bar = min( bar, abs( q.x - 0.5 ) * size.x );
    float frame = ( 1.0 - smoothstep( 0.012, 0.012 + fw.x + 0.004, bar ) ) * ( 1.0 - far );

    // 房間：從玻璃往裡面看，打到天花板、地板、側牆或後牆
    vec3 p = vec3( clamp( q, 0.0, 1.0 ), 0.0 );
    vec3 hit = vec3( ( step( 0.0, d.x ) - p.x ) / ( abs( d.x ) < 1e-4 ? 1e-4 : d.x ), ( step( 0.0, d.y ) - p.y ) / ( abs( d.y ) < 1e-4 ? 1e-4 : d.y ), 1.25 / d.z );
    float t = min( hit.x, min( hit.y, hit.z ) );
    vec3 e = p + d * t;
    float room = facadeHash( id * 1.37 + seed * 57.0 );
    vec3 paint = mix( vec3( 0.62, 0.56, 0.48 ), vec3( 0.5, 0.56, 0.62 ), facadeHash( id + 9.0 ) );
    vec3 inside = paint * ( t == hit.z ? 0.75 : t == hit.y ? ( d.y > 0.0 ? 1.0 : 0.35 ) : 0.55 );
    if ( t == hit.y && d.y > 0.0 ) inside += 2.6 * step( abs( e.x - 0.5 ), 0.09 ) * step( abs( e.z - 0.6 ), 0.3 );
    if ( t == hit.z ) inside *= 1.0 - 0.6 * step( e.y, 0.36 + 0.2 * facadeHash( id + floor( e.x * 4.0 ) ) ); // 家具
    inside *= 1.0 - 0.35 * e.z;
    float shade = facadeHash( id * 2.1 + seed * 13.0 );
    float curtain = shade > 0.55 ? step( q.y, 1.0 ) * step( 1.0 - ( shade - 0.55 ) * 1.6, q.y ) : 0.0;
    inside = mix( inside, vec3( 0.85, 0.78, 0.66 ) * ( 0.75 + 0.15 * sin( q.x * 70.0 ) * ( 1.0 - far ) ), curtain * 0.85 );
    inside = mix( inside, vec3( 0.5, 0.45, 0.38 ), far );

    float floorLit = step( 0.82, facadeHash( vec2( id.y, seed * 31.0 ) ) ) * 0.35; // 整層還在加班
    float lit = step( 1.0 - ${f(s.lit)} - floorLit, room );
    float strength = 0.35 + 0.9 * facadeHash( id + 4.0 );
    vec3 glow = facadeLamp( facadeHash( id * 0.73 + seed ) ) * inside * strength * lit;
    vec3 meanGlow = vec3( 1.0, 0.76, 0.5 ) * 0.36 * ${f(s.lit)};
    glow = mix( glow, meanGlow, clamp( max( fw.x, fw.y ) * 0.8 - 0.6, 0.0, 1.0 ) );

    float glassArea = open * pane * ( 1.0 - frame );
    vec3 metal = mix( vec3( 0.1, 0.11, 0.12 ), wall * 0.6, 0.4 );
    vec3 tint = mix( vec3( 0.16, 0.24, 0.28 ), vec3( 0.22, 0.22, 0.24 ), seed );
    ${s.tint ? `tint = vec3( ${s.tint.map(f).join(', ')} );` : ''}
    vec3 color = mix( wall, mix( wall * 0.45, metal, frame ), open );
    diffuseColor.rgb = mix( color, mix( inside * 0.1, tint * ( 0.8 + 0.4 * room ), ${f(s.glassy)} ), glassArea );
    facadeGlow = glow * glassArea * 1.25;
    facadeGlass = glassArea;
  }`;

/** style：glass／office／brick／apartment */
export function patchFacade(material, style) {
  const s = STYLES[style];
  if (material.userData.facade) return;
  material.userData.facade = style;
  if (!s) {
    // 公寓：貼圖的燈太黃太亮，改成比較自然的燈光色
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n  { float m = max( totalEmissiveRadiance.r, max( totalEmissiveRadiance.g, totalEmissiveRadiance.b ) ); totalEmissiveRadiance = mix( totalEmissiveRadiance, vec3( 1.0, 0.7, 0.42 ) * m, 0.65 ) * 0.62; }',
      );
    };
    material.customProgramCacheKey = () => 'facade-apartment';
    return;
  }
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `varying vec3 vFacadePos;\n${shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vFacadePos = cameraPosition + mvPosition.xyz * mat3( viewMatrix );')}`;
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${HEAD}\nvoid main() {`)
      .replace('#include <map_fragment>', '')
      .replace('#include <color_fragment>', body(s).replace('#include <color_fragment>', ''))
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix( 0.82, 0.06, facadeGlass );')
      .replace('#include <metalnessmap_fragment>', `float metalnessFactor = facadeGlass * ${f(s.glassy)};`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= facadeGlow;');
  };
  material.customProgramCacheKey = () => `facade-${style}`;
}
