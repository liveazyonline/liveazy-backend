// The society's UPI QR as text, and the QR a resident scans for one bill.
//
// A UPI QR is a link like `upi://pay?pa=society@hdfcbank&pn=Sunrise%20Heights&mc=6513`: `pa` is
// the account paid, `pn` the name shown. When we add `am` (amount), `cu` and `tn` (note = the bill
// reference), the resident's UPI app fills them in.
//
// Merchant QRs carry a bank signature (`sign=…`). Adding am / cu / tn to such a link worked in
// Google Pay, ICICI iMobile and PhonePe (tried by hand), so they're filled in too. The link is
// kept exactly as the bank wrote it (every other parameter and the `sign` value untouched, since
// decoding and re-encoding would corrupt `+` and `/`), and `sign` stays last. Only Bharat QRs
// (EMV text starting "000201", ending in a checksum) are shown unchanged: the resident types the
// amount and note.

const EMV_PREFIX = '000201';
const PER_BILL = ['am', 'mam', 'tn', 'cu'];

export type QrKind = 'upi' | 'fixed';

// Checks a QR's text: a `upi://pay` link paying `upiId`, or a Bharat QR. null when unusable.
export function qrKind(payload: string, upiId: string): QrKind | null {
  if (payload.startsWith(EMV_PREFIX)) {
    return 'fixed';
  }
  const pa = rawParams(payload)?.find(([key]) => key === 'pa')?.[1];
  if (pa === undefined) {
    return null;
  }
  try {
    return decodeURIComponent(pa).toLowerCase() === upiId.toLowerCase()
      ? 'upi'
      : null;
  } catch {
    return null;
  }
}

// The link's parameters as written (values not decoded), or null when it isn't a upi://pay link.
function rawParams(payload: string): [string, string][] | null {
  const match = /^upi:\/\/pay\?(.*)$/is.exec(payload.trim());
  if (!match?.[1]) {
    return null;
  }
  return match[1]
    .split('&')
    .filter(Boolean)
    .map(part => {
      const at = part.indexOf('=');
      return at < 0 ? [part, ''] : [part.slice(0, at), part.slice(at + 1)];
    });
}

// "@" stays as it is: some UPI apps don't decode %40 in the UPI ID.
const encode = (value: string) =>
  encodeURIComponent(value).replace(/%40/g, '@');

// What the resident scans for one bill, and whether the amount and note are already in it.
export function billPayUri(
  settings: { qrPayload: string | null; upiId: string; payeeName: string },
  bill: { pending: number; ref: string },
): { payUri: string; prefilled: boolean } {
  const { qrPayload, upiId, payeeName } = settings;
  if (qrPayload?.startsWith(EMV_PREFIX)) {
    return { payUri: qrPayload, prefilled: false };
  }
  const base = qrPayload ? rawParams(qrPayload) : null;
  const signed = base?.some(([key]) => key === 'sign') ?? false;

  // Keep what the bank put in (merchant code, mode, …) except what we set per bill.
  const pairs: [string, string][] = (base ?? [])
    .filter(([key]) => !PER_BILL.includes(key) && key !== 'sign')
    .map(([key, value]) => [key, value]);
  const set = (key: string, value: string) => {
    const existing = pairs.find(([name]) => name === key);
    if (existing) {
      existing[1] = value;
    } else {
      pairs.push([key, value]);
    }
  };
  // A signed link's payee is covered by the signature, so it isn't touched.
  if (!signed) {
    set('pa', encode(upiId));
    set('pn', encode(payeeName));
  }
  pairs.push(
    ['am', bill.pending.toFixed(2)],
    ['cu', 'INR'],
    ['tn', encode(bill.ref)],
  );
  const sign = base?.find(([key]) => key === 'sign');
  if (sign) {
    pairs.push(sign);
  }
  return {
    payUri: `upi://pay?${pairs.map(([key, value]) => `${key}=${value}`).join('&')}`,
    prefilled: true,
  };
}

// iOS has no app chooser for `upi://` links, so the resident picks a UPI app and we hand the app
// its own link. The backend owns this list: add, remove or reorder apps here without an app
// release. Every `scheme` must also be in the iOS app's Info.plist (LSApplicationQueriesSchemes),
// or the phone can't tell whether the app is installed. Only add formats tried on a real phone.
const IOS_APPS = [
  { id: 'gpay', name: 'Google Pay', scheme: 'tez', start: 'tez://upi/pay' },
  { id: 'phonepe', name: 'PhonePe', scheme: 'phonepe', start: 'phonepe://pay' },
  { id: 'paytm', name: 'Paytm', scheme: 'paytmmp', start: 'paytmmp://pay' },
] as const;

export type AppLink = { id: string; name: string; scheme: string; url: string };

// The app-specific links for a bill's payment link, for the apps the phone reported installed
// (ids), in the catalog's order. Empty for a link that can't be rewritten (a Bharat QR) and for
// ids we don't know.
export function iosAppLinks(payUri: string, installed: string[]): AppLink[] {
  if (!payUri.startsWith('upi://pay?')) {
    return [];
  }
  const query = payUri.slice(payUri.indexOf('?'));
  return IOS_APPS.filter(app => installed.includes(app.id)).map(
    ({ id, name, scheme, start }) => ({
      id,
      name,
      scheme,
      url: `${start}${query}`,
    }),
  );
}

// The supported apps without their link formats: what the phone checks for (canOpenURL on each
// `scheme`) before it asks for links.
export const iosAppList = () =>
  IOS_APPS.map(({ id, name, scheme }) => ({ id, name, scheme }));
