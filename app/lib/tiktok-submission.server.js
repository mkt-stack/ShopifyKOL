import { unauthenticated } from "../shopify.server";
import db from "../db.server";
import { lookupArmProfile, hasRegisteredTikTokHandle } from "./arm-client.server";

const FLOW_TRIGGER_HANDLE = "video-link-submitted";

// Counts prior *successful* submissions for an order, so the caller can add 1
// to get this submission's 1-based index (e.g. "3rd video submitted for this
// order"). Scoped to metafieldUpdated: true so failed/duplicate attempts
// don't inflate the count. `beforeDate` lets api.reprocess.jsx reconstruct
// the same number a retried submission would have gotten originally, instead
// of a number inflated by submissions that arrived after it.
export async function countSuccessfulSubmissionsBefore(shop, orderId, beforeDate) {
  return db.tikTokUrl.count({
    where: {
      shop,
      orderId,
      metafieldUpdated: true,
      createdAt: { lt: beforeDate },
    },
  });
}

export function toOrderGid(orderId) {
  if (typeof orderId === "string" && orderId.startsWith("gid://")) {
    return orderId;
  }

  return `gid://shopify/Order/${orderId}`;
}

// Returns the [start, end) UTC instants bounding the Bangkok (UTC+7,
// no DST) calendar day that `date` falls in — used to reset the daily
// per-customer link limit at Bangkok midnight.
export function getBangkokDayBoundsUtc(date = new Date()) {
  const offsetMs = 7 * 60 * 60 * 1000;
  const bangkokNow = new Date(date.getTime() + offsetMs);
  const y = bangkokNow.getUTCFullYear();
  const m = bangkokNow.getUTCMonth();
  const d = bangkokNow.getUTCDate();

  const startUtc = new Date(Date.UTC(y, m, d, 0, 0, 0) - offsetMs);
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60 * 1000);

  return { startUtc, endUtc };
}

export function toGmt7IsoString(dateInput = new Date()) {
  const date = new Date(dateInput);
  const offsetMs = 7 * 60 * 60 * 1000;
  const gmt7 = new Date(date.getTime() + offsetMs);

  const year = gmt7.getUTCFullYear();
  const month = String(gmt7.getUTCMonth() + 1).padStart(2, "0");
  const day = String(gmt7.getUTCDate()).padStart(2, "0");
  const hours = String(gmt7.getUTCHours()).padStart(2, "0");
  const minutes = String(gmt7.getUTCMinutes()).padStart(2, "0");
  const seconds = String(gmt7.getUTCSeconds()).padStart(2, "0");

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}+07:00`;
}

export function buildLatestSubmissionNote(existingNote, latestTimestamp) {
  const marker = "Latest link submitted at (GMT+7):";
  const newLine = `${marker} ${latestTimestamp}`;

  if (!existingNote || !existingNote.trim()) {
    return newLine;
  }

  const lines = existingNote.split("\n");
  const filtered = lines.filter((line) => !line.trim().startsWith(marker));

  return [...filtered, newLine].join("\n").trim();
}

// Server-side copy of the tiktok/shopee host-check used to label the
// platform in the Flow trigger payload. Intentionally not shared with
// app._index.jsx's client-side `getPlatform` (that one runs in the browser
// bundle; this module is `.server.js`-only and stripped from client code).
export function detectPlatform(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "tiktok.com" || host.endsWith(".tiktok.com") || host === "vt.tiktok.com" || host === "tt.site" || host.endsWith(".tt.site")) {
      return "tiktok";
    }
    if (host === "shp.ee" || host.endsWith(".shp.ee") || host === "shopee.co.th" || host.endsWith(".shopee.co.th")) {
      return "shopee";
    }
  } catch {
    // ignore
  }
  return "other";
}

// Returns null if the order's customer owns creatorHandle, otherwise
// { status, reason, error } ready for the API response. Blocks when ownership can't
// be confirmed, since letting those through would make the requirement
// optional. A pasted full link's handle is taken at face value: TikTok serves
// a video at /@anything/video/<id>, so it could be edited by hand, an accepted
// risk.
export async function checkTikTokHandleOwnership({ order, creatorHandle }) {
  // Links like tiktok.com/v/123 carry a video ID but no handle, and some share
  // links redirect to one, so copying the share link again may not help
  if (!creatorHandle) {
    return {
      status: 422,
      reason: "no_handle",
      error:
        "ไม่สามารถตรวจสอบบัญชีเจ้าของวิดีโอจากลิงก์นี้ได้ กรุณาวางลิงก์วิดีโอแบบเต็ม (tiktok.com/@ชื่อ/video/...) หากยังไม่สำเร็จ กรุณาติดต่อแอดมิน",
    };
  }

  const armLookup = await lookupArmProfile({
    lineUid: order.customer?.lineUid?.value,
    email: order.customer?.email || order.email,
  });

  if (armLookup.status === "unavailable") {
    return {
      status: 503,
      reason: "arm_unavailable",
      error:
        "ไม่สามารถตรวจสอบบัญชี TikTok ของคุณได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง หรือติดต่อแอดมิน",
    };
  }

  if (armLookup.status === "not_found") {
    return {
      status: 403,
      reason: "not_in_arm",
      error:
        "ไม่พบบัญชีของคุณในระบบ กรุณาลงทะเบียนบัญชี TikTok ก่อนส่งลิงก์ หรือติดต่อแอดมิน",
    };
  }

  if (!hasRegisteredTikTokHandle(armLookup.profile, creatorHandle)) {
    return {
      status: 403,
      reason: "handle_not_registered",
      error: `วิดีโอนี้มาจากบัญชี @${creatorHandle} ซึ่งไม่ได้ลงทะเบียนไว้กับคุณ กรุณาส่งวิดีโอจากบัญชีที่ลงทะเบียนเท่านั้น หรือเพิ่มบัญชีนี้ในหน้าโปรไฟล์ของคุณ`,
    };
  }

  return null;
}

export async function getAdminClient(shop) {
  const auth = await unauthenticated.admin(shop);

  if (!auth?.admin) {
    throw new Error(`Could not create admin client for shop: ${shop}`);
  }

  return auth.admin;
}

export async function getOrderData(admin, orderId) {
  const orderGid = toOrderGid(orderId);

  const query = `
    query GetOrderData($id: ID!) {
      order(id: $id) {
        id
        legacyResourceId
        name
        confirmationNumber
        note
        email
        customer {
          id
          legacyResourceId
          email
          displayName
          firstName
          lastName
          lineUid: metafield(namespace: "custom", key: "line_uid") {
            value
          }
        }
        lineItems(first: 25) {
          nodes {
            title
            quantity
            product {
              id
              legacyResourceId
            }
          }
        }
        metafield(namespace: "custom", key: "link_submission") {
          id
          type
          value
          compareDigest
        }
        lastSubmissionTimestamp: metafield(namespace: "custom", key: "last_submission_timestamp") {
          id
          type
          value
          compareDigest
        }
      }
    }
  `;

  const resp = await admin.graphql(query, {
    variables: { id: orderGid },
  });

  const json = await resp.json();

  if (json.errors?.length) {
    throw new Error(`Order query failed: ${JSON.stringify(json.errors)}`);
  }

  const order = json?.data?.order;

  if (!order) {
    throw new Error(`Order not found for ${orderGid}`);
  }

  return order;
}

export async function updateOrderMetafields(order, admin, submission) {
  let currentSubmissions = [];

  if (order.metafield?.value) {
    try {
      const parsed = JSON.parse(order.metafield.value);
      currentSubmissions = Array.isArray(parsed) ? parsed : [];
    } catch {
      currentSubmissions = [];
    }
  }

  currentSubmissions.push(submission);

  // keep latest 10
  if (currentSubmissions.length > 10) {
    currentSubmissions = currentSubmissions.slice(-10);
  }

  const metafields = [
    {
      ownerId: order.id,
      namespace: "custom",
      key: "link_submission",
      type: "json",
      value: JSON.stringify(currentSubmissions),
      ...(order.metafield?.compareDigest
        ? { compareDigest: order.metafield.compareDigest }
        : {}),
    },
    {
      ownerId: order.id,
      namespace: "custom",
      key: "last_submission_timestamp",
      type: "date_time",
      value: submission.savedAt,
      ...(order.lastSubmissionTimestamp?.compareDigest
        ? { compareDigest: order.lastSubmissionTimestamp.compareDigest }
        : {}),
    },
  ];

  const mutation = `
    mutation SetOrderMetafields($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields {
          id
          namespace
          key
          type
          value
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const resp = await admin.graphql(mutation, {
    variables: { metafields },
  });

  const json = await resp.json();

  if (json.errors?.length) {
    throw new Error(`metafieldsSet failed: ${JSON.stringify(json.errors)}`);
  }

  const userErrors = json?.data?.metafieldsSet?.userErrors || [];
  if (userErrors.length > 0) {
    throw new Error(
      `metafieldsSet userErrors: ${JSON.stringify(userErrors)}`,
    );
  }

  return json?.data?.metafieldsSet?.metafields ?? [];
}

export async function updateOrderNote(order, admin, latestTimestamp) {
  const noteText = buildLatestSubmissionNote(order.note, latestTimestamp);

  const mutation = `
    mutation UpdateOrderNote($input: OrderInput!) {
      orderUpdate(input: $input) {
        order {
          id
          note
        }
        userErrors {
          field
          message
        }
      }
    }
  `;

  const resp = await admin.graphql(mutation, {
    variables: {
      input: {
        id: order.id,
        note: noteText,
      },
    },
  });

  const json = await resp.json();

  if (json.errors?.length) {
    throw new Error(`orderUpdate failed: ${JSON.stringify(json.errors)}`);
  }

  const userErrors = json?.data?.orderUpdate?.userErrors || [];
  if (userErrors.length > 0) {
    throw new Error(`orderUpdate userErrors: ${JSON.stringify(userErrors)}`);
  }

  return json?.data?.orderUpdate?.order?.note ?? null;
}

// Builds the flat payload for the "video-link-submitted" Flow trigger.
// Custom field keys here must match extensions/video-link-flow-trigger/shopify.extension.toml
// VERBATIM (Shopify requires each `key` there to be alphabetic-plus-spaces
// only, and the payload key you send must be the exact same string — no
// camelCase/snake_case). Reference fields (customer_id/order_id/product_id)
// are the fixed Shopify-assigned payload keys for customer_reference/
// order_reference/product_reference and are exempt from that naming rule.
// Every field is always present: `null` for missing reference ids, "" for
// missing text — Flow's docs are ambiguous about omitted keys.
export function buildFlowTriggerPayload({
  order,
  submission,
  resolvedOrderName,
  resolvedCustomerName,
  resolvedCustomerEmail,
  savedAtGmt7,
  submissionNumber,
}) {
  const lineItems = order?.lineItems?.nodes || [];
  const firstProduct = lineItems[0]?.product || null;
  const productTitles = lineItems
    .map((item) => `${item.quantity}x ${item.title}`)
    .join(", ");

  return {
    customer_id: order?.customer?.legacyResourceId
      ? Number(order.customer.legacyResourceId)
      : null,
    order_id: order?.legacyResourceId ? Number(order.legacyResourceId) : null,
    product_id: firstProduct?.legacyResourceId
      ? Number(firstProduct.legacyResourceId)
      : null,
    "Order name": resolvedOrderName || "",
    "Customer name": resolvedCustomerName || "",
    "Customer email": resolvedCustomerEmail || "",
    "Video URL": submission.url || "",
    Platform: detectPlatform(submission.url),
    "Creator handle": submission.creatorHandle || "",
    "Post date": submission.postDate ? toGmt7IsoString(submission.postDate) : "",
    "Submission ID": submission.id || "",
    "Submission number": Number.isInteger(submissionNumber) ? submissionNumber : null,
    "Submitted at": savedAtGmt7 || "",
    "Product titles": productTitles,
    "Line item count": lineItems.length,
  };
}

export async function triggerLinkSubmissionFlow(admin, payload) {
  const mutation = `
    mutation TriggerLinkSubmissionFlow($handle: String, $payload: JSON) {
      flowTriggerReceive(handle: $handle, payload: $payload) {
        userErrors {
          field
          message
        }
      }
    }
  `;

  const resp = await admin.graphql(mutation, {
    variables: { handle: FLOW_TRIGGER_HANDLE, payload },
  });

  const json = await resp.json();

  if (json.errors?.length) {
    throw new Error(`flowTriggerReceive failed: ${JSON.stringify(json.errors)}`);
  }

  const userErrors = json?.data?.flowTriggerReceive?.userErrors || [];
  if (userErrors.length > 0) {
    throw new Error(
      `flowTriggerReceive userErrors: ${JSON.stringify(userErrors)}`,
    );
  }
}
