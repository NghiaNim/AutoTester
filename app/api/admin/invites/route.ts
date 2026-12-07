import { adminAddRoute } from "@/lib/app/admin";

/** Adds an invite (admins only; a 404 for anyone else). POST only. */
export async function POST(request: Request) {
  return adminAddRoute(request);
}
