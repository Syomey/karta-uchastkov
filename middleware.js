// Password gate for the whole site (Vercel Routing Middleware, works for plain static sites).
// Users live in the Vercel environment variable MAP_USERS as "login:password,login2:password2".
// To revoke someone: delete their pair in Vercel -> Settings -> Environment Variables, then Redeploy.
export const config = { matcher: "/:path*" };

export default async function middleware(request) {
  const url=new URL(request.url);
  if(url.pathname==='/api/prices'||url.pathname==='/api/auth'||url.pathname==='/account.html')return;
  if(request.method==='GET'&&url.pathname==='/api/topnlab'&&url.searchParams.get('action')==='scheduled'&&process.env.CRON_SECRET&&request.headers.get('authorization')==='Bearer '+process.env.CRON_SECRET)return;
  if(["/assets/share.css","/assets/share.js"].includes(url.pathname) || url.pathname.startsWith("/assets/leaflet/") || url.pathname==="/share.html" || (url.pathname==="/api/registry" && url.searchParams.get("action")==="view")) return;
  const users = (process.env.MAP_USERS || "").split(",").map(s => s.trim()).filter(Boolean);
  const header = request.headers.get("authorization") || "";
  if (users.length && header.startsWith("Basic ")) {
    let pair = "";
    try { pair = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6)), c => c.charCodeAt(0))); } catch (e) {}
    if (users[0]&&pair===users[0]) return;
  }
  if(request.headers.get('cookie')?.includes('kk_session=')){
    try{
      const check=new URL('/api/auth?action=validate',url.origin);
      const response=await fetch(check,{headers:{cookie:request.headers.get('cookie')},cache:'no-store'});
      if(response.ok)return;
    }catch{}
  }
  if(!url.pathname.startsWith('/api/'))return Response.redirect(new URL('/account.html',url.origin),302);
  return new Response("Войдите в личный кабинет.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Karta uchastkov", charset="UTF-8"', "Content-Type": "text/plain; charset=utf-8" }
  });
}

