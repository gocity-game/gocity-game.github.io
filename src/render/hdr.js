import { AdditiveBlending, Material } from 'three';

/**
 * [畫面] HDR 畫面用的共用數字和材質掛鉤。
 *
 * 主畫面先畫到 HDR 圖（RenderPipeline），最後才做曝光和調色。標了 toneMapped: false 的材質
 * （燈、螢幕、招牌）本來就指定「螢幕上要看到的顏色」，所以畫進 HDR 圖時要先反推回去，最後看起來才會一樣亮；
 * 接近全白的燈反推後會很亮，光暈就是從這裡來的。
 *
 * hdrOn：正在畫 HDR 圖時是曝光值，其他時候（室內、後照鏡、水面倒影）是 0，不反推。
 */
export const hdrShared = {
  hdrOn: { value: 0 },
  wetAmount: { value: 0 }, // 路面濕的程度 0～1（RenderPipeline 每格更新）
};

const INVERSE = /* glsl */ `
#include <tonemapping_fragment>
if ( hdrOn > 0.0 ) {
  vec3 hdrY = clamp( gl_FragColor.rgb, 0.0, 0.97 );
  vec3 hdrA = 2.51 - 2.43 * hdrY;
  vec3 hdrB = 0.59 * hdrY - 0.03;
  gl_FragColor.rgb = ( hdrB + sqrt( hdrB * hdrB + 0.56 * hdrY * hdrA ) ) / ( 2.0 * hdrA * hdrOn );
  gl_FragColor.rgb *= 1.0 + hdrGain * smoothstep( 0.2, 0.75, max( hdrY.r, max( hdrY.g, hdrY.b ) ) );
}`;

const LAMP = /(Tail|Brake|DRL|LowBeam|Indicator|Reverse)/; // 車燈：真的會發亮、暈開
const own = new WeakMap(); // 材質 → 遊戲自己設的 onBeforeCompile
const nothing = () => {};

/** 只要呼叫一次（建立繪圖器之前）：之後建立的所有材質都會經過這裡 */
export function installMaterialHook() {
  if (Material.prototype.__hdrHook) return;
  Material.prototype.__hdrHook = true;
  const baseKey = function () {
    return (own.get(this) ?? nothing).toString();
  };
  const keys = new WeakMap();
  Object.defineProperty(Material.prototype, 'onBeforeCompile', {
    configurable: true,
    get() {
      return own.get(this) ?? nothing;
    },
    set(fn) {
      own.set(this, fn);
    },
  });
  // three.js 編譯前先問 customProgramCacheKey、再呼叫 onBeforeCompile；反推色調的材質要分開存
  Object.defineProperty(Material.prototype, 'customProgramCacheKey', {
    configurable: true,
    get() {
      const key = keys.get(this) ?? baseKey;
      return () => `${key.call(this)}${this.toneMapped === false ? '|hdr' : ''}`;
    },
    set(fn) {
      keys.set(this, fn);
    },
  });
}

/** toneMapped: false 的材質：畫進 HDR 圖時反推色調（RenderPipeline 在第一次畫之前對整個場景呼叫） */
export function patchDisplayMaterial(material) {
  if (material.toneMapped !== false || material.isShaderMaterial || material.userData.hdrPatched) return;
  material.userData.hdrPatched = true;
  const before = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    shader.uniforms.hdrOn = hdrShared.hdrOn;
    shader.uniforms.hdrGain = { value: material.userData.hdrGain ?? (LAMP.test(material.name) ? 5 : material.blending === AdditiveBlending ? 2 : 0) };
    shader.fragmentShader = `uniform float hdrOn;\nuniform float hdrGain;\n${shader.fragmentShader.replace('#include <tonemapping_fragment>', INVERSE)}`;
  };
  material.needsUpdate = true;
}

/**
 * 會濕的地面：積水的地方變深、變光滑；濕的程度寫在 alpha，後製的倒影（SSR）只畫在這些地方。
 */
export function patchWetMaterial(material) {
  if (material.userData.wetPatched) return;
  material.userData.wetPatched = true;
  const before = material.onBeforeCompile;
  const beforeKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    shader.uniforms.wetAmount = hdrShared.wetAmount;
    shader.uniforms.hdrOn = hdrShared.hdrOn;
    shader.vertexShader = `varying vec3 vWetPos;\n${shader.vertexShader.replace(
      '#include <fog_vertex>',
      '#include <fog_vertex>\n  vWetPos = cameraPosition + mvPosition.xyz * mat3( viewMatrix );',
    )}`;
    shader.fragmentShader = `uniform float wetAmount;
uniform float hdrOn;
varying vec3 vWetPos;
float wetHash( vec2 p ) { return fract( sin( dot( mod( p, 1024.0 ), vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
float wetNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( wetHash( i ), wetHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( wetHash( i + vec2( 0.0, 1.0 ) ), wetHash( i + 1.0 ), f.x ), f.y );
}
${shader.fragmentShader
  .replace(
    '#include <roughnessmap_fragment>',
    /* glsl */ `#include <roughnessmap_fragment>
  {
    // 近看有石子、裂縫和補丁；遠了慢慢變平
    vec2 g = vWetPos.xz;
    float fine = 1.0 - clamp( length( fwidth( g ) ) * 14.0, 0.0, 1.0 );
    float grain = wetNoise( g * 55.0 ) * 0.6 + wetNoise( g * 120.0 ) * 0.4;
    diffuseColor.rgb *= 1.0 + ( grain - 0.5 ) * 0.5 * fine;
    float stain = wetNoise( g * 0.31 ) * 0.6 + wetNoise( g * 1.3 ) * 0.4;
    diffuseColor.rgb *= ( 0.92 + 0.16 * stain ) * vec3( 1.07, 1.0, 0.9 );
    float line = abs( wetNoise( g * 0.55 + wetNoise( g * 2.6 ) * 0.5 ) - 0.5 );
    diffuseColor.rgb *= 1.0 - 0.4 * ( 1.0 - smoothstep( 0.0, 0.012, line ) ) * step( 0.55, wetNoise( g * 0.07 ) ) * ( 1.0 - clamp( length( fwidth( g ) ) * 5.0, 0.0, 1.0 ) );
  }
  float wetPuddle = 0.0;
  if ( wetAmount > 0.001 ) {
    float wetN = wetNoise( vWetPos.xz * 0.19 ) * 0.6 + wetNoise( vWetPos.xz * 0.63 ) * 0.28 + wetNoise( vWetPos.xz * 2.7 ) * 0.12;
    wetPuddle = wetAmount * mix( 0.42, 1.0, smoothstep( 0.4, 0.62, wetN ) );
    roughnessFactor = mix( roughnessFactor, 0.07, wetPuddle * 0.85 );
    diffuseColor.rgb *= 1.0 - 0.35 * wetPuddle;
  }`,
  )
  .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n  if ( hdrOn > 0.0 ) gl_FragColor.a = 1.0 - wetPuddle;')}`;
  };
  material.customProgramCacheKey = () => `${beforeKey}|wet`;
  material.needsUpdate = true;
}
