# Infrastructure

The stack was built in the AWS console and there is no infrastructure-as-code yet. This page lists the resources, so they can be rebuilt or captured in AWS SAM later. The [architecture diagram](architecture/lmm-architecture.drawio) shows how they connect; open it with [draw.io](https://app.diagrams.net).

## Regions

| Region | What runs there |
|---|---|
| af-south-1 (Cape Town) | Lambda `lmm-assistant` and `lmm-price-sync`, DynamoDB `lmm-prices` and `lmm-state`, SNS `lmm-alerts`, EventBridge Scheduler `lmm-price-sync-daily`, Parameter Store `/lmm/odoo/*`, CloudWatch Logs |
| us-east-1 (N. Virginia) | Bedrock Guardrails, End User Messaging Social (the clinic's WhatsApp Business account), SNS `lmm-whatsapp-inbound` |
| Global cross-Region inference | Claude Haiku 4.5 (router) and Claude Sonnet 4.6 (answers), called from af-south-1 |

## SNS topics

| Topic | Region | Publishers | Subscribers |
|---|---|---|---|
| `lmm-whatsapp-inbound` | us-east-1 | End User Messaging Social, for inbound WhatsApp messages | `lmm-assistant` in af-south-1 (cross-Region delivery) |
| `lmm-alerts` | af-south-1 | `lmm-assistant` (emergency, handover) and `lmm-price-sync` (sync failed, refused, or items with no price) | Clinic staff, by email |

## Price sync triggers

- **Schedule:** `lmm-price-sync-daily` runs `cron(0 5 * * ? *)` in the Africa/Kampala time zone.
- **Webhook:** an Odoo automation rule calls the function's Function URL when a product's sales price, tags or active status changes. The call must carry the webhook key.

## Permissions

Each function has the default execution role that the Lambda console creates, for writing to CloudWatch Logs, plus one inline policy from [`iam/`](../iam). Replace `ACCOUNT_ID` in those files with your AWS account ID.

`lmm-assistant` also needs a resource-based permission that lets the us-east-1 topic `lmm-whatsapp-inbound` invoke it.

## Guardrail

Version 4, Standard tier, applied to model answers only. The function reaches it across Regions with `GUARDRAIL_REGION=us-east-1`. The topics are in [`guardrail/`](../guardrail).

## Optional channels

- **WhatsApp alerts to staff phones** are sent only when `STAFF_ALERT_NUMBERS`, `STAFF_ALERT_TEMPLATE` and `STAFF_ALERT_PHONE_ID` are all set. They need a message template approved by Meta.
- **WhatsApp through Meta's Cloud API** is supported at the `/whatsapp` path of the Function URL, with its secrets in Parameter Store under `/lmm/meta/*`.
