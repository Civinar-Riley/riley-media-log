-- 多值字段倒排索引：tags / regions / authors / directors / actors
-- JSON 列仍是唯一数据源；触发器保持索引同步，读取端改走索引避免反复 json_each 全表展开。

CREATE TABLE item_field_values (
  item_id INTEGER NOT NULL,
  field   TEXT    NOT NULL,
  value   TEXT    NOT NULL,
  PRIMARY KEY (item_id, field, value)
);

CREATE INDEX idx_item_field_values_lookup ON item_field_values(field, value, item_id);

-- 回填已有数据（同一字段内去重由 INSERT OR IGNORE 处理）
INSERT OR IGNORE INTO item_field_values (item_id, field, value)
SELECT i.id, 'tags', je.value FROM items i, json_each(i.tags) je WHERE typeof(je.value) = 'text'
UNION ALL
SELECT i.id, 'regions', je.value FROM items i, json_each(i.regions) je WHERE typeof(je.value) = 'text'
UNION ALL
SELECT i.id, 'authors', je.value FROM items i, json_each(i.authors) je WHERE typeof(je.value) = 'text'
UNION ALL
SELECT i.id, 'directors', je.value FROM items i, json_each(i.directors) je WHERE typeof(je.value) = 'text'
UNION ALL
SELECT i.id, 'actors', je.value FROM items i, json_each(i.actors) je WHERE typeof(je.value) = 'text';

CREATE TRIGGER trg_items_fields_after_insert AFTER INSERT ON items
BEGIN
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'tags', value FROM json_each(NEW.tags) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'regions', value FROM json_each(NEW.regions) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'authors', value FROM json_each(NEW.authors) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'directors', value FROM json_each(NEW.directors) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'actors', value FROM json_each(NEW.actors) WHERE typeof(value) = 'text';
END;

CREATE TRIGGER trg_items_fields_after_update AFTER UPDATE OF tags, regions, authors, directors, actors ON items
BEGIN
  DELETE FROM item_field_values
  WHERE item_id = NEW.id AND field IN ('tags', 'regions', 'authors', 'directors', 'actors');
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'tags', value FROM json_each(NEW.tags) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'regions', value FROM json_each(NEW.regions) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'authors', value FROM json_each(NEW.authors) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'directors', value FROM json_each(NEW.directors) WHERE typeof(value) = 'text';
  INSERT OR IGNORE INTO item_field_values (item_id, field, value)
  SELECT NEW.id, 'actors', value FROM json_each(NEW.actors) WHERE typeof(value) = 'text';
END;

CREATE TRIGGER trg_items_fields_after_delete AFTER DELETE ON items
BEGIN
  DELETE FROM item_field_values WHERE item_id = OLD.id;
END;
