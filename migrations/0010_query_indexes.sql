-- 详情时间线与清单排序使用的复合索引。
CREATE INDEX IF NOT EXISTS idx_viewings_item_watched_id
ON viewings(item_id, watched_on DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_activity_item_created_id
ON activity_log(item_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_list_items_list_order_added
ON list_items(list_id, sort_order, added_at DESC);
