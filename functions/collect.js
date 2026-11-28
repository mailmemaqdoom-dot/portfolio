// Cloudflare Pages Function: POST /collect
// Receives one analytics event from the same site, adds the visitor's country from Cloudflare
// (request.cf.country) and forwards it to the Supabase collector. Nothing is stored here.
// The client address is passed on in memory only, so the collector's daily visitor hash still works.
// Do Not Track is honoured here as well as in the browser. The response is always 204 so that
// nothing about the collector's decisions is revealed to the visitor.

const UPSTREAM = 'https://vafhjanttehbbtfrbkcs.supabase.co/functions/v1/collect';
const SITE_ORIGIN = 'https://mohamedmagdoom.pages.dev';
const MAX_BYTES = 2048;

// Cloudflare reports "XX" for unknown and "T1" for Tor exit nodes. Neither is a country.
function countryFrom(cf) {
  const v = cf && typeof cf.country === 'string' ? cf.country : null;
  if (!v || !/^[A-Z]{2}$/.test(v) || v === 'XX' || v === 'T1') return null;
  return v;
}

export async function onRequestPost(context) {
  const { request } = context;
  if (request.headers.get('dnt') === '1') return new Response(null, { status: 204 });

  const raw = await request.text();
  if (raw.length > MAX_BYTES) return new Response(null, { status: 413 });

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return new Response(null, { status: 400 });

  const forwarded = { ...body, country: countryFrom(request.cf) };
  try {
    await fetch(UPSTREAM, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        origin: SITE_ORIGIN,
        'x-forwarded-for': request.headers.get('cf-connecting-ip') || '',
        'user-agent': request.headers.get('user-agent') || '',
      },
      body: JSON.stringify(forwarded),
    });
  } catch {
    // Analytics must never affect the visitor. Failures are dropped silently.
  }
  return new Response(null, { status: 204 });
}

// Other methods are not supported.
export async function onRequest() {
  return new Response(null, { status: 405, headers: { allow: 'POST' } });
}
