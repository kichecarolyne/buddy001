import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export const corsHeaders = {
  'Access-Control-Allow-Origin': Deno.env.get('BUDDY_ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});
export const fail = (message: string, status = 400) => json({ error: message }, status);
export function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Server configuration missing: ${name}`);
  return value;
}
export function adminDb() {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
export async function authenticatedUser(req: Request) {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) throw new Error('Sign in to continue');
  const client = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) throw new Error('Your session has expired. Sign in again.');
  return data.user;
}
export function cors(req: Request) { return req.method === 'OPTIONS' ? new Response('ok', { headers: corsHeaders }) : null; }
export function asInt(value: unknown, min = 1, max = 1000000): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`Enter a whole number between ${min} and ${max}.`);
  return n;
}
export function phone254(value: unknown): string {
  let p = String(value ?? '').replace(/[\s()+-]/g, '');
  if (p.startsWith('0')) p = `254${p.slice(1)}`;
  if (p.startsWith('7') || p.startsWith('1')) p = `254${p}`;
  if (!/^254[71]\d{8}$/.test(p)) throw new Error('Enter a valid Kenyan Safaricom number, e.g. 0712345678.');
  return p;
}
export function roundMoney(n: number) { return Math.round((n + Number.EPSILON) * 100) / 100; }
export async function mpesaToken() {
  const key = env('MPESA_CONSUMER_KEY'), secret = env('MPESA_CONSUMER_SECRET');
  const host = Deno.env.get('MPESA_ENV') === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const res = await fetch(`${host}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${btoa(`${key}:${secret}`)}` },
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error('Could not authenticate with M-Pesa. Check Daraja credentials.');
  return { token: data.access_token as string, host };
}
export async function paypalToken() {
  const host = Deno.env.get('PAYPAL_ENV') === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  const basic = btoa(`${env('PAYPAL_CLIENT_ID')}:${env('PAYPAL_CLIENT_SECRET')}`);
  const res = await fetch(`${host}/v1/oauth2/token`, { method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error('Could not authenticate with PayPal. Check API credentials.');
  return { token: data.access_token as string, host };
}
