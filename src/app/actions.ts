"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/db";
import { createEndpoint } from "@/lib/events";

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
