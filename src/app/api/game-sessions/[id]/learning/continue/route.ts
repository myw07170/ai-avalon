import { learningRoute } from "@/lib/supabase/learning";
export const maxDuration = 300;
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return learningRoute(req, (await ctx.params).id, "continue");
}
