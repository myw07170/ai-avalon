import { change } from "@/lib/supabase/experience";
export const POST = (req: Request) => change(req, "reset");
