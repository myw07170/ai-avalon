import { change } from "@/lib/supabase/experience";
type Context = { params: Promise<{ id: string }> };
export const PATCH = async (req: Request, ctx: Context) => change(req, "edit", (await ctx.params).id);
export const DELETE = async (req: Request, ctx: Context) => change(req, "delete", (await ctx.params).id);
