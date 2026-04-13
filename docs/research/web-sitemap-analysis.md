# Web Sitemap Analysis: B2B Conversational Commerce (Switchbord)

## 1. Introduction
This research document outlines the structural and functional pages required for the Switchbord marketing/public website (`apps/web`). The taxonomy is based on industry equivalents in the B2B SaaS conversational commerce and WhatsApp platform space, such as HelloCharles, WATI, and Intercom. Our goal is to create a site optimized for conversion, education, and legal compliance.

## 2. Standard Taxonomy & URLs
Below is a hierarchal list of typical URLs and the purpose of each page.

### 2.1. Core Pages
- `/` (Homepage): The main landing page. High-level value proposition, key features, social proof, and a strong call-to-action (CTA) to book a demo or sign up.
- `/pricing`: Transparent tier-based pricing, feature comparison matrix, and FAQs addressing cost queries.

### 2.2. Product Features
*Dedicated pages for deep-dives into core platform capabilities.*
- `/product/inbox`: Shared team inbox features, agent routing, and omnichannel messaging.
- `/product/campaigns`: Outbound messaging, broadcasting, WhatsApp notification templates, and marketing ROI.
- `/product/automations` (or `/product/journeys`): Chatbots, workflow automation, and auto-replies.
- `/product/integrations`: Directory of third-party apps (Shopify, Salesforce, Zendesk, etc.).

### 2.3. Solutions
*Pages tailored to specific search intents, verticals, or business functions.*
- `/solutions/ecommerce`: Tailored pitch for e-commerce brands (cart recovery, shipping updates).
- `/solutions/support`: Pitch for customer support teams (ticket deflection, quick resolutions).
- `/solutions/marketing`: Pitch for marketing teams (promotional blasts, engagement).

### 2.4. Customer Success
- `/cases` (or `/customers`): Customer success stories, case studies, and testimonials showcasing ROI.

### 2.5. Resources & Education
- `/blog`: Articles on conversational commerce trends, WhatsApp marketing tips, and product updates.
- `/resources/guides`: Downloadable playbooks, e-books, or whitepapers (lead generation assets).
- `/docs` (or sub-domain `help.`): Public knowledge base for users and developers.
- `/partners`: Agency or technology partner program information.

### 2.6. Company
- `/about`: Company mission, founding story, and core values.
- `/careers`: Open job positions and company culture.
- `/contact`: Sales inquiry form, support details, and office locations.

### 2.7. Legal & Compliance
*Crucial for WhatsApp Business API approval and enterprise trust.*
- `/legal/terms`: Terms of Service.
- `/legal/privacy`: Privacy Policy.
- `/legal/compliance` (or `/legal/gdpr`): Details on data protection, GDPR, SOC2 compliance, and Meta's messaging policies.

## 3. Gap Analysis vs. Current `apps/web`

### Current State
Currently, `apps/web` contains the bare minimum needed for skeleton deployment:
- `/` (Empty/Default)
- `/legal/privacy` (Empty/Default)
- `/legal/terms` (Empty/Default)

### Missing Pages (The Gap)
To achieve parity with competitors and secure a robust go-to-market presence, we need to build:

1. **Conversion Engine:** Fully design and implement `/` and `/pricing`.
2. **Product Deep-Dives:** Construct the `/product/*` pages to showcase platform depth (Inbox, Campaigns, Automations, Integrations).
3. **Targeted Landing Pages:** Create vertical-specific `/solutions/*` pages for paid ads and SEO targeting.
4. **Social Proof:** Develop the `/cases` directory.
5. **Additional Legal:** A `/legal/compliance` page is necessary to clearly communicate our data handling for EU/GDPR and WhatsApp Business compliance.
6. **Company/Contact:** Implementation of `/about` and `/contact`.

## 4. Next Steps & Recommendations
1. **Design System:** Establish a global design system for `apps/web` (nav, footer, typography, CTA buttons).
2. **Content Strategy:** Begin drafting copy for the High-Priority pages (`/`, `/pricing`, `/product/inbox`, and `/product/campaigns`).
3. **Routing Structure:** Scaffold the Next.js app router folders for the missing URLs outlined above.
