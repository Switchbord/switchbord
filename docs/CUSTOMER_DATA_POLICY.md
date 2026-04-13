# Customer Data Policy Settings

This document outlines the workspace metadata settings for customer data retention, access, and exportation. 

**Important Legal Disclaimer**: The settings managed in the Customer Data Policy UI are *internal workflow mechanisms* for the Switchbord application. They DO NOT actively sync with Meta WhatsApp Provider retention settings, nor do they guarantee or constitute regulatory compliance (e.g., GDPR, CCPA). You are responsible for ensuring your organization meets applicable legal standards by implementing proper policies.

## Settings Overview

1. **Retention Window (Days)**
   - **Default**: 365 Days
   - **Description**: How long conversational and customer interaction records remain accessible within the workspace's primary data store before being archived or queued for soft deletion.
   - **Overriding**: You can override this to a shorter window (e.g., 90 days for closer alignment with standard data minimalization practices) or a longer window as required by your ops.

2. **Export Cadence**
   - **Default**: Weekly
   - **Description**: The frequency at which automated bulk exports of your customer conversational data are compiled and made available to your configured external storage bucket. Options are daily, weekly, or monthly.

3. **Deletion Request Email**
   - **Default**: `privacy@<workspace-slug>.local`
   - **Description**: The default internal email address routed for user deletion or data access requests (Right to be Forgotten).

4. **PII Access**
   - **Default**: Standard
   - **Description**: Controls whether standard operators within the Switchbord dashboard can view Personally Identifiable Information (PII) such as unmasked phone numbers, exact location data, or clear-text names. Set to "Restricted" to mask this data for non-admin roles.

5. **CSV Exports**
   - **Default**: Enabled
   - **Description**: Allows workspace operators to download bulk tabular customer data directly in CSV format. Disabling this ensures all data pipeline exports remain API-only for better security and access control.

## "GDPR Baseline" Profile
For general guidance, applying the **GDPR Baseline** profile configures these fields to more privacy-forward settings:
- **Retention**: 90 days
- **Export Cadence**: Monthly
- **PII Access**: Restricted
- **CSV Exports**: Disabled

*Note: Even when applying the baseline, these remain internal tools to help you manage policies, and do not represent a complete regulatory compliance framework.*