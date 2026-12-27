import { NextResponse, type NextRequest } from "next/server";
import { createAuthClient, safeNextPath } from "@/lib/server/auth";
import { logError } from "@/lib/server/error-log";
import { finishesSave } from "@/lib/save-return";

/** Supabase leaves this cookie in the browser that asked for the email. */
const ASKED_HERE_COOKIE = /-auth-token-code-verifier$/;

/**
 * The link in a sign-in email. It carries a one-time token hash rather than a browser-bound code, so it works even when
 * opened on a different device from the one that asked for it. Except to finish a save: the deck waits in the browser that
 * asked, so in any other the link is left unused, and the email's code, which it would use up, still works there.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const next = safeNextPath(searchParams.get("next"));

  if (tokenHash && searchParams.get("type") === "email") {
    if (finishesSave(next) && !request.cookies.getAll().some(({ name }) => ASKED_HERE_COOKIE.test(name))) {
      return NextResponse.redirect(new URL("/sign-in?error=elsewhere", request.url));
    }
    const supabase = await createAuthClient();
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
    if (!error) return NextResponse.redirect(new URL(next, request.url));
    logError({ area: "auth.confirmLink", error, code: error.code });
  }
  return NextResponse.redirect(new URL("/sign-in?error=link", request.url));
}
