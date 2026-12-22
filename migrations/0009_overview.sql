-- 条目简介：TMDB / Bangumi 的剧情梗概（独立字段，与个人备注 / 观后感分开）
ALTER TABLE items ADD COLUMN overview TEXT NOT NULL DEFAULT '';
