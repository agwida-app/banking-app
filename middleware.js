// Vercel Routing Middleware: runs before static files, so the landing page
// can take "/" on the main domain while the web app (public index.html)
// keeps "/" on app.bitaqatak.ly and the old vercel.app address.
export const config = { matcher: ["/", "/app"] };

export default function middleware(request) {
  const url = new URL(request.url);
  if (url.hostname !== "bitaqatak.ly") return; // continue normally
  if (url.pathname === "/app") {
    return Response.redirect("https://app.bitaqatak.ly/", 307);
  }
  // Serve the landing page in place of the web app.
  return new Response(null, {
    headers: { "x-middleware-rewrite": new URL("/landing.html", url).toString() },
  });
}
