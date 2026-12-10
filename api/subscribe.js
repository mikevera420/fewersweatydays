// FewerSweatyDays / Hyperhidrosis funnel — newsletter + lead magnet capture
// Mirrors the dontwantsugar pattern, simplified for HH (no quiz fields).
// Subscribes the email to MailChimp with tag 'hh' so the existing HH Customer
// Journey fires Email 1, which delivers the Mechanism Guide PDF link.

async function saveToSupabase(payload) {
  const url = process.env.SUPABASE_URL;
  // Prefer a service-role key if one is ever added to the project env.
  // Otherwise use the anon key, which the contacts table accepts for INSERT
  // through the "Allow anonymous lead capture" RLS policy.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    return { state: 'skipped', http: '-' };
  }
  try {
    const res = await fetch(url + '/rest/v1/contacts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': key,
        'Authorization': 'Bearer ' + key,
        'Prefer': 'return=minimal',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    // 409 means the contact is already in the table (duplicate), so the lead is held.
    const state = res.ok ? 'saved' : (res.status === 409 ? 'exists' : 'failed');
    return { state: state, http: res.status };
  } catch (err) {
    return { state: 'failed', http: '-' };
  }
}

// Keep only a short, address-free label from Mailchimp's title.
function cleanTitle(title) {
  if (title == null || title === '') return '-';
  const t = String(title).replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 60);
  return t || '-';
}

// One line per request. Fields only: never addresses, names or Mailchimp detail.
function logSubscribe(result, mc, mcTitle, sb) {
  const mcVal = mc == null || mc === '' ? '-' : mc;
  const held = sb.state === 'saved' || sb.state === 'exists';
  let line = 'subscribe result=' + result + ' mc=' + mcVal + ' mc_title=' + cleanTitle(mcTitle) +
    ' supabase=' + sb.state + ' sb_status=' + sb.http;
  if (!held) {
    line += ' ALERT lead_not_saved';
  }
  if (held) {
    console.log(line);
  } else {
    console.error(line);
  }
}

const NO_SB = { state: 'skipped', http: '-' };
const OK_MESSAGE = 'Thanks, you are on the list.';
const FAIL_MESSAGE = 'We could not complete your signup. Please try again in a moment.';

// Mailchimp could not take the signup. If the lead is saved, tell the visitor
// it worked (we hold the lead). If nothing was saved anywhere, return a neutral error.
function respondAfterMailchimpFailure(res, sb) {
  if (sb.state === 'saved' || sb.state === 'exists') {
    return res.status(200).json({ success: true, emailSent: false, message: OK_MESSAGE });
  }
  return res.status(500).json({ error: FAIL_MESSAGE });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { first_name, email } = req.body || {};

  if (!email) {
    logSubscribe('invalid', '-', '-', NO_SB);
    return res.status(400).json({ error: 'Please provide an email address.' });
  }

  const sanitizedFirstName = first_name ? String(first_name).trim().slice(0, 100) : '';
  const sanitizedEmail = String(email).trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sanitizedEmail)) {
    logSubscribe('invalid', '-', '-', NO_SB);
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }

  const contact = {
    first_name: sanitizedFirstName,
    email: sanitizedEmail,
    source_funnel: 'hh_funnel',
    stage: 'lead',
  };

  // Save the lead first, before anything that can fail or return early.
  // saveToSupabase never throws.
  const sb = await saveToSupabase(contact);

  if (!process.env.MAILCHIMP_API_KEY) {
    logSubscribe('error', '-', 'mailchimp_key_missing', sb);
    return respondAfterMailchimpFailure(res, sb);
  }

  const auth = Buffer.from('anystring:' + process.env.MAILCHIMP_API_KEY).toString('base64');

  const payload = {
    email_address: sanitizedEmail,
    status: 'subscribed',
    merge_fields: {
      FNAME: sanitizedFirstName,
      SFUNNEL: 'hh',
    },
    tags: ['hh'],
  };

  try {
    const response = await fetch(
      'https://us10.api.mailchimp.com/3.0/lists/95e2a14c14/members',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Basic ' + auth,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      }
    );

    let data = null;
    try {
      data = await response.json();
    } catch (parseErr) {
      data = null;
    }

    if (data === null) {
      // Mailchimp answered with something that is not JSON.
      logSubscribe('error', response.status, 'non_json_response', sb);
      return respondAfterMailchimpFailure(res, sb);
    }

    const memberExists = data.title === 'Member Exists';

    if (!response.ok && !memberExists) {
      // The detail field can contain the visitor's address, so it is never
      // returned to the client or logged. Only the title is logged.
      logSubscribe('mc_reject', response.status, data.title, sb);
      return respondAfterMailchimpFailure(res, sb);
    }

    // If "Member Exists", still tag them with hh so the HH journey fires
    if (memberExists) {
      try {
        const { createHash } = await import('node:crypto');
        const subscriberHash = createHash('md5').update(sanitizedEmail).digest('hex');
        await fetch(
          'https://us10.api.mailchimp.com/3.0/lists/95e2a14c14/members/' + subscriberHash + '/tags',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Basic ' + auth,
            },
            body: JSON.stringify({ tags: [{ name: 'hh', status: 'active' }] }),
            signal: AbortSignal.timeout(8000),
          }
        );
      } catch (tagErr) {
        // Keep the single status log line; do not log addresses or names.
      }
    }

    logSubscribe(memberExists ? 'exists' : 'ok', response.status, data.title, sb);
    return res.status(200).json({ success: true, emailSent: true });
  } catch (error) {
    // Mailchimp fetch threw (network error or timeout). The lead is already saved above.
    logSubscribe('error', '-', 'mailchimp_unreachable', sb);
    return respondAfterMailchimpFailure(res, sb);
  }
}
