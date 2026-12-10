"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { createEndpoint, replayEvent } from "@/lib/events";

const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;

export async function createEndpointAction(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const slug = String(formData.get("slug") ?? "").trim().toLowerCase();
  const secret = String(formData.get("secret") ?? "").trim();
  const targetUrl = String(formData.get("targetUrl") ?? "").trim();

  if (!name || !SLUG.test(slug)) redirect("/?error=invalid-input");

  const endpoint = await createEndpoint(getDb(), {
    name: name.slice(0, 120),
    slug,
    secret: secret || null,
    targetUrl: targetUrl || null,
  });
  revalidatePath("/");
  redirect(`/e/${endpoint.id}`);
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
