-- Deduplicate channels: remove placeholder rows that were created by
-- ensureDefaultChannel AFTER the user saved their real channel data.
-- Step 1: Repoint all foreign keys from placeholder to real channel.
-- Step 2: Delete the placeholder row.

-- Repoint conversations
UPDATE public.conversations conv
SET channel_id = real_ch.id
FROM public.channels placeholder_ch
JOIN public.channels real_ch
  ON real_ch.workspace_id = placeholder_ch.workspace_id
  AND real_ch.phone_number_id ~ '^[0-9]+$'
  AND real_ch.id != placeholder_ch.id
WHERE conv.channel_id = placeholder_ch.id
  AND placeholder_ch.phone_number_id !~ '^[0-9]+$';

-- Repoint messages
UPDATE public.messages m
SET channel_id = real_ch.id
FROM public.channels placeholder_ch
JOIN public.channels real_ch
  ON real_ch.workspace_id = placeholder_ch.workspace_id
  AND real_ch.phone_number_id ~ '^[0-9]+$'
  AND real_ch.id != placeholder_ch.id
WHERE m.channel_id = placeholder_ch.id
  AND placeholder_ch.phone_number_id !~ '^[0-9]+$';

-- Repoint phone_number_routing
UPDATE public.phone_number_routing p
SET channel_id = real_ch.id
FROM public.channels placeholder_ch
JOIN public.channels real_ch
  ON real_ch.workspace_id = placeholder_ch.workspace_id
  AND real_ch.phone_number_id ~ '^[0-9]+$'
  AND real_ch.id != placeholder_ch.id
WHERE p.channel_id = placeholder_ch.id
  AND placeholder_ch.phone_number_id !~ '^[0-9]+$';

-- Now safe to delete the placeholder channels
DELETE FROM public.channels c
WHERE c.phone_number_id !~ '^[0-9]+$'
AND EXISTS (
    SELECT 1 FROM public.channels c2
    WHERE c2.workspace_id = c.workspace_id
      AND c2.phone_number_id ~ '^[0-9]+$'
      AND c2.id != c.id
);
