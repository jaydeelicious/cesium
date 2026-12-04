import { defined } from "@cesium/core";
import buildVectorGltfFromMVT from "../Scene/buildVectorGltfFromMVT.js";
import decodeMVT from "../Scene/decodeMVT.js";
import createTaskProcessorWorker from "./createTaskProcessorWorker.js";

/**
 * Decodes one MVT tile and builds its vector glTF, off the main thread.
 *
 * @param {object} parameters
 * @param {ArrayBuffer} parameters.arrayBuffer The MVT tile payload.
 * @param {{tileZ:number, tileX:number, tileY:number}} parameters.tileCoordinates The tile coordinates.
 * @param {string} [parameters.featureIdProperty] MVT property name to use as feature ID.
 * @param {Array<ArrayBuffer>} transferableObjects Filled with the buffers to transfer back.
 * @returns {{glb: (Uint8Array|undefined), layerNames: string[]}} The GLB, if any, and the
 *   names of the source layers that have features.
 * @private
 */
function decodeAndBuildMVT(parameters, transferableObjects) {
  const decodedTile = decodeMVT(parameters.arrayBuffer);

  const layerNames = [];
  for (const layer of decodedTile.layers) {
    if (layer.features.length > 0) {
      layerNames.push(layer.name);
    }
  }

  const glb = buildVectorGltfFromMVT(decodedTile, parameters.tileCoordinates, {
    featureIdProperty: parameters.featureIdProperty,
  });
  if (defined(glb)) {
    transferableObjects.push(glb.buffer);
  }

  return {
    glb: glb,
    layerNames: layerNames,
  };
}

export default createTaskProcessorWorker(decodeAndBuildMVT);
