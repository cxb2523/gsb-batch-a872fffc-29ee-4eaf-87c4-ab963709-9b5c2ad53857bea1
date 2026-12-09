// Fixtures that roll the schema version back also remove later columns.
export const dropThreadHidden = `
  ALTER TABLE threads DROP COLUMN hidden;
  UPDATE events SET payload_json=json_remove(payload_json,'$.hidden') WHERE type='thread.updated';
`;
export const dropSessionModel = `${dropThreadHidden}
  ALTER TABLE sessions DROP COLUMN model;
  ALTER TABLE sessions DROP COLUMN effort;
  UPDATE events SET payload_json=json_remove(payload_json,'$.model','$.effort') WHERE type='session.updated';
`;
export const dropThreadAnchors = `${dropSessionModel}
  DROP INDEX threads_by_anchor_item;
  ALTER TABLE threads DROP COLUMN anchor_item_id;
  ALTER TABLE threads DROP COLUMN anchor_u;
  ALTER TABLE threads DROP COLUMN anchor_v;
  UPDATE events SET payload_json=json_remove(payload_json,'$.anchor_item_id','$.anchor_u','$.anchor_v')
    WHERE type='thread.updated';
`;
