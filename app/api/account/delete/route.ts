import { deleteDataRoute } from "@/lib/app/account";

/** "Delete my data" (hosted). POST only, with the typed confirmation. */
export async function POST(request: Request) {
  return deleteDataRoute(request);
}

/** Checks or removes stored files, which can take a while (seconds allowed on the host). */
export const maxDuration = 60;
