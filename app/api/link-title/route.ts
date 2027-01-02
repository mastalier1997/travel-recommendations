import { MOCK } from '@/lib/mock';
import { fetchPageTitle } from '@/lib/links/pageTitle';
import { isSupabaseConfigured } from '@/lib/supabase/config';
import { createClient } from '@/lib/supabase/server';

/**
 * Names a saved link after its page. Signed-in users only: it opens whatever address it
 * is given, so it must not be a service for the whole internet. Every failure is a null
 * title, because the client already shows a name made from the address.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { url?: unknown } | null;
  if (typeof body?.url !== 'string' || body.url.length > 2048) {
    return Response.json({ error: 'url is required' }, { status: 400 });
  }
  if (MOCK) return Response.json({ title: null });

  // The middleware skips /api, so the session is checked here.
  const user = isSupabaseConfigured ? (await (await createClient()).auth.getUser()).data.user : null;
  if (!user) return Response.json({ error: 'Sign in first.' }, { status: 401 });

  return Response.json({ title: await fetchPageTitle(body.url) });
}
