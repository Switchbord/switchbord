-- BORD-FIX: Re-derive variables array from components JSONB body text
-- The variables column was populated at sync time but can be stale if the
-- template body was updated on Meta's side without a re-sync.
UPDATE templates
SET variables = (
  SELECT COALESCE(array_agg(DISTINCT match ORDER BY match), '{}')
  FROM (
    SELECT regexp_matches(
      elem->>'text',
      '\{\{(\d+)\}\}',
      'g'
    ) AS m
    FROM jsonb_array_elements(components) elem
    WHERE elem->>'text' IS NOT NULL
  ) sub
  CROSS JOIN LATERAL unnest(m) AS match
)
WHERE components IS NOT NULL
  AND jsonb_array_length(components) > 0;
