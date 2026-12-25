import { learningRoute } from "@/lib/supabase/learning";
export const maxDuration = 300;
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return learningRoute(req, (await ctx.params).id, "status");
}
