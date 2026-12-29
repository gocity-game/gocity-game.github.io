import { CanvasTexture, Color, DoubleSide, FrontSide, LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace } from 'three';
import { addNightFill } from '../../utils/nightFill.js';

/**
 * [主角模型] 主角的 PBR 材質。布紋、毛孔、髮束的細節貼圖在瀏覽器裡畫（不用下載）。
 *
 * - cloth：布料。細節用「綁定姿勢的座標」從三個方向投影，所以衣服不需要展 UV，動起來布紋也會跟著衣服
 * - skin：皮膚。毛孔＋光線穿透的暗部偏紅（避免塑膠感）
 * - hair：髮片，用透明的髮束貼圖切出一根一根的邊
 */
function canvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  return c;
}

function randomizer(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function texture(c, { color = false, repeat = true, anisotropy = 8 } = {}) {
  const t = new CanvasTexture(c);
  if (color) t.colorSpace = SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = RepeatWrapping;
  t.flipY = false;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = anisotropy;
  return t;
}

/** 斜紋布：r 高低、g 深淺的不均勻 */
function twill() {
  return texture(canvas(128, 128, (g, w, h) => {
    const img = g.createImageData(w, h);
    const rnd = randomizer(7);
    const blot = Array.from({ length: 64 }, () => rnd());
    const soft = (x, y) => {
      const X = (x / w) * 8;
      const Y = (y / h) * 8;
      const i = Math.floor(X);
      const j = Math.floor(Y);
      const f = (t) => t * t * (3 - 2 * t);
      const at = (a, b) => blot[(a % 8) + (b % 8) * 8];
      const u = f(X - i);
      const v = f(Y - j);
      return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const line = 0.5 + 0.5 * Math.sin(((x + y) / 8) * Math.PI * 2);
      const thread = 0.5 + 0.5 * Math.sin(((x - y) / 4) * Math.PI * 2);
      const k = (y * w + x) * 4;
      img.data[k] = 255 * (0.62 * line + 0.2 * thread + 0.18 * rnd());
      img.data[k + 1] = 255 * soft(x, y);
      img.data[k + 2] = 0;
      img.data[k + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }));
}

/** 毛孔：很多小凹點 */
function pores() {
  return texture(canvas(256, 256, (g, w) => {
    g.fillStyle = '#b4b4b4';
    g.fillRect(0, 0, w, w);
    const rnd = randomizer(31);
    for (let i = 0; i < 2600; i++) {
      const x = rnd() * w;
      const y = rnd() * w;
      const r = 1 + rnd() * 2.2;
      const v = Math.floor(rnd() < 0.7 ? 90 + rnd() * 60 : 190 + rnd() * 50);
      for (const dx of [-w, 0, w]) for (const dy of [-w, 0, w]) {
        if (x + dx < -4 || x + dx > w + 4 || y + dy < -4 || y + dy > w + 4) continue;
        g.fillStyle = `rgba(${v},${v},${v},0.5)`;
        g.beginPath();
        g.arc(x + dx, y + dy, r, 0, 7);
        g.fill();
      }
    }
  }));
}

/** 四種髮束，由左到右；上面髮根、下面髮尾（越來越稀） */
function strands() {
  const t = texture(canvas(512, 512, (g, W, H) => {
    const rnd = randomizer(99);
    const cell = W / 4;
    for (let k = 0; k < 4; k++) {
      const count = [150, 120, 95, 135][k];
      for (let i = 0; i < count; i++) {
        const x = k * cell + 7 + rnd() * (cell - 14);
        const mid = k * cell + cell * (0.35 + 0.3 * rnd());
        const len = (0.5 + 0.5 * rnd() ** 0.7) * H;
        const v = Math.floor(60 + rnd() ** 0.8 * 195);
        g.strokeStyle = `rgb(${v},${v},${v})`;
        g.lineWidth = 0.8 + rnd() * 2.4;
        g.beginPath();
        g.moveTo(x, -4);
        g.bezierCurveTo(x + (rnd() - 0.5) * 12, len * 0.35, x + (rnd() - 0.5) * 16, len * 0.7, x + (mid - x) * 0.55 + (rnd() - 0.5) * 12, len);
        g.stroke();
      }
    }
  }), { color: true, repeat: false });
  return t;
}

/** 袖子上的徽章：GO CITY 自己的三角形山形標誌 */
function emblem() {
  return texture(canvas(256, 256, (g) => {
    g.strokeStyle = '#ffffff';
    g.fillStyle = '#ffffff';
    g.lineJoin = 'round';
    g.lineWidth = 13;
    g.beginPath();
    g.moveTo(128, 34);
    g.lineTo(226, 208);
    g.lineTo(30, 208);
    g.closePath();
    g.stroke();
    // 裡面：兩座山，中間一條路
    g.beginPath();
    g.moveTo(66, 186);
    g.lineTo(128, 82);
    g.lineTo(152, 122);
    g.lineTo(126, 150);
    g.lineTo(142, 158);
    g.lineTo(116, 186);
    g.closePath();
    g.fill();
    g.beginPath();
    g.moveTo(138, 186);
    g.lineTo(166, 146);
    g.lineTo(190, 186);
    g.closePath();
    g.fill();
  }), { color: true, repeat: false });
}

let maps = null;
const shared = () => (maps ??= { twill: twill(), pores: pores(), strands: strands(), emblem: emblem() });

const BUMP = /* glsl */ `
vec3 heroBump( vec3 surf_pos, vec3 surf_norm, float h, float faceDirection ) {
  vec2 dHdxy = vec2( dFdx( h ), dFdy( h ) );
  vec3 sx = dFdx( surf_pos );
  vec3 sy = dFdy( surf_pos );
  vec3 R1 = cross( sy, surf_norm );
  vec3 R2 = cross( surf_norm, sx );
  float det = dot( sx, R1 ) * faceDirection;
  vec3 grad = sign( det ) * ( dHdxy.x * R1 + dHdxy.y * R2 );
  return normalize( abs( det ) * surf_norm - grad );
}
`;

function patch(material, key, edit) {
  const before = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBind;\nvarying vec3 vBindN;\nuniform float bindScale;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvBind = position * bindScale;\n\tvBindN = normal;');
    shader.uniforms.bindScale = material.userData.bindScale;
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vBind;\nvarying vec3 vBindN;\n${BUMP}\n//hero-common`);
    edit(shader);
  };
  material.customProgramCacheKey = () => `hero-${key}`;
  return addNightFill(material);
}

/** rib：羅紋（袖口、下襬）；plaid：格紋的第二個顏色 */
export function clothMaterial({ color = '#ffffff', roughness = 0.9, weave = 260, depth = 0.00016, rib = false, side = DoubleSide } = {}) {
  const m = new MeshStandardMaterial({ color, roughness, metalness: 0, side });
  m.userData.bindScale = { value: 1 };
  m.userData.plaid = { value: new Color(0, 0, 0) };
  m.userData.plaidOn = { value: 0 };
  return patch(m, `cloth${rib ? 'Rib' : ''}`, (shader) => {
    Object.assign(shader.uniforms, { twillMap: { value: shared().twill }, weave: { value: weave / 8 }, weaveDepth: { value: depth }, plaidColor: m.userData.plaid, plaidOn: m.userData.plaidOn });
    if (rib) shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vRib;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvRib = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('//hero-common', `
uniform sampler2D twillMap;
uniform float weave;
uniform float weaveDepth;
uniform vec3 plaidColor;
uniform float plaidOn;
${rib ? 'varying vec2 vRib;' : ''}
vec2 heroWeave() {
  vec3 w = pow( abs( normalize( vBindN ) ), vec3( 6.0 ) );
  w /= w.x + w.y + w.z;
  vec3 p = vBind * weave;
  return texture2D( twillMap, p.zy ).rg * w.x + texture2D( twillMap, p.xz ).rg * w.y + texture2D( twillMap, p.xy ).rg * w.z;
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  vec2 heroW = heroWeave();
  diffuseColor.rgb *= 0.86 + 0.2 * heroW.r + 0.1 * ( heroW.g - 0.5 );
  if ( plaidOn > 0.5 ) {
    float ang = atan( vBind.x, - vBind.z ) * 0.16;
    vec2 cell = fract( vec2( ang, vBind.y ) / 0.075 );
    float band = 0.42 * ( step( 0.5, cell.x ) + step( 0.5, cell.y ) );
    band = max( band, 0.8 * max( step( abs( cell.x - 0.25 ), 0.025 ), step( abs( cell.y - 0.25 ), 0.025 ) ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, plaidColor, band );
  }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    float h = heroW.r * weaveDepth;
    ${rib ? 'h += 0.0011 * ( 0.5 + 0.5 * sin( vRib.x * 1250.0 ) ); diffuseColor.rgb *= 0.72 + 0.28 * ( 0.5 + 0.5 * sin( vRib.x * 1250.0 ) );' : ''}
    normal = heroBump( - vViewPosition, normal, h, faceDirection );
  }`)
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n\tmaterial.specularColorBlended *= 0.6;\n\tmaterial.specularF90 = 0.5;\n\ttotalEmissiveRadiance += nightFill * 0.04;'); // 布的反光很弱；晚上黑色衣服也多一點光，不會整個人融進黑暗裡
  });
}

/** 皮膚 */
export function skinMaterial({ map = null, vertexColors = false } = {}) {
  const m = new MeshStandardMaterial({ map, vertexColors, roughness: 0.56, metalness: 0, side: FrontSide });
  m.userData.bindScale = { value: 1 };
  return patch(m, `skin${map ? 'Map' : ''}`, (shader) => {
    shader.uniforms.poreMap = { value: shared().pores };
    shader.fragmentShader = shader.fragmentShader
      .replace('//hero-common', `
uniform sampler2D poreMap;
float heroPore() {
  vec3 w = pow( abs( normalize( vBindN ) ), vec3( 4.0 ) );
  w /= w.x + w.y + w.z;
  vec3 p = vBind * 42.0;
  return texture2D( poreMap, p.zy ).r * w.x + texture2D( poreMap, p.xz ).r * w.y + texture2D( poreMap, p.xy ).r * w.z;
}`)
      // 光線穿進皮膚再出來：明暗交界的地方變柔、偏紅
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>
void RE_Direct_HeroSkin( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  float raw = dot( geometryNormal, directLight.direction );
  vec3 wrap = max( ( vec3( raw ) + vec3( 0.24, 0.07, 0.035 ) ) / vec3( 1.24, 1.07, 1.035 ), 0.0 ) - max( raw, 0.0 );
  reflectedLight.directDiffuse += max( wrap, 0.0 ) * directLight.color * BRDF_Lambert( material.diffuseContribution );
}
#undef RE_Direct
#define RE_Direct RE_Direct_HeroSkin`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\tfloat heroP = heroPore();\n\troughnessFactor = clamp( roughnessFactor + ( 0.7 - heroP ) * 0.22, 0.3, 1.0 );')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n\tnormal = heroBump( - vViewPosition, normal, heroP * 0.00026, faceDirection );');
  });
}

export function hairMaterial() {
  const m = new MeshStandardMaterial({ map: shared().strands, vertexColors: true, roughness: 0.6, metalness: 0, side: DoubleSide, alphaTest: 0.42 });
  m.userData.bindScale = { value: 1 };
  return patch(m, 'hair', (shader) => {
    shader.fragmentShader = shader.fragmentShader
      // 一根一根的深淺：近看有髮絲，不會像黏土
      .replace('#include <map_fragment>', '#include <map_fragment>\n\tfloat heroStrand = sampledDiffuseColor.g;\n\tdiffuseColor.rgb *= 0.35 + 0.95 * heroStrand * heroStrand;')
      // 遠的時候貼圖變糊，透明度的門檻跟著降低，頭髮才不會變稀
      .replace('#include <alphatest_fragment>', '\tfloat heroLod = clamp( length( fwidth( vMapUv ) ) * 60.0, 0.0, 1.0 );\n\tif ( diffuseColor.a < mix( 0.42, 0.2, heroLod ) ) discard;\n\tdiffuseColor.a = 1.0;')
      // 黑髮的反光比較弱，而且沿著頭繞一圈（天使環），不是整片發白
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n\tmaterial.specularColorBlended *= 0.15 + 0.7 * heroStrand * heroStrand;\n\tmaterial.specularF90 = 0.2;');
  });
}

export function emblemMaterial() {
  return addNightFill(new MeshStandardMaterial({ map: shared().emblem, color: '#c9ccd2', roughness: 0.75, alphaTest: 0.45, side: FrontSide, polygonOffset: true, polygonOffsetFactor: -1 }));
}

export const plainMaterial = (options) => addNightFill(new MeshStandardMaterial(options));
