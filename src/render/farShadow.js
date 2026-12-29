import { ShaderChunk } from 'three';

/**
 * [畫面] 遠處的陰影。場景有兩盞會產生陰影的方向光時，第二盞只提供陰影（顏色是黑的）：
 * 太陽照得到的地方，近的那張陰影圖範圍內用近的，外面用第二張，兩張之間慢慢換過去。
 * 只有一盞的場景（室內、低畫質）和原本一樣。
 */
export function installFarShadow() {
  const near = 'getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] )';
  const line = `directLight.color *= ( directLight.visible && receiveShadow ) ? ${near} : 1.0;`;
  const chunk = ShaderChunk.lights_fragment_begin;
  if (chunk.includes('farEdge')) return;
  if (!chunk.includes(line)) {
    console.warn('[畫面] three.js 的陰影程式變了，遠處沒有陰影');
    return;
  }
  ShaderChunk.lights_fragment_begin = chunk.replace(line, `#if NUM_DIR_LIGHT_SHADOWS == 2 && UNROLLED_LOOP_INDEX == 0
		if ( directLight.visible && receiveShadow ) {
			vec3 nearAt = abs( vDirectionalShadowCoord[ 0 ].xyz / vDirectionalShadowCoord[ 0 ].w - 0.5 );
			float farEdge = smoothstep( 0.44, 0.49, max( nearAt.x, nearAt.y ) );
			float shade = 1.0;
			if ( farEdge < 1.0 ) shade = ${near};
			if ( farEdge > 0.0 ) shade = mix( shade, getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] ), farEdge );
			directLight.color *= shade;
		}
		#elif NUM_DIR_LIGHT_SHADOWS != 2
		${line}
		#endif`);
}
