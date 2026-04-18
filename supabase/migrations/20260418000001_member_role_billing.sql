begin;

-- BORD-275: expand member_role enum with alpha canonical roles.
-- NOTE: ALTER TYPE ... ADD VALUE must be isolated from schema objects
-- that reference new values in the same migration transaction.
alter type public.member_role add value if not exists 'billing';
alter type public.member_role add value if not exists 'user';

commit;
