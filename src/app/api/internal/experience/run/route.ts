import { after } from "next/server";
import { runDue } from "@/lib/supabase/learning";
export const maxDuration = 300;
export async function POST(req: Request) {
  const secret = process.env.EXPERIENCE_CRON_SECRET;
  if (!secret || req.headers.get("Authorization") !== "Bearer " + secret)
    return new Response(null, { status: 403 });
  after(runDue);
  return new Response(null, { status: 202 });
}
