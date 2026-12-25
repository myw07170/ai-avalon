import { change, experienceRoute, libraryRepository } from "@/lib/supabase/experience";
export const GET = (req: Request) => experienceRoute(req, (u) => libraryRepository(u).read());
export const POST = (req: Request) => change(req, "add");
