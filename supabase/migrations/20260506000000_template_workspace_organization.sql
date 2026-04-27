-- Workspace-level template organization for operator-facing template pickers.
-- Meta's template slug remains in templates.name; pretty_name is Switchbord UI copy.
ALTER TABLE public.templates
  ADD COLUMN IF NOT EXISTS pretty_name text,
  ADD COLUMN IF NOT EXISTS workspace_display_order integer,
  ADD COLUMN IF NOT EXISTS workspace_hidden boolean NOT NULL DEFAULT false;

UPDATE public.templates
SET workspace_display_order = COALESCE(workspace_display_order, seeded.display_order)
FROM (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY workspace_id
      ORDER BY
        CASE locale
          WHEN 'it' THEN 0
          WHEN 'it_IT' THEN 0
          WHEN 'en_US' THEN 1
          WHEN 'en' THEN 1
          ELSE 2
        END,
        CASE category
          WHEN 'utility' THEN 0
          WHEN 'marketing' THEN 1
          WHEN 'authentication' THEN 2
          ELSE 3
        END,
        name
    ) - 1 AS display_order
  FROM public.templates
) AS seeded
WHERE public.templates.id = seeded.id
  AND public.templates.workspace_display_order IS NULL;

CREATE INDEX IF NOT EXISTS templates_workspace_order_idx
  ON public.templates (workspace_id, workspace_hidden, workspace_display_order, locale, category);
