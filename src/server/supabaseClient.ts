import { createClient, type SupabaseClient } from '@supabase/supabase-js';

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  let val = raw.trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1).trim();
  }
  return val;
}

export function inspectSupabaseUrl(): { url: string; issue: string | null } {
  const raw = cleanEnvValue(process.env.SUPABASE_URL);
  if (!raw) return { url: '', issue: 'SUPABASE_URL is not set.' };

  try {
    const parsed = new URL(raw);
    if (parsed.hostname === 'supabase.com' && parsed.pathname.includes('/project/')) {
      const match = parsed.pathname.match(/\/project\/([a-z0-9]+)/i);
      if (match?.[1]) {
        return {
          url: `https://${match[1]}.supabase.co`,
          issue: null,
        };
      }
      return {
        url: '',
        issue: 'SUPABASE_URL appears to be a Supabase Dashboard URL. Use the Project URL (https://<project-ref>.supabase.co) from Project Settings -> API.',
      };
    }

    if (parsed.pathname && parsed.pathname !== '/') {
      return {
        url: parsed.origin,
        issue: null,
      };
    }

    return { url: parsed.origin, issue: null };
  } catch {
    return {
      url: '',
      issue: 'SUPABASE_URL is not a valid https:// URL.',
    };
  }
}

function getSupabaseEnv() {
  const { url, issue } = inspectSupabaseUrl();
  const anonKey = cleanEnvValue(process.env.SUPABASE_ANON_KEY);
  const serviceRoleKey = cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);
  return { url, issue, anonKey, serviceRoleKey };
}

export function isSupabaseConfigured(): boolean {
  const { url, issue, anonKey } = getSupabaseEnv();
  return Boolean(url && !issue && anonKey);
}

export function isSupabaseAdminConfigured(): boolean {
  const { url, issue, serviceRoleKey } = getSupabaseEnv();
  return Boolean(url && !issue && serviceRoleKey);
}

export function createAnonSupabaseClient(): SupabaseClient | null {
  const { url, issue, anonKey } = getSupabaseEnv();
  if (!url || issue || !anonKey) return null;
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function createUserSupabaseClient(accessToken: string): SupabaseClient | null {
  const { url, issue, anonKey } = getSupabaseEnv();
  if (!url || issue || !anonKey) return null;
  return createClient(url, anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function createServiceSupabaseClient(): SupabaseClient | null {
  const { url, issue, serviceRoleKey } = getSupabaseEnv();
  if (!url || issue || !serviceRoleKey) return null;
  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
