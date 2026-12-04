// @ts-check

import { RuntimeError, defined, oneTimeWarning } from "@cesium/core";
import FeatureDetection from "../Core/FeatureDetection.js";
import TaskProcessor from "../Core/TaskProcessor.js";
import Axis from "./Axis.js";
import Empty3DTileContent from "./Empty3DTileContent.js";
import UrlTemplate3DTilesDataProvider from "./UrlTemplate3DTilesDataProvider.js";
import VectorGltf3DTileContent from "./VectorGltf3DTileContent.js";

/** @import Cesium3DTile from "./Cesium3DTile.js"; */
/** @import Cesium3DTileset from "./Cesium3DTileset.js"; */
/** @import FeatureLayerCollection from "./FeatureLayerCollection.js"; */
/** @import FeatureLayerProvider from "./FeatureLayerProvider.js"; */
/** @import HeightReference from "./HeightReference.js"; */
/** @import { Rectangle } from "@cesium/core"; */
/** @import Resource from "../Core/Resource.js"; */
/** @import Scene from "./Scene.js"; */

/**
 * A Mapbox Vector Tiles (MVT) data provider. Loads .mvt or .pbf tiles, converting tiles
 * dynamically (at runtime) into 3D Tiles.
 *
 * <div class="notice">
 * This object is normally not instantiated directly, use {@link MVTDataProvider.fromUrl}.
 * </div>
 *
 * @extends UrlTemplate3DTilesDataProvider
 * @implements {FeatureLayerProvider}
 * @experimental This feature is not final and is subject to change without Cesium's standard deprecation policy.
 */
class MVTDataProvider extends UrlTemplate3DTilesDataProvider {
  /**
   * Creates an MVTDataProvider from the specified URL template and options.
   *
   * @param {Resource|string} url URL template, containing {z}, {x}, and {y} placeholders.
   * @param {object} [options] Provider options.
   * @param {number} [options.minZoom=0] Minimum zoom level represented in the generated tileset.
   * @param {number} [options.maxZoom=14] Maximum zoom level represented in the generated tileset.
   * @param {Rectangle} [options.extent] Optional geographic extent in radians to constrain the generated tile tree.
   * @param {string} [options.featureIdProperty] MVT property name to use as feature ID.
   * @param {HeightReference} [options.heightReference] Drapes the decoded points, lines and polygons onto the
   *   surfaces selected by the value: {@link HeightReference.CLAMP_TO_TERRAIN} drapes onto the globe,
   *   {@link HeightReference.CLAMP_TO_3D_TILE} drapes onto 3D Tiles and models, and
   *   {@link HeightReference.CLAMP_TO_GROUND} drapes onto both. Requires <code>options.scene</code>.
   * @param {Scene} [options.scene] The scene the generated tileset is rendered in, required when
   *   <code>options.heightReference</code> is a clamping value.
   * @returns {Promise<MVTDataProvider>}
   */
  static async fromUrl(url, options) {
    return /** @type {Promise<MVTDataProvider>} */ (
      super.fromUrl(url, options)
    );
  }

  /**
   * The feature layers provided by this instance, one per MVT source layer. A layer is
   * added when the first tile containing its features loads, so layer order follows
   * tile load order; use {@link FeatureLayerCollection#getByName} to find a layer.
   *
   * @type {FeatureLayerCollection}
   * @readonly
   */
  get featureLayers() {
    return this._tileset._featureLayers;
  }

  /**
   * @returns {object}
   * @protected
   * @ignore
   */
  _createTilesetLoadOptions() {
    return {
      ...super._createTilesetLoadOptions(),
      skipLevelOfDetail: false,
      enablePick: true,
      featureIdLabel: "featureId_0",
      instanceFeatureIdLabel: "instanceFeatureId_0",
    };
  }

  /**
   * @param {Cesium3DTileset} tileset
   * @protected
   * @ignore
   */
  _configureTileset(tileset) {
    tileset._modelUpAxis = Axis.Z;
    tileset._modelForwardAxis = Axis.X;
  }

  /**
   * @returns {object}
   * @protected
   * @ignore
   */
  _createCodec() {
    const featureIdProperty = this._featureIdProperty;
    return {
      contentType: "mvt",
      missingTilePolicy: { statusCodes: [404, 204] },

      /**
       * @param {Cesium3DTileset} tileset
       * @param {Cesium3DTile} tile
       * @param {Resource} resource
       * @param {ArrayBuffer} arrayBuffer
       * @ignore
       */
      createContent: async (tileset, tile, resource, arrayBuffer) => {
        const tileCoordinates = parseTileCoordinates(
          resource.getUrlComponent(true),
        );
        // Decoding and building the glTF run in a Web Worker; the payload is not used
        // after createContent, so it is transferred rather than copied.
        const { glb, layerNames } =
          /** @type {{glb: (Uint8Array|undefined), layerNames: string[]}} */ (
            await getTaskProcessor().scheduleTask(
              {
                arrayBuffer: arrayBuffer,
                tileCoordinates: tileCoordinates,
                featureIdProperty: featureIdProperty,
              },
              [arrayBuffer],
            )
          );
        for (const name of layerNames) {
          tileset._featureLayers._getOrAddByName(name);
        }
        if (!defined(glb)) {
          if (layerNames.length === 0) {
            return new Empty3DTileContent(tileset, tile);
          }
          throw new RuntimeError(
            "Decoded MVT tile did not produce vector glTF content.",
          );
        }
        return VectorGltf3DTileContent.fromGltf(tileset, tile, resource, glb);
      },
    };
  }
}

/**
 * @param {string} url
 * @returns {{tileZ:number, tileX:number, tileY:number}}
 * @ignore
 */
function parseTileCoordinates(url) {
  const match = url.match(/\/(\d+)\/(\d+)\/(\d+)(?:\.[^/?#]+)?(?:[?#]|$)/i);
  if (!match) {
    oneTimeWarning(
      "MVTDataProvider.parseTileCoordinates",
      `MVT tile URL did not match /{z}/{x}/{y} pattern. Falling back to z/x/y = 0/0/0. URL: ${url}`,
    );
    return { tileZ: 0, tileX: 0, tileY: 0 };
  }
  return {
    tileZ: parseInt(match[1], 10),
    tileX: parseInt(match[2], 10),
    tileY: parseInt(match[3], 10),
  };
}

/**
 * Workers that decode MVT tiles, shared by all MVTDataProvider instances and created on
 * first use. Tiles are handed out in turn, so several tiles decode at the same time.
 *
 * @type {TaskProcessor[]}
 * @ignore
 */
const taskProcessors = [];
let nextTaskProcessor = 0;

/**
 * @returns {TaskProcessor}
 * @ignore
 */
function getTaskProcessor() {
  if (taskProcessors.length === 0) {
    const poolSize = MVTDataProvider._maximumDecodingConcurrency;
    for (let i = 0; i < poolSize; i++) {
      taskProcessors.push(new TaskProcessor("decodeAndBuildMVT"));
    }
  }
  const taskProcessor = taskProcessors[nextTaskProcessor];
  nextTaskProcessor = (nextTaskProcessor + 1) % taskProcessors.length;
  return taskProcessor;
}

// Maximum number of workers used to decode MVT tiles.
MVTDataProvider._maximumDecodingConcurrency = Math.max(
  1,
  Math.min(4, FeatureDetection.hardwareConcurrency - 1),
);

MVTDataProvider._parseTileCoordinates = parseTileCoordinates;

export default MVTDataProvider;
