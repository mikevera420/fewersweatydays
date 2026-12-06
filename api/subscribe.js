// FewerSweatyDays / Hyperhidrosis funnel — newsletter + lead magnet capture
// Mirrors the dontwantsugar pattern, simplified for HH (no quiz fields).
// Subscribes the email to MailChimp with tag 'hh' so the existing HH Customer
// Journey fires Email 1, which delivers the Mechanism Guide PDF link.

async function saveToSupabase(payload) {
  const url = process.env.SUPABASE_URL;
  // Anon key is sufficient — the contacts table has an RLS policy
  // ("Allow anonymous lead capture") that grants INSERT to the anon role.
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return 'skipped';
  }
  try {
    const res = await fetch(`${url}/rest/v1/contacts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': key,
        'Authorization': `Bearer ${key}`,
        'Prefer': 'return=minimal',
      },
      body: JSON.stringify(payload),
    });
    return res.ok ? 'saved' : 'failed';
  } catch (err) {
    return 'failed';
  }
}

function logSubscribe(result, mc, mcTitle, supabase) {
  const mcVal = mc == null || mc === '' ? '-' : mc;
  const titleVal = mcTitle == null || mcTitle === '' ? '-' : mcTitle;
  console.log(`subscribe result=${result} mc=${mcVal} mc_title=${titleVal} supabase=${supabase}`);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { first_name, email } = req.body || {};

  if (!email) {
    logSubscribe('invalid', '-', '-', 'skipped');
    return res.status(400).json({ error: 'Please provide an email address.' });
  }

  const sanitizedFirstName = first_name ? String(first_name).trim().slice(0, 100) : '';
  const sanitizedEmail = String(email).trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sanitizedEmail)) {
    logSubscribe('invalid', '-', '-', 'skipped');
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }

  if (!process.env.MAILCHIMP_API_KEY) {
    logSubscribe('error', '-', '-', 'skipped');
    return res.status(500).json({ error: 'Server misconfigured' });
  }

  const auth = Buffer.from(`anystring:${process.env.MAILCHIMP_API_KEY}`).toString('base64');

  const payload = {
    email_address: sanitizedEmail,
    status: 'subscribed',
    merge_fields: {
      FNAME: sanitizedFirstName,
      SFUNNEL: 'hh',
    },
    tags: ['hh'],
  };

  const contact = {
    first_name: sanitizedFirstName,
    email: sanitizedEmail,
    source_funnel: 'hh_funnel',
    stage: 'lead',
  };

  try {
    const response = await fetch(
      'https://us10.api.mailchimp.com/3.0/lists/95e2a14c14/members',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Basic ${auth}`,
        },
        body: JSON.stringify(payload),
      }
    );

    const data = await response.json();

    if (!response.ok && data.title !== 'Member Exists') {
      const supabase = await saveToSupabase(contact);
      logSubscribe('mc_reject', response.status, data.title, supabase);
      return res.status(500).json({ error: data.detail || 'Subscription failed' });
    }

    // If "Member Exists", still tag them with hh so the HH journey fires
    if (data.title === 'Member Exists') {
      const subscriberHash = await (async () => {
        const enc = new TextEncoder().encode(sanitizedEmail);
        const buf = await crypto.subtle.digest('MD5', enc).catch(() => null);
        if (!buf) {
          // Fallback: use Node crypto
          const { createHash } = await import('node:crypto');
          return createHash('md5').update(sanitizedEmail).digest('hex');
        }
        return Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      })();

      try {
        await fetch(
          `https://us10.api.mailchimp.com/3.0/lists/95e2a14c14/members/${subscriberHash}/tags`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Basic ${auth}`,
            },
            body: JSON.stringify({ tags: [{ name: 'hh', status: 'active' }] }),
          }
        );
      } catch (tagErr) {
        // Keep the single status log line; do not log addresses or names.
      }
    }

    const supabase = await saveToSupabase(contact);
    const result = data.title === 'Member Exists' ? 'exists' : 'ok';
    logSubscribe(result, response.status, data.title, supabase);

    return res.status(200).json({ success: true });
  } catch (error) {
    logSubscribe('error', '-', '-', 'skipped');
    return res.status(500).json({ error: 'Network error' });
  }
}
