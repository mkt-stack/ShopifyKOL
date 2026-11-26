import { getAdminClient } from "../lib/tiktok-submission.server";
import {
  fetchArmProfile,
  estimateRegistrationDate,
  addArmHandle,
  isValidHandleType,
} from "../lib/arm-client.server";
import { authenticateCustomer, NOT_SIGNED_IN } from "../lib/customer-auth.server";

const CUSTOMER_FIELDS = `
  id
  email
  displayName
  firstName
  lastName
  lineUid: metafield(namespace: "custom", key: "line_uid") { value }
  gender: metafield(namespace: "custom", key: "gender") { id value compareDigest }
  dob: metafield(namespace: "custom", key: "dob") { id value compareDigest }
`;

async function getCustomerById(admin, customerId) {
  const resp = await admin.graphql(
    `#graphql
    query GetCustomerProfile($id: ID!) {
      customer(id: $id) { ${CUSTOMER_FIELDS} }
    }`,
    { variables: { id: customerId } },
  );
  const json = await resp.json();
  if (json.errors?.length) {
    throw new Error(`Customer query failed: ${JSON.stringify(json.errors)}`);
  }
  return json?.data?.customer || null;
}

async function setCustomerMetafields(admin, customer, { gender, dob }) {
  const metafields = [];

  if (gender !== undefined) {
    metafields.push({
      ownerId: customer.id,
      namespace: "custom",
      key: "gender",
      type: "single_line_text_field",
      value: String(gender),
      ...(customer.gender?.compareDigest
        ? { compareDigest: customer.gender.compareDigest }
        : {}),
    });
  }

  if (dob !== undefined) {
    metafields.push({
      ownerId: customer.id,
      namespace: "custom",
      key: "dob",
      type: "date",
      value: String(dob),
      ...(customer.dob?.compareDigest
        ? { compareDigest: customer.dob.compareDigest }
        : {}),
    });
  }

  if (metafields.length === 0) return;

  const resp = await admin.graphql(
    `#graphql
    mutation SetCustomerMetafields($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id }
        userErrors { field message }
      }
    }`,
    { variables: { metafields } },
  );
  const json = await resp.json();
  if (json.errors?.length) {
    throw new Error(`metafieldsSet failed: ${JSON.stringify(json.errors)}`);
  }
  const userErrors = json?.data?.metafieldsSet?.userErrors || [];
  if (userErrors.length > 0) {
    throw new Error(`metafieldsSet userErrors: ${JSON.stringify(userErrors)}`);
  }
}

function buildProfileResponse(customer, armProfile) {
  const lineUid = customer?.lineUid?.value || null;

  return {
    ok: true,
    identity: {
      name: customer?.displayName || null,
      email: customer?.email || null,
      gender: customer?.gender?.value || null,
      dob: customer?.dob?.value || null,
    },
    line: {
      connected: Boolean(lineUid),
    },
    program: {
      affiliateNumber: armProfile?.internal_id || null,
      registrationDate: estimateRegistrationDate(armProfile),
      registered: Boolean(armProfile),
    },
    handles: {
      tiktok: armProfile?.handles?.tiktok?.data || [],
      shopee: armProfile?.handles?.shopee?.data || [],
      lazada: armProfile?.handles?.lazada?.data || [],
      affiliate_plus: armProfile?.handles?.affiliate_plus?.data || [],
    },
  };
}

// GET and POST /api/affiliate-profile, called by the profile block
// (extensions/tiktok-order-links/src/AffiliateProfileBlock.jsx) with its
// session token. The customer is the token's `sub`; any shop, customerId or
// customerEmail sent by the browser is ignored.
async function handleGet({ shop, customerGid, json }) {
  try {
    const admin = await getAdminClient(shop);
    const customer = await getCustomerById(admin, customerGid);

    if (!customer) {
      return json({ ok: false, error: "ไม่พบข้อมูลลูกค้า" }, 404);
    }

    const armProfile = await fetchArmProfile({
      lineUid: customer.lineUid?.value,
      email: customer.email,
    });

    return json(buildProfileResponse(customer, armProfile));
  } catch (error) {
    console.error("GET /api/affiliate-profile failed:", error);
    return json({ ok: false, error: "โหลดข้อมูลโปรไฟล์ไม่สำเร็จ" }, 500);
  }
}

async function handlePost(request, { shop, customerGid, json }) {
  try {
    const body = await request.json();
    const admin = await getAdminClient(shop);
    const customer = await getCustomerById(admin, customerGid);

    if (!customer) {
      return json({ ok: false, error: "ไม่พบข้อมูลลูกค้า" }, 404);
    }

    // Reject any attempt to write ARM-computed fields directly — they only
    // ever come from ARM, never from a client-supplied value.
    const gender = typeof body?.gender === "string" ? body.gender : undefined;
    const dob = typeof body?.dob === "string" ? body.dob : undefined;

    if (gender !== undefined || dob !== undefined) {
      await setCustomerMetafields(admin, customer, { gender, dob });
    }

    if (body?.addHandle && typeof body.addHandle === "object") {
      const { type, value } = body.addHandle;
      if (!isValidHandleType(type) || typeof value !== "string" || !value.trim()) {
        return json({ ok: false, error: "ข้อมูลบัญชีที่ต้องการเพิ่มไม่ถูกต้อง" }, 400);
      }
      const handleResult = await addArmHandle({
        lineUid: customer.lineUid?.value,
        handleType: type,
        handleValue: value.trim(),
      });
      if (!handleResult.ok) {
        return json({ ok: false, error: handleResult.message || "เพิ่มบัญชีไม่สำเร็จ" }, 409);
      }
    }

    // Re-resolve so the response reflects what was just written.
    const refreshedCustomer = await getCustomerById(admin, customer.id);
    const armProfile = await fetchArmProfile({
      lineUid: refreshedCustomer.lineUid?.value,
      email: refreshedCustomer.email,
    });

    return json(buildProfileResponse(refreshedCustomer, armProfile));
  } catch (error) {
    console.error("POST /api/affiliate-profile failed:", error);
    return json({ ok: false, error: "บันทึกข้อมูลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง" }, 500);
  }
}

async function handleRequest(request) {
  const auth = await authenticateCustomer(request);
  if (!auth.customerGid) return auth.json(NOT_SIGNED_IN, 401);

  if (request.method === "GET") return handleGet(auth);
  if (request.method === "POST") return handlePost(request, auth);

  return auth.json({ ok: false, error: "Method not allowed" }, 405);
}

export async function loader({ request }) {
  return handleRequest(request);
}

export async function action({ request }) {
  return handleRequest(request);
}
