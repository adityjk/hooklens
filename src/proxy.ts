import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionValid } from "@/lib/session";

/**
 * Every page and management route needs the session cookie once ADMIN_PASSWORD is set.
 * Ingest, the bearer-token worker route and the login page stay reachable without one.
 */
export async function proxy(request: NextRequest) {
  if (await sessionValid(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: ["/((?!api/ingest|api/worker|login|_next/|favicon\\.ico).*)"],
};
