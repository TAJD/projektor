DROP TABLE IF EXISTS _proj309_template_backfill;

CREATE TABLE _proj309_template_backfill (
  project_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  sfx TEXT NOT NULL,
  parent_id TEXT NOT NULL,
  author_id TEXT NOT NULL
);

INSERT INTO _proj309_template_backfill (project_id, workspace_id, sfx, parent_id, author_id)
SELECT
  p.id,
  p.workspace_id,
  CASE WHEN EXISTS (
      SELECT 1 FROM wiki_pages w
      WHERE w.workspace_id = p.workspace_id AND w.deleted_at IS NULL
        AND w.slug IN ('page-templates-' || lower(p.key), 'templates-runbook-' || lower(p.key),
                       'templates-adr-' || lower(p.key), 'templates-spec-' || lower(p.key)))
    OR EXISTS (SELECT 1 FROM projects q WHERE q.workspace_id = p.workspace_id AND q.id <> p.id AND upper(q.key) = upper(p.key))
    THEN '-' || lower(p.key) || '-' || lower(substr(p.id, 1, 8))
    ELSE '-' || lower(p.key) END,
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6))),
  (SELECT m.user_id FROM workspace_members m WHERE m.workspace_id = p.workspace_id
   ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.user_id LIMIT 1)
FROM projects p
WHERE EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = p.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM wiki_pages t WHERE t.project_id = p.id AND t.is_template = 1 AND t.deleted_at IS NULL);

INSERT INTO wiki_pages (id, search_rowid, workspace_id, project_id, slug, title, title_fold, content, parent_id,
  created_by_id, updated_by_id, created_at, updated_at, tags, owners, type, status, is_template)
SELECT b.parent_id, 1099511627776 + abs(random() % 4503599627370496), b.workspace_id, b.project_id,
  'page-templates' || b.sfx, 'Templates', 'templates', '', NULL,
  b.author_id, b.author_id, CAST(strftime('%s', 'now') AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER),
  '[]', '[]', NULL, NULL, 0
FROM _proj309_template_backfill b
WHERE NOT EXISTS (SELECT 1 FROM wiki_pages w WHERE w.workspace_id = b.workspace_id AND w.slug = 'page-templates' || b.sfx AND w.deleted_at IS NULL);

INSERT INTO wiki_fts (rowid, page_id, workspace_id, title, content, tags)
SELECT w.search_rowid, w.id, w.workspace_id, w.title, w.content, ''
FROM wiki_pages w JOIN _proj309_template_backfill b ON w.id = b.parent_id;

INSERT INTO wiki_pages (id, search_rowid, workspace_id, project_id, slug, title, title_fold, content, parent_id,
  created_by_id, updated_by_id, created_at, updated_at, tags, owners, type, status, is_template)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6))),
  1099511627776 + abs(random() % 4503599627370496), b.workspace_id, b.project_id,
  'templates-runbook' || b.sfx, 'Runbook Template', 'runbook template',
  char(45, 45, 45) || char(10) || 'type: runbook' || char(10) || 'status: draft' || char(10) || 'template: true' || char(10) ||
  char(45, 45, 45) || char(10) ||
'# Runbook: [Title]

## Purpose

What this runbook is for and when to use it.

## Preconditions

-

## Steps

1.
2.
3.

## Rollback

## Verification
',
  (SELECT w.id FROM wiki_pages w WHERE w.id = b.parent_id),
  b.author_id, b.author_id, CAST(strftime('%s', 'now') AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER),
  '[]', '[]', 'runbook', 'draft', 1
FROM _proj309_template_backfill b
WHERE NOT EXISTS (SELECT 1 FROM wiki_pages w WHERE w.workspace_id = b.workspace_id AND w.slug = 'templates-runbook' || b.sfx AND w.deleted_at IS NULL);

INSERT INTO wiki_pages (id, search_rowid, workspace_id, project_id, slug, title, title_fold, content, parent_id,
  created_by_id, updated_by_id, created_at, updated_at, tags, owners, type, status, is_template)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6))),
  1099511627776 + abs(random() % 4503599627370496), b.workspace_id, b.project_id,
  'templates-adr' || b.sfx, 'ADR Template', 'adr template',
  char(45, 45, 45) || char(10) || 'type: adr' || char(10) || 'status: draft' || char(10) || 'template: true' || char(10) ||
  char(45, 45, 45) || char(10) ||
'# ADR NNNN: [Title]

## Status

Proposed

## Context

## Decision

## Consequences
',
  (SELECT w.id FROM wiki_pages w WHERE w.id = b.parent_id),
  b.author_id, b.author_id, CAST(strftime('%s', 'now') AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER),
  '[]', '[]', 'adr', 'draft', 1
FROM _proj309_template_backfill b
WHERE NOT EXISTS (SELECT 1 FROM wiki_pages w WHERE w.workspace_id = b.workspace_id AND w.slug = 'templates-adr' || b.sfx AND w.deleted_at IS NULL);

INSERT INTO wiki_pages (id, search_rowid, workspace_id, project_id, slug, title, title_fold, content, parent_id,
  created_by_id, updated_by_id, created_at, updated_at, tags, owners, type, status, is_template)
SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
    substr(lower(hex(randomblob(2))), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' ||
    lower(hex(randomblob(6))),
  1099511627776 + abs(random() % 4503599627370496), b.workspace_id, b.project_id,
  'templates-spec' || b.sfx, 'Spec Template', 'spec template',
  char(45, 45, 45) || char(10) || 'type: spec' || char(10) || 'status: draft' || char(10) || 'template: true' || char(10) ||
  char(45, 45, 45) || char(10) ||
'# [Feature] Spec

## Problem

## Goals

## Non-goals

## Design

## Open questions
',
  (SELECT w.id FROM wiki_pages w WHERE w.id = b.parent_id),
  b.author_id, b.author_id, CAST(strftime('%s', 'now') AS INTEGER), CAST(strftime('%s', 'now') AS INTEGER),
  '[]', '[]', 'spec', 'draft', 1
FROM _proj309_template_backfill b
WHERE NOT EXISTS (SELECT 1 FROM wiki_pages w WHERE w.workspace_id = b.workspace_id AND w.slug = 'templates-spec' || b.sfx AND w.deleted_at IS NULL);

DROP TABLE _proj309_template_backfill;
