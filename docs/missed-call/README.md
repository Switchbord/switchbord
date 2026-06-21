# Missed-call recovery templates and workflow fixture

This folder contains PR3 content artifacts for Switchbord missed-call recovery.

## Files

- `missed_call_recovery_basic.workflow.json`
  - Sample workflow definition fixture with `trigger_type: call_missed`
  - Contains 3 conceptual steps:
    1) send template (`gbv_switch_warmfollow_v1`)
    2) wait for reply (24h)
    3) branch: replied -> booking journey, timeout -> close

## External template artifacts

Template submission payloads and A/B mapping notes are written to:

- `/root/gb-campaign-outputs/missed_call_analysis/templates/gbv_mc_known_intent_v1.json`
- `/root/gb-campaign-outputs/missed_call_analysis/templates/gbv_mc_known_nointent_v1.json`
- `/root/gb-campaign-outputs/missed_call_analysis/templates/gbv_mc_unknown_v1.json`
- `/root/gb-campaign-outputs/missed_call_analysis/templates/templates_readme.md`

These files are intentionally outside the repo because they are campaign-analysis deliverables shared with the broader GTM workflow.
