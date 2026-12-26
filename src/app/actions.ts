"use server";

import { createHash, timingSafeEqual } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { createEndpoint, isDuplicateSlug, replayEvent, updateEndpoint } from "@/lib/events";
import { cleanHeaders, cleanTargetUrl, parseHeaderLines } from "@/lib/outbound";
import { SESSION_COOKIE, SESSION_TTL_MS, sessionValue } from "@/lib/session";

const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/** Hashes first so both sides are the same length, then compares in constant time. */
function samePassword(given: string, expected: string) {
  return timingSafeEqual(sha256(given), sha256(expected));
}

export async function loginAction(formData: FormData) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) redirect("/");

  const given = String(formData.get("password") ?? "");
  if (!samePassword(given, password)) redirect("/login?error=1");

  (await cookies()).set(SESSION_COOKIE, await sessionValue(password), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_TTL_MS / 1000,
  });
  redirect("/");
}

export async function logoutAction() {
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/login");
}

export async function createEndpointAction(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const slug = String(formData.get("slug") ?? "").trim().toLowerCase();
  const secret = String(formData.get("secret") ?? "").trim();
  const rawTarget = String(formData.get("targetUrl") ?? "").trim();
  const targetUrl = rawTarget ? cleanTargetUrl(rawTarget) : null;
  const headers = cleanHeaders(parseHeaderLines(String(formData.get("headers") ?? "")));

  if (!name || !SLUG.test(slug)) redirect("/?error=invalid-input");
  if (rawTarget && !targetUrl) redirect("/?error=bad-target");

  const endpoint = await createEndpoint(getDb(), {
    name: name.slice(0, 120),
    slug,
    secret: secret || null,
    targetUrl,
    headers,
  }).catch((error: unknown) => {
    if (isDuplicateSlug(error)) return null;
    throw error;
  });
  if (!endpoint) redirect("/?error=slug-taken");
  revalidatePath("/");
  redirect(`/e/${endpoint.id}`);
}

export async function updateEndpointAction(formData: FormData) {
  const endpointId = String(formData.get("endpointId") ?? "");
  const rawTarget = String(formData.get("targetUrl") ?? "").trim();
  const targetUrl = rawTarget ? cleanTargetUrl(rawTarget) : null;
  if (!endpointId || (rawTarget && !targetUrl)) redirect(`/e/${endpointId}?error=bad-target`);

  const secret = String(formData.get("secret") ?? "").trim();

  const endpoint = await updateEndpoint(getDb(), endpointId, {
    targetUrl,
    headers: cleanHeaders(parseHeaderLines(String(formData.get("headers") ?? ""))),
    active: formData.get("active") === "on",
    secret: secret || undefined,
  });
  if (!endpoint) redirect("/");

  revalidatePath(`/e/${endpointId}`);
  redirect(`/e/${endpointId}`);
}

export async function replayEventAction(formData: FormData) {
  const eventId = String(formData.get("eventId") ?? "");
  const endpointId = String(formData.get("endpointId") ?? "");
  if (!eventId || !endpointId) redirect("/");

  const row = await replayEvent(getDb(), eventId);
  if (!row) redirect(`/e/${endpointId}?error=replay-failed`);

  revalidatePath(`/e/${endpointId}`);
  redirect(`/e/${endpointId}`);
}
