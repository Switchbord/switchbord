#!/usr/bin/env python3
"""Price the sb12 foundation inventory from AWS public offer files (eu-south-1).

Downloads https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/<SERVICE>/current/eu-south-1/index.csv
(plain HTTPS, no AWS credentials, no AWS API call outside eu-south-1), streams it, records the
response SHA-256 and publication date, selects exact OnDemand SKUs by usage type and computes
idle / light-use monthly estimates with Decimal. Every usage volume is an explicit assumption.

Usage: python3 price_inventory.py OUT.json
"""

import csv
import hashlib
import io
import json
import sys
import urllib.request
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal

REGION = "eu-south-1"
BASE = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/{service}/current/{region}/index.csv"
HOURS = Decimal("730")

# key: (service, usageType, extra column filters, expected unit)
SELECT = {
    "aurora_acu_hour": ("AmazonRDS", "EUS1-Aurora:ServerlessV2Usage", {"Database Engine": {"Aurora PostgreSQL"}}, "ACU-Hr"),
    "aurora_storage_gb_month": ("AmazonRDS", "EUS1-Aurora:StorageUsage", {"Database Engine": {"Aurora PostgreSQL"}}, "GB-Mo"),
    "aurora_io_request": ("AmazonRDS", "EUS1-Aurora:StorageIOUsage", {"Database Engine": {"Aurora PostgreSQL"}}, "IOs"),
    "aurora_backup_gb_month": ("AmazonRDS", "EUS1-Aurora:BackupUsage", {"Database Engine": {"Aurora PostgreSQL"}}, "GB-Mo"),
    "ec2_t4g_small_hour": ("AmazonEC2", "EUS1-BoxUsage:t4g.small", {"Operating System": {"Linux"}, "Tenancy": {"Shared"}, "Pre Installed S/W": {"NA"}, "CapacityStatus": {"Used"}, "operation": {"RunInstances"}}, "Hrs"),
    "ec2_t4g_cpu_credit_vcpu_hour": ("AmazonEC2", "EUS1-CPUCredits:t4g", {"Operating System": {"Linux"}}, "vCPU-Hours"),
    "ebs_gp3_gb_month": ("AmazonEC2", "EUS1-EBS:VolumeUsage.gp3", {}, "GB-Mo"),
    "public_ipv4_hour": ("AmazonVPC", "EUS1-PublicIPv4:InUseAddress", {}, "Hrs"),
    "s3_standard_gb_month": ("AmazonS3", "EUS1-TimedStorage-ByteHrs", {"StartingRange": {"0"}}, "GB-Mo"),
    "s3_glacier_ir_gb_month": ("AmazonS3", "EUS1-TimedStorage-GIR-ByteHrs", {}, "GB-Mo"),
    "s3_put_1k": ("AmazonS3", "EUS1-Requests-Tier1", {}, "Requests"),
    "s3_get_1k": ("AmazonS3", "EUS1-Requests-Tier2", {}, "Requests"),
    "ecr_storage_gb_month": ("AmazonECR", "EUS1-TimedStorage-ByteHrs", {}, "GB-Mo"),
    "secret_month": ("AWSSecretsManager", "EUS1-AWSSecretsManager-Secrets", {}, None),
    "secrets_api_request": ("AWSSecretsManager", "EUS1-AWSSecretsManagerAPIRequest", {}, "API Requests"),
    "logs_ingest_gb": ("AmazonCloudWatch", "EUS1-DataProcessing-Bytes", {}, "GB"),
    "logs_storage_gb_month": ("AmazonCloudWatch", "EUS1-TimedStorage-ByteHrs", {}, "GB-Mo"),
}


def fetch(service):
    url = BASE.format(service=service, region=REGION)
    digest = hashlib.sha256()
    meta, rows, header, usage_idx = {}, [], None, -1
    wanted = {usage for svc, usage, _, _ in SELECT.values() if svc == service}
    with urllib.request.urlopen(url, timeout=600) as response:  # noqa: S310 (fixed https URL)
        text = io.TextIOWrapper(io.BufferedReader(_Tee(response, digest)), encoding="utf-8", newline="")
        reader = csv.reader(text)
        for line_no, row in enumerate(reader):
            if line_no < 5:
                if len(row) >= 2:
                    meta[row[0]] = row[1]
                continue
            if header is None:
                header = row
                usage_idx = header.index("usageType")
                continue
            if len(row) > usage_idx and row[usage_idx] in wanted:
                rows.append(dict(zip(header, row)))
    return {"url": url, "sha256": digest.hexdigest(), "meta": meta, "rows": rows}


class _Tee(io.RawIOBase):
    def __init__(self, raw, digest):
        self.raw, self.digest = raw, digest

    def readable(self):
        return True

    def readinto(self, buffer):
        chunk = self.raw.read(len(buffer))
        if not chunk:
            return 0
        self.digest.update(chunk)
        buffer[: len(chunk)] = chunk
        return len(chunk)


def select(sources):
    prices, problems = {}, []
    for key, (service, usage, filters, unit) in SELECT.items():
        candidates = []
        for row in sources[service]["rows"]:
            if row.get("usageType") != usage or row.get("TermType") != "OnDemand":
                continue
            if any(col in row and row[col] not in allowed for col, allowed in filters.items()):
                continue
            if unit and row.get("Unit") != unit:
                continue
            candidates.append(row)
        distinct = {(r["SKU"], r["RateCode"], r["PricePerUnit"]) for r in candidates}
        if len(distinct) != 1:
            problems.append({"key": key, "usageType": usage, "matches": [
                {c: r.get(c) for c in ("SKU", "RateCode", "PricePerUnit", "Unit", "PriceDescription", "StartingRange", "Database Engine")}
                for r in candidates[:10]
            ]})
            continue
        row = candidates[0]
        prices[key] = {
            "service": service,
            "sku": row["SKU"],
            "rate_code": row["RateCode"],
            "usage_type": usage,
            "unit": row["Unit"],
            "usd": row["PricePerUnit"],
            "description": row["PriceDescription"],
            "effective_date": row["EffectiveDate"],
        }
    return prices, problems


def money(value):
    return str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def estimate(p):
    d = {k: Decimal(v["usd"]) for k, v in p.items()}
    scenarios = {
        "idle_with_restore_host": {
            "aurora_acu_hours": 5, "aurora_storage_gb": 20, "aurora_io_million": 1, "aurora_backup_excess_gb": 0,
            "restore_host_hours": 730, "restore_gp3_gb": 150, "public_ipv4": 1, "cpu_surplus_vcpu_hours": 0,
            "s3_standard_gb": 20, "s3_gir_gb": 0, "s3_put_k": 5, "s3_get_k": 10,
            "ecr_gb": 0, "secrets": 2, "secret_api_10k": 1, "logs_ingest_gb": 0, "logs_storage_gb": 0,
        },
        "idle_after_restore_host_removed": {
            "aurora_acu_hours": 5, "aurora_storage_gb": 20, "aurora_io_million": 1, "aurora_backup_excess_gb": 0,
            "restore_host_hours": 0, "restore_gp3_gb": 0, "public_ipv4": 0, "cpu_surplus_vcpu_hours": 0,
            "s3_standard_gb": 0, "s3_gir_gb": 20, "s3_put_k": 5, "s3_get_k": 10,
            "ecr_gb": 0, "secrets": 2, "secret_api_10k": 1, "logs_ingest_gb": 0, "logs_storage_gb": 0,
        },
        "light_use": {
            "aurora_acu_hours": 120, "aurora_storage_gb": 25, "aurora_io_million": 20, "aurora_backup_excess_gb": 0,
            "restore_host_hours": 730, "restore_gp3_gb": 150, "public_ipv4": 1, "cpu_surplus_vcpu_hours": 10,
            "s3_standard_gb": 70, "s3_gir_gb": 0, "s3_put_k": 100, "s3_get_k": 1000,
            "ecr_gb": 5, "secrets": 2, "secret_api_10k": 10, "logs_ingest_gb": 5, "logs_storage_gb": 5,
        },
        "aurora_continuously_at_max_4_acu": {
            "aurora_acu_hours": 2920, "aurora_storage_gb": 25, "aurora_io_million": 100, "aurora_backup_excess_gb": 0,
            "restore_host_hours": 0, "restore_gp3_gb": 0, "public_ipv4": 0, "cpu_surplus_vcpu_hours": 0,
            "s3_standard_gb": 70, "s3_gir_gb": 0, "s3_put_k": 100, "s3_get_k": 1000,
            "ecr_gb": 5, "secrets": 2, "secret_api_10k": 10, "logs_ingest_gb": 5, "logs_storage_gb": 5,
        },
    }
    out = {}
    for name, u in scenarios.items():
        u = {k: Decimal(str(v)) for k, v in u.items()}
        lines = {
            "aurora_compute": u["aurora_acu_hours"] * d["aurora_acu_hour"],
            "aurora_storage": u["aurora_storage_gb"] * d["aurora_storage_gb_month"],
            "aurora_io": u["aurora_io_million"] * Decimal("1000000") * d["aurora_io_request"],
            "aurora_backup_excess": u["aurora_backup_excess_gb"] * d["aurora_backup_gb_month"],
            "restore_host_t4g_small": u["restore_host_hours"] * d["ec2_t4g_small_hour"],
            "restore_host_cpu_surplus": u["cpu_surplus_vcpu_hours"] * d["ec2_t4g_cpu_credit_vcpu_hour"],
            "restore_host_gp3": u["restore_gp3_gb"] * d["ebs_gp3_gb_month"],
            "public_ipv4": u["public_ipv4"] * HOURS * d["public_ipv4_hour"],
            "s3_standard": u["s3_standard_gb"] * d["s3_standard_gb_month"],
            "s3_glacier_ir": u["s3_gir_gb"] * d["s3_glacier_ir_gb_month"],
            "s3_requests": u["s3_put_k"] * Decimal("1000") * d["s3_put_1k"] + u["s3_get_k"] * Decimal("1000") * d["s3_get_1k"],
            "ecr_storage": u["ecr_gb"] * d["ecr_storage_gb_month"],
            "secrets_manager": u["secrets"] * d["secret_month"] + u["secret_api_10k"] * Decimal("10000") * d["secrets_api_request"],
            "cloudwatch_logs": u["logs_ingest_gb"] * d["logs_ingest_gb"] + u["logs_storage_gb"] * d["logs_storage_gb_month"],
        }
        out[name] = {
            "assumptions": {k: str(v) for k, v in u.items()},
            "lines_usd": {k: money(v) for k, v in lines.items()},
            "total_usd": money(sum(lines.values())),
        }
    return out


def main():
    out_path = sys.argv[1]
    services = sorted({svc for svc, _, _, _ in SELECT.values()})
    sources = {}
    for service in services:
        sources[service] = fetch(service)
        print(f"{service}: {len(sources[service]['rows'])} candidate rows, sha256 {sources[service]['sha256'][:16]}…")
    prices, problems = select(sources)
    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "region": REGION,
        "sources": {s: {"url": v["url"], "sha256": v["sha256"], "meta": v["meta"]} for s, v in sources.items()},
        "prices": prices,
        "selection_problems": problems,
        "notes": [
            "Units: Aurora I/O price is per single I/O request in the offer file; S3/Secrets request prices are per request or per 10k as published.",
            "Excess Aurora backup storage assumed 0 GB (7-day retention, low churn); its unit price is listed.",
            "Not modeled: data transfer out (no public endpoints yet), AWS-managed KMS key requests, CloudWatch metrics.",
            "The ACU maximum caps Aurora compute only; it is not a spend cap.",
        ],
    }
    if not problems:
        result["estimates"] = estimate(prices)
    with open(out_path, "w") as handle:
        json.dump(result, handle, indent=2, sort_keys=True)
    for key, value in prices.items():
        print(f"{key}: {value['usd']} USD / {value['unit']} ({value['sku']}, {value['description'][:70]})")
    for problem in problems:
        print("SELECTION PROBLEM:", json.dumps(problem)[:1500])
    for name, est in result.get("estimates", {}).items():
        print(f"{name}: {est['total_usd']} USD/month {est['lines_usd']}")


if __name__ == "__main__":
    main()
