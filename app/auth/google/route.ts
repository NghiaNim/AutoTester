import { googleRoute } from "@/lib/app/auth";

/** "Continue with Google" (hosted, NEXT_PUBLIC_AUTH_GOOGLE=1): starts Google sign-in through Supabase. */
export async function POST(request: Request) {
  return googleRoute(request);
}
