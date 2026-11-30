// Vercel Routing Middleware: runs before static files.
//  - bitaqatak.ly/      → landing page (public/landing.html)
//  - app.bitaqatak.ly/  → the Flutter web app (public/webapp/)
//  - the old vercel.app address keeps the previous React web app.
export const config = { matcher: ["/", "/app"] };

export default function middleware(request) {
  const url = new URL(request.url);
  // The web app (same Flutter app as on phones), built into /webapp/.
  if (url.hostname === "app.bitaqatak.ly" && url.pathname === "/") {
    return new Response(null, {
      headers: { "x-middleware-rewrite": new URL("/webapp/index.html", url).toString() },
    });
  }
  if (url.hostname !== "bitaqatak.ly") return; // continue normally
  if (url.pathname === "/app") {
    return Response.redirect("https://app.bitaqatak.ly/", 307);
  }
  // Serve the landing page in place of the web app.
  return new Response(null, {
    headers: { "x-middleware-rewrite": new URL("/landing.html", url).toString() },
  });
}
