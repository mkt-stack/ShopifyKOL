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

// Loads the order and confirms it belongs to the signed-in customer.
// Returns { admin, order } or null when the order isn't theirs (or has no
// customer, e.g. a guest checkout).
export async function loadOwnOrder(shop, customerGid, orderId) {
  const admin = await getAdminClient(shop);
  let order = null;
  try {
    order = await getOrderData(admin, orderId);
  } catch (error) {
    console.error("Order ownership check: lookup failed:", error);
    return null;
  }
  if (!order?.customer?.id || order.customer.id !== customerGid) return null;
  return { admin, order };
}
