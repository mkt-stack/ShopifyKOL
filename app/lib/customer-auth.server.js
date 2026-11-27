import crypto from "node:crypto";
import { authenticate } from "../shopify.server";
import { getAdminClient, getOrderData } from "./tiktok-submission.server";

// Authenticates a request from one of this app's customer-account extensions.
// The shop and the customer come ONLY from the signed session token, never
// from query parameters or the request body, so one customer can't read or
// change another customer's data by sending a different id or email.
//
// Missing or invalid tokens and CORS preflight requests are answered inside
// authenticate.public.customerAccount (it throws the Response).
export async function authenticateCustomer(request) {
  const { sessionToken, cors } = await authenticate.public.customerAccount(request);
  const shop = String(sessionToken.dest || "").replace(/^https?:\/\//, "");
  const customerGid = sessionToken.sub || null;

  const json = (data, status = 200) =>
    cors(
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    );

  return { shop, customerGid, json, cors };
}

export const NOT_SIGNED_IN = {
  ok: false,
  error: "กรุณาเข้าสู่ระบบบัญชีของคุณก่อน แล้วลองใหม่อีกครั้ง",
};

export const NOT_YOUR_ORDER = {
  ok: false,
  error: "ไม่พบออเดอร์นี้ในบัญชีของคุณ",
};

const sameText = (a, b) => {
  const x = Buffer.from(String(a || "").trim().toUpperCase());
  const y = Buffer.from(String(b || "").trim().toUpperCase());
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Loads the order and confirms the viewer may act on it. Two ways in:
//   - signed in (the token has `sub`): the order must belong to that customer;
//   - opened from an order link without signing in (Shopify's
//     "pre-authenticated" order status page, e.g. the personalised link sent
//     in LINE): the request must carry the order's confirmation number, a
//     random code shown on that order's page. Having the link is what proves
//     access, the same rule Shopify applies to the page itself, and it only
//     ever opens that one order.
// Returns { admin, order, via: "account" | "order_link" } or null.
export async function loadViewableOrder(shop, customerGid, orderId, confirmationNumber) {
  const admin = await getAdminClient(shop);
  let order = null;
  try {
    order = await getOrderData(admin, orderId);
  } catch (error) {
    console.error("Order access check: lookup failed:", error);
    return null;
  }
  if (!order) return null;
  if (customerGid) {
    return order.customer?.id && order.customer.id === customerGid
      ? { admin, order, via: "account" }
      : null;
  }
  // Orders from before 2024 may have no confirmation number: those need sign-in.
  return sameText(confirmationNumber, order.confirmationNumber)
    ? { admin, order, via: "order_link" }
    : null;
}
