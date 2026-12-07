import { adminRemoveRoute } from "@/lib/app/admin";

/** Removes an invite (admins only; a 404 for anyone else). POST only. */
export async function POST(request: Request) {
  return adminRemoveRoute(request);
}
