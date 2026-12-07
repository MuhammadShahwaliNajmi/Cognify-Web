import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Browser Supabase client for the portal. The site is a static export with no
 * server, so all auth runs in the browser; access is enforced by Row Level
 * Security in the database, never by this file.
 *
 * Both values are public by design (the publishable key only grants what the
 * RLS policies allow). Returns null if they're missing from the build.
 */
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/**
 * Some networks block *.supabase.co, so the portal can talk to Supabase through
 * our own proxy (cloudflare/supabase-proxy.js). Keep the original sign-in key so
 * switching NEXT_PUBLIC_SUPABASE_URL to the proxy doesn't sign anyone out.
 */
const SUPABASE_ORIGIN = "https://shrgjfevwjbqlzpqqfck.supabase.co";
const storageKey = "sb-shrgjfevwjbqlzpqqfck-auth-token";

/** Point a link the server made at the direct Supabase address to the address this build uses. */
export const viaProxy = (link: string) => (url ? link.replace(SUPABASE_ORIGIN, url.replace(/\/$/, "")) : link);

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient | null {
  if (!url || !key) return null;
  client ??= createBrowserClient(url, key, { auth: { storageKey } });
  return client;
}
