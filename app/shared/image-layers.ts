import { imageLayerSchema, type ImageLayer } from './schemas/item.js';
export const layerChangesSchema = imageLayerSchema
  .pick({ visible: true, opacity: true, z: true, name: true, archived_at: true })
  .partial();
export const visibleLayers = (layers: ImageLayer[]) =>
  layers.filter((l) => l.visible && l.opacity > 0 && !l.archived_at);
export function compositeParts(layers: ImageLayer[]) {
  return layers.map(({ id: layer_id, name, blob_sha, opacity, z, created_by }) => ({
    layer_id,
    name,
    blob_sha,
    opacity,
    z,
    created_by,
  }));
}
