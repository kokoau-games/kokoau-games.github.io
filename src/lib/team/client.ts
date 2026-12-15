import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Both values are public by design: the anon key only lets a browser talk to the API, and the
// row level security policies in supabase/migrations decide what each signed-in user may touch.
const url = import.meta.env.PUBLIC_SUPABASE_URL;
const anonKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY;

export const supabase: SupabaseClient | null =
	url && anonKey
		? createClient(url, anonKey, { auth: { persistSession: true, storageKey: "kokoau-team-auth", detectSessionInUrl: true } })
		: null;
