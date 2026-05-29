#!/usr/bin/env python3
import csv
import os
import sys
from pathlib import Path
from datetime import datetime
from urllib.parse import urlparse, parse_qsl, urlencode, urlunparse

import psycopg2
import psycopg2.extras


def require_env(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise SystemExit(f"Missing required env var: {name}")
    return value


def ssl_require(url: str) -> str:
    parsed = urlparse(url)
    q = dict(parse_qsl(parsed.query, keep_blank_values=True))
    q["sslmode"] = "require"
    return urlunparse(parsed._replace(query=urlencode(q)))


DETAIL_SQL = r"""
with reached as (
  select
    ca.id as campaign_id,
    ca.name as campaign_name,
    ca.status::text as campaign_status,
    ca.audience as campaign_audience,
    ca.created_at as campaign_created_at,
    ca.metadata->>'batchKey' as campaign_batch_key,
    ca.metadata->>'slug' as campaign_slug,
    cr.id as campaign_recipient_id,
    cr.contact_id,
    co.name as contact_name,
    co.email as email,
    co.phone_e164 as contact_phone_e164,
    co.wa_id as contact_wa_id,
    case
      when nullif(m.payload #>> '{dispatchResponse,contacts,0,wa_id}','') is not null
        then '+' || regexp_replace(m.payload #>> '{dispatchResponse,contacts,0,wa_id}', '[^0-9]', '', 'g')
      when nullif(co.wa_id,'') is not null
        then '+' || regexp_replace(co.wa_id, '[^0-9]', '', 'g')
      when nullif(m.payload #>> '{dispatchRequest,to}','') is not null and (m.payload #>> '{dispatchRequest,to}') not like '%*%'
        then m.payload #>> '{dispatchRequest,to}'
      when nullif(co.phone_e164,'') is not null and co.phone_e164 not like '%*%'
        then co.phone_e164
      else co.phone_e164
    end as reached_phone_e164,
    cr.status::text as recipient_status,
    m.status::text as message_status,
    m.id as message_id,
    m.provider_message_id,
    m.template_name,
    m.payload->>'templateLocale' as template_locale,
    m.payload->>'lastProviderStatus' as last_provider_status,
    nullif(m.payload->>'lastProviderTimestamp','')::timestamptz as last_provider_timestamp,
    m.created_at as message_created_at,
    cr.delivered_at,
    cr.read_at,
    cr.responded_at,
    cr.response_button_id,
    cr.response_button_title
  from campaign_recipients cr
  join campaigns ca on ca.id = cr.campaign_id
  join contacts co on co.id = cr.contact_id
  join messages m on m.id = cr.message_id
  where m.direction::text = 'outbound'
    and m.provider_message_id is not null
    and (
      cr.status::text in ('accepted','sent','delivered','read')
      or m.status::text in ('accepted','sent','delivered','read')
    )
)
select
  campaign_name,
  campaign_id,
  campaign_status,
  campaign_audience,
  campaign_batch_key,
  campaign_slug,
  campaign_created_at,
  campaign_recipient_id,
  contact_id,
  contact_name,
  reached_phone_e164,
  contact_phone_e164 as contact_phone_source,
  contact_wa_id,
  email,
  recipient_status,
  message_status,
  last_provider_status,
  message_created_at,
  last_provider_timestamp,
  delivered_at,
  read_at,
  responded_at,
  response_button_id,
  response_button_title,
  template_name,
  template_locale,
  provider_message_id,
  message_id
from reached
order by campaign_created_at, campaign_name, message_created_at
"""

UNIQUE_SQL = r"""
with reached as (
  select
    ca.id as campaign_id,
    ca.name as campaign_name,
    co.id as contact_id,
    co.name as contact_name,
    co.email as email,
    co.phone_e164 as contact_phone_e164,
    co.wa_id as contact_wa_id,
    case
      when nullif(m.payload #>> '{dispatchResponse,contacts,0,wa_id}','') is not null
        then '+' || regexp_replace(m.payload #>> '{dispatchResponse,contacts,0,wa_id}', '[^0-9]', '', 'g')
      when nullif(co.wa_id,'') is not null
        then '+' || regexp_replace(co.wa_id, '[^0-9]', '', 'g')
      when nullif(m.payload #>> '{dispatchRequest,to}','') is not null and (m.payload #>> '{dispatchRequest,to}') not like '%*%'
        then m.payload #>> '{dispatchRequest,to}'
      when nullif(co.phone_e164,'') is not null and co.phone_e164 not like '%*%'
        then co.phone_e164
      else co.phone_e164
    end as reached_phone_e164,
    m.created_at as message_created_at,
    coalesce(nullif(m.payload->>'lastProviderTimestamp','')::timestamptz, m.created_at) as reached_at,
    m.status::text as message_status,
    cr.status::text as recipient_status
  from campaign_recipients cr
  join campaigns ca on ca.id = cr.campaign_id
  join contacts co on co.id = cr.contact_id
  join messages m on m.id = cr.message_id
  where m.direction::text = 'outbound'
    and m.provider_message_id is not null
    and (
      cr.status::text in ('accepted','sent','delivered','read')
      or m.status::text in ('accepted','sent','delivered','read')
    )
), normalized as (
  select coalesce(nullif(reached_phone_e164,''), contact_id::text) as number_key, *
  from reached
)
select
  number_key as reached_phone_e164,
  min(contact_phone_e164) as contact_phone_source,
  min(contact_wa_id) as contact_wa_id,
  min(contact_id::text) as any_contact_id,
  string_agg(distinct nullif(contact_name,''), ' | ' order by nullif(contact_name,'')) as contact_names,
  string_agg(distinct nullif(email,''), ' | ' order by nullif(email,'')) as emails,
  count(*) as reached_send_count,
  count(distinct campaign_id) as campaigns_reached_count,
  min(reached_at) as first_reached_at,
  max(reached_at) as last_reached_at,
  string_agg(distinct campaign_name, ' | ' order by campaign_name) as campaigns_reached,
  string_agg(distinct recipient_status, ' | ' order by recipient_status) as recipient_statuses,
  string_agg(distinct message_status, ' | ' order by message_status) as message_statuses
from normalized
where nullif(number_key, '') is not null
group by number_key
order by last_reached_at desc, reached_send_count desc
"""

SUMMARY_SQL = r"""
with reached as (
  select
    ca.id as campaign_id,
    ca.name as campaign_name,
    ca.status::text as campaign_status,
    ca.created_at as campaign_created_at,
    ca.metadata->>'batchKey' as campaign_batch_key,
    co.id as contact_id,
    co.email,
    case
      when nullif(m.payload #>> '{dispatchResponse,contacts,0,wa_id}','') is not null
        then '+' || regexp_replace(m.payload #>> '{dispatchResponse,contacts,0,wa_id}', '[^0-9]', '', 'g')
      when nullif(co.wa_id,'') is not null
        then '+' || regexp_replace(co.wa_id, '[^0-9]', '', 'g')
      when nullif(m.payload #>> '{dispatchRequest,to}','') is not null and (m.payload #>> '{dispatchRequest,to}') not like '%*%'
        then m.payload #>> '{dispatchRequest,to}'
      when nullif(co.phone_e164,'') is not null and co.phone_e164 not like '%*%'
        then co.phone_e164
      else co.phone_e164
    end as reached_phone_e164,
    cr.status::text as recipient_status,
    m.status::text as message_status
  from campaign_recipients cr
  join campaigns ca on ca.id = cr.campaign_id
  join contacts co on co.id = cr.contact_id
  join messages m on m.id = cr.message_id
  where m.direction::text = 'outbound'
    and m.provider_message_id is not null
    and (
      cr.status::text in ('accepted','sent','delivered','read')
      or m.status::text in ('accepted','sent','delivered','read')
    )
)
select
  campaign_name,
  campaign_id,
  campaign_status,
  campaign_batch_key,
  campaign_created_at,
  count(*) as reached_send_rows,
  count(distinct contact_id) as unique_contacts_reached,
  count(distinct reached_phone_e164) as unique_numbers_reached,
  count(*) filter (where nullif(email,'') is not null) as reached_rows_with_email,
  count(*) filter (where recipient_status='accepted' or message_status='accepted') as accepted_rows,
  count(*) filter (where recipient_status='sent' or message_status='sent') as sent_rows,
  count(*) filter (where recipient_status='delivered' or message_status='delivered') as delivered_rows,
  count(*) filter (where recipient_status='read' or message_status='read') as read_rows
from reached
group by campaign_name, campaign_id, campaign_status, campaign_batch_key, campaign_created_at
order by campaign_created_at, campaign_name
"""


def write_query(cur, sql: str, path: Path) -> int:
    cur.execute(sql)
    rows = cur.fetchall()
    fieldnames = [desc.name for desc in cur.description]
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        for row in rows:
            clean = {}
            for key in fieldnames:
                value = row[key]
                clean[key] = "" if value is None else value
            writer.writerow(clean)
    return len(rows)


def main() -> int:
    out_arg = sys.argv[1] if len(sys.argv) > 1 else None
    outdir = Path(out_arg or f"/root/switchbord_campaign_reached_report_{datetime.now():%Y%m%d_%H%M%S}")
    outdir.mkdir(parents=True, exist_ok=True)

    dburl = ssl_require(require_env("SUPABASE_DB_URL"))
    paths = {
        "detail": outdir / "switchbord_campaign_reached_numbers_detail.csv",
        "unique": outdir / "switchbord_campaign_reached_numbers_unique.csv",
        "summary": outdir / "switchbord_campaign_reached_summary_by_campaign.csv",
    }

    with psycopg2.connect(dburl) as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.DictCursor) as cur:
            counts = {
                "detail_rows": write_query(cur, DETAIL_SQL, paths["detail"]),
                "unique_rows": write_query(cur, UNIQUE_SQL, paths["unique"]),
                "summary_rows": write_query(cur, SUMMARY_SQL, paths["summary"]),
            }

    print(f"outdir={outdir}")
    for key, value in counts.items():
        print(f"{key}={value}")
    for key, path in paths.items():
        print(f"{key}_csv={path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
