-- Laminar: a wiki page's place among its siblings, from frontmatter `order:`.
-- NULL = no order; such pages come after ordered ones, by title as before.
ALTER TABLE wiki_pages ADD COLUMN sort_order INTEGER;
