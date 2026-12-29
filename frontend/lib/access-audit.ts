type Activity =
  | { event: "page_view"; page_path: string }
  | { event: "supplier_search"; supplier_id: number; brand: string; query: string }

// Cached navigation and in-memory searches have no underlying business request.
export async function reportActivity(activity: Activity) {
  try {
    await fetch("/api/auth/me/activity", {
      method: "POST",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(activity),
    })
  } catch {
    // Telemetry must not interrupt navigation or trigger a session refresh.
  }
}
