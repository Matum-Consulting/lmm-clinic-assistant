// lmm-price-sync
// Copies the products and services tagged "ai-quotable" from Odoo Online into
// the DynamoDB table the clinic assistant reads.
//
// Triggers:
//   1. Amazon EventBridge Scheduler, daily at 5:00 am Uganda time (the backstop).
//   2. An Odoo automation-rule webhook, through this function's Function URL,
//      whenever a sales price changes. The URL must carry ?key=<webhook-key>.
//
// Runtime: Node.js 22.x. No packages to install: the AWS SDK v3 ships with the runtime.
// Paste this file into the Lambda console code editor as index.mjs.

import { timingSafeEqual } from "node:crypto";
import { SSMClient, GetParametersCommand } from "@aws-sdk/client-ssm";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  ScanCommand,
  BatchWriteCommand,
  PutCommand,
  GetCommand,
} from "@aws-sdk/lib-dynamodb";
import { SNSClient, PublishCommand } from "@aws-sdk/client-sns";

const PRICES_TABLE = process.env.PRICES_TABLE || "lmm-prices";
const ALERT_TOPIC_ARN = process.env.ALERT_TOPIC_ARN || "";
const PARAM_PREFIX = process.env.PARAM_PREFIX || "/lmm/odoo";
const TAG = process.env.ODOO_TAG || "ai-quotable";
// Refuse a sync that would shrink the list below this share of the current list.
const MIN_KEEP_RATIO = Number(process.env.MIN_KEEP_RATIO || "0.7");
// Ignore webhook calls that arrive within this many seconds of the last sync.
// 0 (the default) means every price change in Odoo triggers its own sync.
const DEBOUNCE_SECONDS = Number(process.env.DEBOUNCE_SECONDS || "0");

const ssm = new SSMClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});

let cachedParams = null;

async function getParams() {
  if (cachedParams) return cachedParams;
  const names = ["url", "api-key", "company-id", "webhook-key"].map((n) => `${PARAM_PREFIX}/${n}`);
  const out = await ssm.send(new GetParametersCommand({ Names: names, WithDecryption: true }));
  const map = Object.fromEntries((out.Parameters || []).map((p) => [p.Name.split("/").pop(), p.Value]));
  for (const required of ["url", "api-key", "company-id"]) {
    if (!map[required]) throw new Error(`Missing SSM parameter ${PARAM_PREFIX}/${required}`);
  }
  cachedParams = map;
  return map;
}

async function alert(subject, message) {
  console.warn(subject, message);
  if (!ALERT_TOPIC_ARN) return;
  try {
    await sns.send(
      new PublishCommand({ TopicArn: ALERT_TOPIC_ARN, Subject: subject.slice(0, 99), Message: message })
    );
  } catch (e) {
    console.error("Alert publish failed:", e);
  }
}

// Odoo 19 JSON-2 API: POST /json/2/<model>/<method>, API key as a bearer token.
async function fetchOdooProducts(p) {
  const companyId = Number(p["company-id"]);
  const res = await fetch(`${p.url.replace(/\/$/, "")}/json/2/product.template/search_read`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${p["api-key"]}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      domain: [
        ["company_id", "=", companyId],
        ["sale_ok", "=", true],
        ["active", "=", true],
        ["product_tag_ids.name", "=", TAG],
      ],
      fields: ["id", "default_code", "name", "list_price", "categ_id", "description_sale", "type", "write_date"],
      context: { lang: "en_US", allowed_company_ids: [companyId] },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    throw new Error(`Odoo returned HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const data = await res.json();
  const rows = Array.isArray(data) ? data : data?.result;
  if (!Array.isArray(rows)) throw new Error("Unexpected Odoo response shape");
  return rows;
}

async function scanAll(prefix) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const out = await ddb.send(
      new ScanCommand({
        TableName: PRICES_TABLE,
        FilterExpression: "begins_with(pk, :p)",
        ExpressionAttributeValues: { ":p": prefix },
        ExclusiveStartKey,
      })
    );
    items.push(...(out.Items || []));
    ExclusiveStartKey = out.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function batchWrite(requests) {
  for (let i = 0; i < requests.length; i += 25) {
    let pending = { [PRICES_TABLE]: requests.slice(i, i + 25) };
    for (let attempt = 0; attempt < 5 && pending[PRICES_TABLE]?.length; attempt++) {
      const out = await ddb.send(new BatchWriteCommand({ RequestItems: pending }));
      pending = out.UnprocessedItems || {};
      if (pending[PRICES_TABLE]?.length) await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
    }
    if (pending[PRICES_TABLE]?.length) throw new Error("DynamoDB left items unprocessed after retries");
  }
}

async function sync(trigger) {
  const now = new Date().toISOString();

  if (trigger === "webhook" && DEBOUNCE_SECONDS > 0) {
    const meta = await ddb.send(new GetCommand({ TableName: PRICES_TABLE, Key: { pk: "meta#sync" } }));
    const last = meta.Item?.synced_at ? Date.parse(meta.Item.synced_at) : 0;
    if (Date.now() - last < DEBOUNCE_SECONDS * 1000) {
      return { skipped: true, reason: "debounced", last_sync: meta.Item.synced_at };
    }
  }

  const params = await getParams();
  const rows = await fetchOdooProducts(params);
  const existing = await scanAll("item#");
  const existingByPk = new Map(existing.map((i) => [i.pk, i]));

  const zeroPriced = rows.filter((r) => !(typeof r.list_price === "number" && r.list_price > 0));
  const items = rows
    .filter((r) => typeof r.list_price === "number" && r.list_price > 0)
    .map((r) => {
      const pk = `item#${r.id}`;
      const price = Math.round(r.list_price);
      const before = existingByPk.get(pk);
      const priceChangedAt =
        before && before.price_ugx === price ? before.price_changed_at || r.write_date : before ? now : r.write_date;
      return {
        pk,
        odoo_id: r.id,
        ref: r.default_code || null,
        name: r.name,
        price_ugx: price,
        category: Array.isArray(r.categ_id) ? r.categ_id[1] : null,
        description: r.description_sale || null,
        type: r.type || null,
        odoo_updated: r.write_date || null,
        price_changed_at: priceChangedAt || now,
        synced_at: now,
      };
    });

  if (items.length === 0) {
    await alert("LMM price sync refused: no items", `Odoo returned ${rows.length} rows and none had a price above 0. The previous list stays live.`);
    return { written: 0, refused: true };
  }
  if (existing.length > 0 && items.length < existing.length * MIN_KEEP_RATIO) {
    await alert(
      "LMM price sync refused: list shrank",
      `Odoo returned ${items.length} priced items; the live list has ${existing.length}. ` +
        `That is below the ${Math.round(MIN_KEEP_RATIO * 100)}% safety limit, so nothing was changed. ` +
        `Check the "${TAG}" tag and the company on the products in Odoo.`
    );
    return { written: 0, refused: true };
  }

  const newPks = new Set(items.map((i) => i.pk));
  const deletes = existing.filter((i) => !newPks.has(i.pk)).map((i) => ({ DeleteRequest: { Key: { pk: i.pk } } }));
  const puts = items.map((Item) => ({ PutRequest: { Item } }));
  await batchWrite([...puts, ...deletes]);

  const changed = items.filter((i) => i.price_changed_at === now).length;
  await ddb.send(
    new PutCommand({
      TableName: PRICES_TABLE,
      Item: { pk: "meta#sync", synced_at: now, count: items.length, removed: deletes.length, price_changes: changed, trigger },
    })
  );

  if (zeroPriced.length > 0) {
    await alert(
      "LMM price sync: items with no price",
      `${zeroPriced.length} tagged items have no sales price and were left out: ` +
        zeroPriced.slice(0, 20).map((r) => r.name).join(", ")
    );
  }

  return { written: items.length, removed: deletes.length, price_changes: changed, skipped_zero_price: zeroPriced.length };
}

function keyMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const handler = async (event) => {
  const isHttp = Boolean(event?.requestContext?.http);
  try {
    if (isHttp) {
      const p = await getParams();
      if (!keyMatches(event.queryStringParameters?.key, p["webhook-key"])) {
        return { statusCode: 403, body: "forbidden" };
      }
    }
    const result = await sync(isHttp ? "webhook" : "schedule");
    console.log(JSON.stringify(result));
    return isHttp ? { statusCode: 200, body: JSON.stringify(result) } : result;
  } catch (e) {
    console.error("Price sync failed:", e);
    await alert("LMM price sync failed", `${e.message}\nThe previous price list stays live.`);
    if (isHttp) return { statusCode: 500, body: "sync failed" };
    throw e;
  }
};
