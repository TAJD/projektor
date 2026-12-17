const WS = "' ' || char(9) || char(10) || char(13)";
const NAME = `rtrim(substr(trim(x.value, ${WS}), 1, 50), ${WS})`;

const LEGACY_LABELS = `WITH labels AS (
  SELECT i.id AS issue_id, i.workspace_id, i.project_id, ${NAME} AS name, lower(${NAME}) AS name_fold,
         i.created_at AS seen_at, j.key * 1000 + x.key AS pos
  FROM issues i
  JOIN projects p ON p.id = i.project_id AND p.workspace_id = i.workspace_id,
  json_each(CASE WHEN json_valid(i.labels)
                 THEN CASE WHEN json_type(i.labels) = 'array' THEN i.labels ELSE '[]' END
                 ELSE '[]' END) j,
  json_each(CASE WHEN j.type <> 'text' THEN '[]'
                 WHEN json_valid(j.value)
                 THEN CASE WHEN json_type(j.value) = 'array' THEN j.value ELSE json_array(j.value) END
                 ELSE json_array(j.value) END) x
  WHERE i.labels <> '[]' AND x.type = 'text' AND trim(x.value, ${WS}) <> ''
)`;

const UUID_V4 = `lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6)))`;

const PALETTE_CASE = `CASE ((SELECT COUNT(*) FROM project_tags e WHERE e.project_id = n.project_id) + n.rn - 1) % 8
    WHEN 0 THEN '#e5484d' WHEN 1 THEN '#f76b15' WHEN 2 THEN '#ffb224' WHEN 3 THEN '#46a758'
    WHEN 4 THEN '#12a594' WHEN 5 THEN '#0090ff' WHEN 6 THEN '#8e4ec6' ELSE '#d6409f' END`;

export async function backfillProjectTagsFromLegacyLabels(
	db: D1Database
): Promise<{ tagsCreated: number; linksCreated: number }> {
	const [tags, links] = await db.batch([
		db.prepare(
			`${LEGACY_LABELS}
			 INSERT OR IGNORE INTO project_tags (id, workspace_id, project_id, name, name_fold, color, created_at, updated_at)
			 SELECT ${UUID_V4}, n.workspace_id, n.project_id, n.name, n.name_fold, ${PALETTE_CASE}, n.seen_at, n.seen_at
			 FROM (
			   SELECT f.*, ROW_NUMBER() OVER (PARTITION BY f.project_id ORDER BY f.seen_at, f.issue_id, f.pos) AS rn
			   FROM (
			     SELECT l.*, ROW_NUMBER() OVER (PARTITION BY l.project_id, l.name_fold ORDER BY l.seen_at, l.issue_id, l.pos) AS first_rank
			     FROM labels l
			   ) f
			   WHERE f.first_rank = 1
			     AND NOT EXISTS (SELECT 1 FROM project_tags e WHERE e.project_id = f.project_id AND e.name_fold = f.name_fold)
			 ) n`
		),
		db.prepare(
			`${LEGACY_LABELS}
			 INSERT OR IGNORE INTO issue_tags (issue_id, tag_id, workspace_id, project_id)
			 SELECT l.issue_id, t.id, l.workspace_id, l.project_id
			 FROM labels l
			 JOIN project_tags t
			   ON t.project_id = l.project_id AND t.workspace_id = l.workspace_id AND t.name_fold = l.name_fold`
		),
	]);
	return { tagsCreated: tags.meta.changes ?? 0, linksCreated: links.meta.changes ?? 0 };
}
