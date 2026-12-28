import { batchRoute } from "@/lib/supabase/learning";
export const maxDuration = 300;
export function POST(req: Request) {
  return batchRoute(req, "preview");
}
