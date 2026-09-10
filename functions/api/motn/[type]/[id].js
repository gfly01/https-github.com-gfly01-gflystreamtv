const TMDB_API_BASE = "https://api.themoviedb.org/3";

export async function onRequestGet(context) {
  const { type, id } = context.params;
  const requestUrl = new URL(context.request.url);

  if (type !== "movie" && type !== "tv") {
    return Response.json({ error: "invalid type" }, { status: 400 });
  }

  const apiKey = String(context.env.TMDB_API_KEY || "").trim();
  if (!apiKey) {
    return Response.json(
      { error: "TMDB_API_KEY is not configured" },
      { status: 503 },
    );
  }

  try {
    const url = new URL(
      `${TMDB_API_BASE}/${type}/${encodeURIComponent(id)}`,
    );
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set(
      "language",
      requestUrl.searchParams.get("language") || "fr-FR",
    );
    const response = await fetch(url);

    const body = await response.json();
    return Response.json(body, { status: response.status });
  } catch (error) {
    console.error("[pages] TMDB proxy failed:", error);
    return Response.json(
      { error: "Streaming availability temporarily unavailable" },
      { status: 502 },
    );
  }
}
