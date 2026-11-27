import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';
import {DEFAULT_PLATFORMS, getPlatformNames} from './platforms.js';

const APP_URL = 'https://shopifykol-production.up.railway.app';
const FALLBACK_SHOP = 'gqsizecrm.myshopify.com';

function isValidTikTokOrShopeeUrl(value) {
  try {
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();

    return (
      host === 'tiktok.com' ||
      host.endsWith('.tiktok.com') ||
      host === 'vt.tiktok.com' ||
      host === 'tt.site' ||
      host.endsWith('.tt.site') ||
      host === 'shp.ee' ||
      host.endsWith('.shp.ee') ||
      host === 'shopee.co.th' ||
      host.endsWith('.shopee.co.th')
    );
  } catch {
    return false;
  }
}

function formatBangkokDateTime(dateValue = '') {
  if (!dateValue) return '-';
  try {
    return new Intl.DateTimeFormat('th-TH', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Bangkok',
    }).format(new Date(dateValue));
  } catch {
    return String(dateValue);
  }
}

function getShopDomain() {
  try {
    const shopValue = globalThis.shopify?.shop?.value;

    const detected =
      shopValue?.myshopifyDomain ||
      shopValue?.domain ||
      shopValue?.storeDomain ||
      '';

    if (detected && detected.endsWith('.myshopify.com')) {
      return detected;
    }

    const hostname = globalThis.location?.hostname || '';
    if (hostname && hostname.endsWith('.myshopify.com')) {
      return hostname;
    }

    return FALLBACK_SHOP;
  } catch {
    return FALLBACK_SHOP;
  }
}

export default async () => {
  render(<Extension />, document.body);
};

function Extension() {
  const [link, setLink] = useState('');
  const [savedLinks, setSavedLinks] = useState(/** @type {any[]} */([]));

  const [statusText, setStatusText] = useState('');
  const [saving, setSaving] = useState(false);
  const [platforms, setPlatforms] = useState(DEFAULT_PLATFORMS);

  const order = globalThis.shopify?.order?.value;
  const customer = globalThis.shopify?.customer?.value;

  const orderId = order?.id || '';
  const orderName = order?.name || '';
  // Lets the server accept a submission from the order link without sign-in
  // (pre-authenticated order page): the number proves the page was opened
  // for this order.
  const confirmationNumber = order?.confirmationNumber || '';
  const shop = getShopDomain();

  const customerEmail =
    order?.customer?.email ||
    customer?.emailAddress ||
    customer?.email ||
    '';

  const customerName =
    customer?.displayName ||
    [customer?.firstName, customer?.lastName].filter(Boolean).join(' ') ||
    '';

  useEffect(() => {
    async function loadLinks() {
      if (!orderId || !shop) return;

      try {
        const response = await fetch(
          `${APP_URL}/api/tiktok-links?shop=${encodeURIComponent(
            shop,
          )}&orderId=${encodeURIComponent(orderId)}&confirmationNumber=${encodeURIComponent(confirmationNumber)}`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${await shopify.sessionToken.get()}`,
            },
          },
        );

        const result = await response.json();

        if (result?.ok) {
          setSavedLinks(result.links || []);
          if (result.platforms) setPlatforms(result.platforms);
          setStatusText('');
        } else {
          setStatusText(result?.error || 'ไม่สามารถโหลดลิงก์ที่บันทึกไว้ได้');
        }
      } catch (error) {
        console.error('Load links failed:', error);
        setStatusText('ไม่สามารถโหลดลิงก์ที่บันทึกไว้ได้');
      }
    }

    loadLinks();
  }, [orderId, shop]);

  async function handleSave() {
    setStatusText('');

    const value = link.trim();

    if (!value) {
      setStatusText('กรุณาวางลิงก์ก่อนส่ง');
      return;
    }

    if (!isValidTikTokOrShopeeUrl(value)) {
      setStatusText(
        'ลิงก์ไม่ถูกต้องหรือรูปแบบไม่ถูกต้อง กรุณาวางลิงก์ใหม่ ตรวจสอบอีกครั้ง แล้วคลิกส่งลิงก์',
      );
      return;
    }

    if (!orderId) {
      setStatusText('ไม่พบข้อมูลออเดอร์ กรุณารีเฟรชหน้าแล้วลองใหม่อีกครั้ง');
      return;
    }

    if (!shop) {
      setStatusText('ไม่พบข้อมูลร้านค้า กรุณารีเฟรชหน้าแล้วลองใหม่อีกครั้ง');
      return;
    }

    try {
      setSaving(true);
      setStatusText('กำลังส่งลิงก์...');

      const response = await fetch(`${APP_URL}/api/tiktok-links`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${await shopify.sessionToken.get()}`,
        },
        body: JSON.stringify({
          shop,
          orderId,
          confirmationNumber,
          orderName,
          customerName,
          customerEmail,
          url: value,
        }),
      });

      const result = await response.json();

      if (!response.ok || !result?.ok) {
        setStatusText(
          result?.error || result?.details || 'ส่งลิงก์ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง',
        );
        return;
      }

      setSavedLinks(result.links || []);
      setLink('');
      setStatusText('ส่งลิงก์เรียบร้อยแล้ว');
    } catch (error) {
      console.error('Save failed:', error);
      setStatusText(
        'เชื่อมต่อระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง หรือแจ้งแอดมิน',
      );
    } finally {
      setSaving(false);
    }
  }

  const platformNames = getPlatformNames(platforms);

  return (
    <s-box padding="base" border="base" border-radius="base">
      <s-stack direction="block" gap="base">
        <s-heading>วางลิงก์วิดีโอ {platformNames.join(' / ')}</s-heading>

        <s-text>
          วางลิงก์ {platformNames.join(' หรือ ')} ที่ถูกต้อง แล้วคลิกส่งลิงก์
        </s-text>

        <s-text-field
          label={`ลิงก์ ${platformNames.join(' / ')}`}
          value={link}
          onInput={(e) => setLink(e.target.value)}
        /> 
        
        <s-text>
        📌 กรุณาสั่งสินค้าตัวอย่างให้เรียบร้อยก่อนกดส่งคลิป
        </s-text>

        <s-button onClick={handleSave} disabled={saving}>
          {saving ? 'กำลังส่งลิงก์...' : 'ส่งลิงก์'}
        </s-button>

        {statusText ? (
          <s-box padding="tight" border="base" border-radius="base">
            <s-text>{statusText}</s-text>
          </s-box>
        ) : null}

        {savedLinks.length > 0 ? (
          <s-box padding="base" border="base" border-radius="base">
            <s-stack direction="block" gap="tight">
              <s-text>ลิงก์ที่ส่งสำเร็จแล้ว</s-text>
              {savedLinks.map((item) => (
                <s-box key={item.id} padding="base" border="base" border-radius="base">
                  <s-stack direction="block" gap="base">
                    <s-text>{item.url}</s-text>
                    {item.creatorHandle ? (
                      <s-text>Creator: @{item.creatorHandle}</s-text>
                    ) : null}
                    {item.postDate ? (
                      <s-text>วันที่โพสต์: {formatBangkokDateTime(item.postDate)}</s-text>
                    ) : null}
                  </s-stack>
                </s-box>
              ))}
            </s-stack>
          </s-box>
        ) : null}
      </s-stack>
    </s-box>
  );
}